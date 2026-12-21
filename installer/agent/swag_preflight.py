"""Read-only live SWAG preflight for a narrowly scoped HIS V2 operation.

The handler reuses the existing fixed status dispatcher (pct status and Docker
inspect only). It never invokes an installer or any mutating command.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from dispatch import DispatchError, dispatch
from operation_worker import CancelCheck

def _receipt(code: str) -> dict[str, str]:
    return {
        "effectState": "not_started",
        "receiptCode": code,
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


MAX_STATUS_AGE_SECONDS = 15
MAX_FUTURE_SKEW_SECONDS = 5


class ServicePreflightError(ValueError):
    """A read-only service observation cannot satisfy preflight."""


def dispatch_swag_status() -> dict[str, Any]:
    """Run the existing allowlisted, read-only SWAG status probe."""
    request_id = str(uuid.uuid4())
    request = {
        "schemaVersion": 1,
        "requestId": request_id,
        "serviceId": "swag",
        "operation": "status",
    }
    response = dispatch(json.dumps(request, separators=(",", ":")).encode("utf-8"))
    if (
        not isinstance(response, dict)
        or set(response) != {"schemaVersion", "requestId", "result"}
        or type(response["schemaVersion"]) is not int
        or response["schemaVersion"] != 1
        or response["requestId"] != request_id
        or not isinstance(response["result"], dict)
    ):
        raise ServicePreflightError("status_response_invalid")
    return response["result"]


def _validate_running_swag_observation(
    observation: Any,
    *,
    guest_id: int,
    now: datetime | None = None,
) -> None:
    required = {
        "schemaVersion", "serviceId", "operation", "guestId",
        "state", "components", "observedAt",
    }
    if not isinstance(observation, dict) or set(observation) != required:
        raise ServicePreflightError("status_response_invalid")
    if (
        type(observation["schemaVersion"]) is not int
        or observation["schemaVersion"] != 1
        or observation["serviceId"] != "swag"
        or observation["operation"] != "status"
        or type(observation["guestId"]) is not int
        or observation["guestId"] != guest_id
        or observation["state"] != "running"
    ):
        raise ServicePreflightError("service_not_ready")
    components = observation["components"]
    if (
        not isinstance(components, list)
        or not any(
            isinstance(item, dict)
            and set(item) == {"name", "state"}
            and item["name"] == "swag"
            and item["state"] == "running"
            for item in components
        )
    ):
        raise ServicePreflightError("service_not_ready")
    stamp = observation["observedAt"]
    if not isinstance(stamp, str) or len(stamp) > 64:
        raise ServicePreflightError("status_timestamp_invalid")
    try:
        observed_at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ServicePreflightError("status_timestamp_invalid") from exc
    if observed_at.tzinfo is None or observed_at.utcoffset() is None:
        raise ServicePreflightError("status_timestamp_invalid")
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None or current.utcoffset() is None:
        raise ValueError("now_must_be_timezone_aware")
    age = (current.astimezone(timezone.utc) - observed_at.astimezone(timezone.utc)).total_seconds()
    if age > MAX_STATUS_AGE_SECONDS or age < -MAX_FUTURE_SKEW_SECONDS:
        raise ServicePreflightError("status_observation_stale")


def build_swag_reconfigure_preflight(
    expected_target: dict[str, Any],
    *,
    status_probe: Callable[[], dict[str, Any]] = dispatch_swag_status,
) -> Callable[[dict[str, Any], CancelCheck], dict[str, Any]]:
    """Build a SWAG reconfigure preflight pinned to a local CT identity."""
    required = {"serverId", "guestType", "guestId", "instanceId"}
    allowed = required | {"parentInstanceId"}
    if (
        not isinstance(expected_target, dict)
        or not required.issubset(expected_target)
        or set(expected_target) - allowed
        or expected_target.get("guestType") != "ct"
        or type(expected_target.get("guestId")) is not int
        or not isinstance(expected_target.get("serverId"), str)
        or not isinstance(expected_target.get("instanceId"), str)
    ):
        raise ValueError("swag_preflight_target_invalid")
    # Reuse the generic factory to enforce the full strict target grammar.
    from preflight_wrapper import build_target_preflight_handler
    target_guard = build_target_preflight_handler("swag", "reconfigure", expected_target)

    def handler(manifest: dict[str, Any], cancel_requested: CancelCheck) -> dict[str, Any]:
        static_result = target_guard(manifest, cancel_requested)
        if static_result["outcome"] != "preflight_passed":
            return static_result
        try:
            observation = status_probe()
            _validate_running_swag_observation(
                observation, guest_id=expected_target["guestId"],
            )
        except Exception:
            # This path is strictly read-only; a probe error is a failed
            # precondition, not an ambiguous mutation requiring reconciliation.
            if cancel_requested():
                return {"outcome": "cancelled", "receipt": _receipt("preflight_cancelled")}
            return {
                "outcome": "failed",
                "receipt": _receipt("live_status_unavailable"),
                "errorCode": "precondition_failed",
            }
        if cancel_requested():
            return {"outcome": "cancelled", "receipt": _receipt("preflight_cancelled")}
        return {
            "outcome": "preflight_passed",
            "receipt": _receipt("swag_live_status_running"),
        }

    return handler
