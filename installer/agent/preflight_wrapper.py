"""Non-mutating, target-bound preflight wrapper for HIS V2.

This wrapper validates only the signed service/operation identity, exact local
target allowlist and empty parameter contract. It performs no Proxmox, shell,
filesystem, network or installer action and is not registered by the agent.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Callable

from operation_worker import CancelCheck

SERVICE_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
OPERATIONS = frozenset({"install", "reconfigure", "update", "remove"})
TARGET_FIELDS = frozenset({"serverId", "guestType", "guestId", "instanceId", "parentInstanceId"})


def _receipt(code: str) -> dict[str, str]:
    return {
        "effectState": "not_started",
        "receiptCode": code,
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


def build_target_preflight_handler(
    service_id: str,
    operation: str,
    expected_target: dict[str, Any],
) -> Callable[[dict[str, Any], CancelCheck], dict[str, Any]]:
    """Build a pure preflight handler pinned to one locally configured target."""
    if not isinstance(service_id, str) or not SERVICE_ID.fullmatch(service_id):
        raise ValueError("preflight_service_id_invalid")
    if operation not in OPERATIONS:
        raise ValueError("preflight_operation_invalid")
    if not isinstance(expected_target, dict) or set(expected_target) - TARGET_FIELDS:
        raise ValueError("preflight_target_invalid")
    required = {"serverId", "guestType", "guestId", "instanceId"}
    if not required.issubset(expected_target):
        raise ValueError("preflight_target_invalid")
    if (
        not isinstance(expected_target["serverId"], str)
        or not re.fullmatch(r"[a-f0-9]{24}", expected_target["serverId"])
        or not isinstance(expected_target["guestType"], str)
        or expected_target["guestType"] not in {"ct", "vm"}
        or type(expected_target["guestId"]) is not int
        or not 1 <= expected_target["guestId"] <= 999999999
        or not isinstance(expected_target["instanceId"], str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", expected_target["instanceId"])
    ):
        raise ValueError("preflight_target_invalid")
    if "parentInstanceId" in expected_target and (
        not isinstance(expected_target["parentInstanceId"], str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", expected_target["parentInstanceId"])
    ):
        raise ValueError("preflight_target_invalid")
    pinned_target = dict(expected_target)

    def handler(manifest: dict[str, Any], cancel_requested: CancelCheck) -> dict[str, Any]:
        if cancel_requested():
            return {"outcome": "cancelled", "receipt": _receipt("preflight_cancelled")}
        if manifest.get("serviceId") != service_id or manifest.get("operation") != operation:
            return {
                "outcome": "failed",
                "receipt": _receipt("preflight_identity_mismatch"),
                "errorCode": "precondition_failed",
            }
        if manifest.get("target") != pinned_target:
            return {
                "outcome": "failed",
                "receipt": _receipt("preflight_target_mismatch"),
                "errorCode": "precondition_failed",
            }
        if manifest.get("parameters") != {}:
            return {
                "outcome": "failed",
                "receipt": _receipt("preflight_parameters_not_enabled"),
                "errorCode": "precondition_failed",
            }
        return {"outcome": "preflight_passed", "receipt": _receipt("target_allowlist_matched")}

    return handler
