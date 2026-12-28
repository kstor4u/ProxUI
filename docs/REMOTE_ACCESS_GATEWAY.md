# ProxUI public-access circuit breaker

## Request path

The public hostname is terminated by SWAG in its own LXC. The ProxUI frontend is reached over the private bridge. The SWAG site configuration applies Nginx `auth_request` to every request before proxying it to the frontend.

The internal auth subrequest calls `/api/remote-access/gateway-check` on the ProxUI frontend. SWAG supplies a dedicated random 256-bit token in a private request header. The backend compares it in constant time and reads the persisted `RemoteAccessState` document:

- `204`: token valid and public access enabled.
- `403`: missing/invalid token or public access disabled.
- Any upstream/database failure: Nginx denies the request (fail closed).

The auth subrequest location is `internal` and disables inherited `auth_request` to avoid recursion. Its upstream timeout is bounded to three seconds.

## State and administration

`PROXUI_REMOTE_ACCESS` sets the initial state at installation. The default is `false`. Once an administrator changes the switch, MongoDB is authoritative and survives container restarts and upgrades.

The dashboard switch is shown only to persisted administrators. Mutations pass the application-wide strict Origin/custom-header CSRF middleware, are validated with a strict boolean schema, and create an audit event. The internal gateway endpoint is not a browser control endpoint and does not accept session cookies as authorization.

The gateway token is generated on the Proxmox host during CT provisioning, stored in the ProxUI backend environment file (mode 0600), and rendered into the SWAG ProxUI vhost (mode 0600). It is not stored in the answers file or returned by the API.

## Local access and browser origins

The private CT IP/port remains directly reachable on the private network and does not pass through SWAG's public-access gate. The backend accepts both the configured local origin and the ProxUI HTTPS origin so the dashboard works from either path. Disabling the public switch does not disable direct private-IP access.

The certificate includes the ProxUI hostname once ProxUI is installed so the switch can be turned on without rewriting the certificate. DNS records and router port forwarding remain operator-managed; this feature does not create NAT rules.

## Upgrade / repair

For an existing CT, run:

```bash
./install.sh --run reconfigure_proxui
```

This provisions a gateway token if missing, synchronizes browser origins and the initial default, recreates the backend, then repairs SWAG's certificate hostname list and gated vhost.

If SWAG or the ProxUI backend is unavailable, public access is denied. Direct access to the private CT remains the recovery path.

## Validation

The installer test verifies that no public ProxUI vhost is generated before a valid gateway token exists, and that the generated vhost contains the internal auth subrequest, recursion guard, bounded timeout and token. Backend integration tests verify invalid-token denial, disabled-state denial, enabled-state authorization, and administrator/CSRF requirements for changing the switch.
