"""Fail-closed worker framework for HIS V2 operations.

The agent service does not start this worker. Production handler registration is
empty until each fixed service wrapper has passed its own security review.
"""
from __future__ import annotations

import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable

from operation_store import OperationStore, OperationStoreError

ALLOWED_OPERATIONS = frozenset({"install", "reconfigure", "update", "remove"})
SERVICE_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
MAX_HANDLERS = 32
MAX_POLL_SECONDS = 5.0

CancelCheck = Callable[[], bool]
OperationHandler = Callable[[dict[str, Any], CancelCheck], dict[str, Any]]


def _receipt(effect_state: str, receipt_code: str) -> dict[str, str]:
    return {
        "effectState": effect_state,
        "receiptCode": receipt_code,
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


class OperationWorker(threading.Thread):
    """Run only code-registered wrappers; never interprets manifest text as a command."""

    def __init__(
        self,
        store: OperationStore,
        handlers: dict[tuple[str, str], OperationHandler] | None = None,
        *,
        index: int = 0,
        poll_interval: float = 0.25,
    ):
        super().__init__(name="his-v2-operation-worker-%d" % index, daemon=True)
        registry = handlers or {}
        if len(registry) > MAX_HANDLERS:
            raise ValueError("operation_handler_limit")
        for key, handler in registry.items():
            if (
                not isinstance(key, tuple)
                or len(key) != 2
                or not isinstance(key[0], str)
                or not SERVICE_ID.fullmatch(key[0])
                or not isinstance(key[1], str)
                or key[1] not in ALLOWED_OPERATIONS
                or not callable(handler)
            ):
                raise ValueError("operation_handler_invalid")
        if not 0 < poll_interval <= MAX_POLL_SECONDS:
            raise ValueError("operation_worker_poll_interval_invalid")
        self.store = store
        self.handlers = dict(registry)
        self.poll_interval = poll_interval
        self.stopping = threading.Event()

    def _cancel_requested(self, operation_id: str) -> bool:
        try:
            current = self.store.get(operation_id)
        except (sqlite3.Error, OperationStoreError):
            # A storage fault must stop a wrapper at its next safe point.
            return True
        return current is None or current["status"] in {
            "cancel_requested", "cancelled", "reconciliation_required",
        }

    def _finish(self, operation_id: str, outcome: str, receipt: dict[str, str], error_code: str | None = None) -> None:
        self.store.finish(operation_id, outcome, receipt=receipt, error_code=error_code)

    def _process(self, claimed: dict[str, Any]) -> None:
        operation_id = claimed["operationId"]
        manifest = self.store.get_manifest_for_worker(operation_id)
        if manifest is None:
            return
        if self._cancel_requested(operation_id):
            self._finish(operation_id, "cancelled", _receipt("not_started", "cancelled_before_dispatch"))
            return
        handler = self.handlers.get((manifest["serviceId"], manifest["operation"]))
        if handler is None:
            # No handler is registered in production yet. Fail closed before
            # any external effect instead of falling back to shell or scripts.
            self._finish(
                operation_id,
                "failed",
                _receipt("not_started", "wrapper_not_registered"),
                error_code="precondition_failed",
            )
            return
        try:
            result = handler(manifest, lambda: self._cancel_requested(operation_id))
        except Exception:
            # A wrapper exception does not prove that no side effect occurred.
            self._finish(
                operation_id,
                "reconciliation_required",
                _receipt("unknown", "wrapper_result_unknown"),
            )
            return
        if not isinstance(result, dict) or set(result) - {"outcome", "receipt", "errorCode"}:
            self._finish(
                operation_id,
                "reconciliation_required",
                _receipt("unknown", "wrapper_result_invalid"),
            )
            return
        outcome = result.get("outcome")
        receipt = result.get("receipt")
        error_code = result.get("errorCode")
        if (
            not isinstance(outcome, str)
            or outcome not in {"succeeded", "failed", "cancelled", "preflight_passed", "reconciliation_required"}
            or not isinstance(receipt, dict)
            or (error_code is not None and not isinstance(error_code, str))
        ):
            self._finish(
                operation_id,
                "reconciliation_required",
                _receipt("unknown", "wrapper_result_invalid"),
            )
            return
        if outcome == "preflight_passed" and self._cancel_requested(operation_id):
            outcome = "cancelled"
            receipt = _receipt("not_started", "cancelled_during_preflight")
        if outcome == "failed" and error_code is None:
            error_code = "operation_failed"
        try:
            self._finish(operation_id, outcome, receipt, error_code)
        except OperationStoreError:
            # A preflight has no side effects. If cancellation won the race
            # against its terminal write, persist cancellation, not ambiguity.
            if outcome == "preflight_passed" and self._cancel_requested(operation_id):
                try:
                    self._finish(
                        operation_id,
                        "cancelled",
                        _receipt("not_started", "cancelled_during_preflight"),
                    )
                    return
                except (OperationStoreError, sqlite3.Error):
                    return
            # A malformed or contradictory wrapper result is ambiguous. Try to
            # persist that fact; if storage itself is unavailable, startup
            # recovery will make the same conservative transition.
            try:
                self._finish(
                    operation_id,
                    "reconciliation_required",
                    _receipt("unknown", "wrapper_result_invalid"),
                )
            except (OperationStoreError, sqlite3.Error):
                return
        except sqlite3.Error:
            # Never retry a mutation after an uncertain persistence outcome.
            return

    def run(self) -> None:
        while not self.stopping.is_set():
            try:
                claimed = self.store.claim_next()
            except sqlite3.Error:
                self.stopping.wait(self.poll_interval)
                continue
            if claimed is None:
                self.stopping.wait(self.poll_interval)
                continue
            try:
                self._process(claimed)
            except (OperationStoreError, sqlite3.Error):
                # Any uncertain state is left for startup reconciliation.
                continue

    def stop(self) -> None:
        self.stopping.set()
