# V0.9 adapter contract — safe baseline

The HIS adapter manifest is versioned, provider-bound to HIS and bound to one exact Proxmox server, guest type and guest ID. Unknown properties and unknown capabilities are rejected. Capability order is normalized for deterministic output.

## Allowed modes and read-only capabilities

- `status-only`: `status` only.
- `plan-only`: `status`, `inspect`, `plan`, `prepare` and `verify`.

The read-only meanings are explicit:

- `status`: report the adapter/service status.
- `inspect`: collect bounded observations for the exact target.
- `plan`: describe intended work without dispatching it.
- `prepare`: perform a read-only preflight; it must not reserve resources, create guests, stage files or change target state.
- `verify`: inspect declared postconditions; it must not repair or modify the target.

The descriptor exposes the sorted capabilities as `readOnlyCapabilities`, always sets `executionAvailable: false`, and returns an empty `mutatingCapabilities` list. It also explicitly declares that prepare and verify do not mutate the target.

## Explicitly unavailable

The manifest rejects `apply`, `rollback`, shell, command, script, arbitrary URL and arbitrary path fields. No capability in this contract can dispatch a mutation or access secret material.

A future mutating adapter requires a separate protocol, signed target-bound receipts, replay protection, idempotency, postcondition verification, disposable preproduction validation, independent security review and explicit human GO. This contract does not provide that authority.
