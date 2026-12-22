# V0.9 adapter contract — safe baseline

The initial HIS adapter contract is deliberately limited to declarations that cannot mutate infrastructure.

## Allowed modes

- `status-only`: status capability only.
- `plan-only`: status, inspect and plan capabilities.

The manifest is versioned, provider-bound to HIS and bound to one exact Proxmox server, guest type and guest ID. Unknown properties and unknown capabilities are rejected. Capability order is normalized for deterministic output.

## Explicitly unavailable

The contract does not accept `apply`, `rollback`, shell, command, script, arbitrary URL or arbitrary path fields. Its descriptor always reports:

- `executionAvailable: false`
- no mutating capabilities
- no shell or remote command access
- no secret material access

A future mutating adapter requires a separate protocol, signed target-bound receipts, replay protection, preproduction validation, security review and explicit human GO. This contract does not provide that authority.
