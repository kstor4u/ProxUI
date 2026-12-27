# Host network agent: disposable Linux VM validation

**Status:** required human validation procedure for the read-only host-network diagnostics. It is not approval to enable host management or to run network-changing operations. Run only on a disposable Linux VM with a console/snapshot recovery path; never use a developer workstation or a production ProxUI host.

Run repository-relative commands from a disposable checkout of the exact PR/release under test. Never capture raw Compose configuration: it may contain resolved environment values. The inspection command below filters output to group and mount metadata only.

## Safety rules

- Take a VM snapshot and confirm console access before installing the agent. Use an isolated test network with no production routes or credentials.
- Do not install permissive D-Bus or Polkit rules. Do not edit NetworkManager profiles, connect/disconnect devices, scan Wi-Fi, or change addresses/routes during this procedure.
- The only agent request allowed during validation is `GET /v1/status`. The agent itself should reject every other method/path. Do not point mutation probes at the broader ProxUI API.
- Record command output with secrets removed. This procedure must not collect Wi-Fi keys, full profile data, or private network credentials.
- Any unexplained permission, identity mapping, policy, protocol, or version result is **NO-GO**. Do not fix it by adding capabilities, making the runtime directory writable, granting broad D-Bus/Polkit rights, or running the agent as root.

## Support matrix and evidence

The initial design targets Linux + systemd + NetworkManager + Node.js >= 22.12. This is a candidate scope, not a claim that a distribution/version has passed validation. A tuple is supported only after an operator completes this procedure and records the exact results below. Do not infer support for other point releases or container modes.

| Distribution/profile | Exact image/release | systemd | NetworkManager | Docker mode | Result/evidence |
| --- | --- | --- | --- | --- | --- |
| Debian stable candidate | Record `/etc/os-release` | Record `systemd --version` | Record `NetworkManager --version` | rootful, rootless, or userns-remap | Pending human VM run |
| Ubuntu LTS candidate | Record `/etc/os-release` | Record `systemd --version` | Record `NetworkManager --version` | rootful, rootless, or userns-remap | Pending human VM run |
| Fedora stable candidate | Record `/etc/os-release` | Record `systemd --version` | Record `NetworkManager --version` | rootful, rootless, or userns-remap | Pending human VM run |

Record actual versions; do not write a broad label such as “latest”. A profile that uses another network manager, lacks systemd, or lacks NetworkManager is unsupported and must remain unavailable/read-only. Record Node and Docker/Compose versions too:

```sh
cat /etc/os-release
systemd --version | head -n 1
NetworkManager --version
node --version
docker version --format '{{.Server.Version}}'
docker compose version
docker info --format 'rootless={{.SecurityOptions}} driver={{.Driver}}'
```

## 1. Install and inspect the dedicated identity

Follow the read-only agent installation instructions in `deployment/README.md` using the release under test. Before starting the service, verify the dedicated identity and runtime directory configuration:

```sh
getent passwd proxos-net-agent
getent group proxos-net-agent
id proxos-net-agent
systemctl cat proxos-host-agent.service
systemd-analyze security proxos-host-agent.service
```

Expected: `proxos-net-agent` is a system account with `/usr/sbin/nologin`, has no unrelated supplementary groups, and the unit uses that account and group, `RuntimeDirectoryMode=0750`, `UMask=0007`, `NoNewPrivileges=yes`, an empty capability bounding/ambient set, `RestrictAddressFamilies=AF_UNIX`, and the documented systemd filesystem/kernel restrictions. Review every systemd security warning; a warning without an explicit explanation and acceptance is NO-GO. Do not add capabilities to clear warnings.

After starting the unit, inspect effective IDs and filesystem modes:

```sh
systemctl start proxos-host-agent.service
systemctl show proxos-host-agent.service -p User -p Group -p SupplementaryGroups -p CapabilityBoundingSet -p AmbientCapabilities -p NoNewPrivileges
AGENT_PID="$(systemctl show -p MainPID --value proxos-host-agent.service)"
ps -o pid,euid,egid,groups,comm -p "$AGENT_PID"
grep -E '^Cap(Inh|Prm|Eff|Bnd|Amb):' "/proc/$AGENT_PID/status"
stat -Lc '%A %a %U:%G %u:%g %n' /run/proxos-network-agent /run/proxos-network-agent/agent.sock
namei -l /run/proxos-network-agent/agent.sock
getcap "$(command -v node)" 2>/dev/null || true
```

Expected: service process EUID/EGID equal the dedicated account/group; every capability value in `/proc/$AGENT_PID/status` is `0000000000000000`; runtime directory is owned by the agent account/group with mode `0750`; socket is owned by the same account/group with mode `0660`; and no unexpected path component grants other users traversal or write access. Record numeric UID/GID and modes. The group write bit on the socket permits connection; it does not grant filesystem write access to the read-only container mount.

## 2. Verify actual D-Bus and Polkit authorization

Do not treat the source-code method allowlist as an OS security boundary. The service runs as a local Unix user, so inspect the host's effective bus policy and NetworkManager authorization as that exact account:

```sh
sudo -u proxos-net-agent env DBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/dbus/system_bus_socket \
  nmcli general permissions
sudo -u proxos-net-agent busctl --system list --no-pager
sudo -u proxos-net-agent busctl --system introspect org.freedesktop.NetworkManager \
  /org/freedesktop/NetworkManager org.freedesktop.NetworkManager
```

Expected: the account can make only the read calls required by the installed agent on this NetworkManager version. Capture the `nmcli general permissions` output and compare every permission with the exact deployed agent operations. Any `yes`/authorization for profile modification, activation/deactivation, device control, connectivity changes, or other write operation is NO-GO for enabling the service unless a separate security review establishes that it is not effective for this identity. Never install an allow-all rule to make a check pass.

The read-only agent performs NetworkManager object discovery and reads a fixed set of properties. Confirm the effective Polkit action decisions using the host's installed action catalogue and policy tools; availability/semantics differ by distribution, so retain the exact command and output used:

```sh
grep -R -n 'org.freedesktop.NetworkManager' /usr/share/polkit-1/actions 2>/dev/null
pkcheck --version
sudo -u proxos-net-agent nmcli general permissions
```

If the distribution provides an authorization-check command that can evaluate the target Unix UID without granting it, record checks for the exact actions shown by the installed NetworkManager policy. Do not invoke an authorization tool with an option that grants, caches, or interactively approves access. If effective permissions cannot be determined unambiguously, the result is NO-GO. This version of ProxUI does not ship a custom D-Bus or Polkit policy; do not claim that the in-process allowlist constrains a compromised agent.

## 3. Check backend group and mount permissions

First record the host numeric group and set the Compose variable. Inspect the resolved configuration before starting the optional overlay:

```sh
getent group proxos-net-agent
export PROXOS_NETWORK_AGENT_GID="$(getent group proxos-net-agent | cut -d: -f3)"
docker compose -f deployment/docker-compose.yml -f deployment/docker-compose.host-network.yml config --format json \
  | jq '{services: (.services | with_entries(.value |= {group_add, volumes}))}'
docker compose -f deployment/docker-compose.yml -f deployment/docker-compose.host-network.yml up -d --build
BACKEND_ID="$(docker compose ps -q backend)"
docker inspect --format '{{json .HostConfig.GroupAdd}} {{json .Mounts}}' "$BACKEND_ID"
docker exec "$BACKEND_ID" id
docker exec "$BACKEND_ID" stat -Lc '%A %a %u:%g %n' /run/proxos-network-agent /run/proxos-network-agent/agent.sock
docker exec "$BACKEND_ID" awk '$5 ~ /proxos-network-agent/ {print}' /proc/self/mountinfo
```

Expected: only the backend has the supplemental numeric agent GID and the dedicated runtime directory mount; the mount is read-only, and the container can traverse the directory and connect to the socket. The frontend and MongoDB must not have the mount or supplemental GID. The numeric IDs must match the intended host group under this runtime mode.

Repeat on separate disposable VMs for each Docker mode claimed as supported: normal rootful Docker, rootless Docker, and/or user-namespace remapping. Record host UID/GID, container UID/GID/group list, mount options, and test result for each. Rootless/userns mappings can make a numerically matching GID ineffective or map it unexpectedly. A mismatch or denied connection is NO-GO for that mode; do not switch to privileged mode, broaden directory permissions, or expose the system bus to work around it.

## 4. Exercise only the read-only agent protocol

Run the one supported read request from the backend container. This queries status and does not request a scan, profile operation, or network change:

```sh
docker exec "$BACKEND_ID" node -e '
const net = require("node:net");
const socket = net.createConnection("/run/proxos-network-agent/agent.sock");
socket.on("connect", () => socket.write("GET /v1/status HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n"));
socket.pipe(process.stdout);
socket.on("error", error => { console.error(error.message); process.exitCode = 1; });
'
```

Expected: HTTP 200 (or a bounded generic unavailable/partial response if NetworkManager data is unavailable), valid JSON in the documented schema, no secrets, and no raw D-Bus error text. Confirm unauthorized users receive 401 and an authenticated non-admin receives 403 from the ProxUI API; confirm an admin receives only the bounded read-only status. Do not put credentials in the command line or recorded output.

Verify that the socket mount is read-only and that the agent rejects other methods without calling NetworkManager. These requests target only the dedicated agent socket:

```sh
docker exec "$BACKEND_ID" node -e '
const net = require("node:net");
for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
  const socket = net.createConnection("/run/proxos-network-agent/agent.sock");
  socket.on("connect", () => socket.end(`${method} /v1/status HTTP/1.1\r\nHost: local\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
  let response = "";
  socket.on("data", chunk => response += chunk);
  socket.on("end", () => { console.log(method, response.split("\r\n", 1)[0]); if (!/^HTTP\/1\.1 405\b/.test(response)) process.exitCode = 1; });
  socket.on("error", () => { process.exitCode = 1; });
}
'
```

Expected: each non-GET method returns `405`; unsupported GET paths return `404`; requests with a body or transfer-encoding return `400`. For the additional safe rejection cases, use the same socket-only probe and substitute each exact request line below; each should return the listed status:

```text
GET /v1/unknown HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n  -> 404
GET /v1/status HTTP/1.1\r\nHost: local\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}  -> 400
GET /v1/status HTTP/1.1\r\nHost: local\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n2\r\n{}\r\n0\r\n\r\n  -> 400
```

These checks validate rejection at the agent boundary, not the underlying OS policy. Inspect the installed source/build and tests to confirm there are no write routes or NetworkManager write method calls. Do not create a “negative” test by trying real profile activation/deletion, Wi-Fi scanning, or route changes.

## 5. Confirm no network mutation occurred

Before and after the checks, capture read-only snapshots and compare them. Do not invoke `nmcli connection up/down/modify/delete`, `ip address/route add|del`, Wi-Fi scan commands, or any D-Bus write method.

```sh
nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device status
ip -brief address
ip route show table all
systemctl is-active proxos-host-agent.service
journalctl -u proxos-host-agent.service --since '-10 minutes' --no-pager
```

Expected: interface state, addresses, routes, and connection association are unchanged across the run; agent logs contain no credentials or arbitrary D-Bus payloads. A difference not explained by unrelated VM services is NO-GO and requires investigation. Also verify from the release diff that the agent has only the documented read endpoint and that backend auth tests include anonymous denial, non-admin denial, and admin success. This is the regression proof for this read-only tranche; it does not claim that the OS policy would block a compromised process unless section 2 proves that separately.

## GO / NO-GO record

For every exact distribution/systemd/NetworkManager/Node/Docker tuple, attach a sanitized evidence record to the PR or release review with:

- VM image identifier, snapshot/recovery confirmation, and test date;
- exact OS, systemd, NetworkManager, Node, Docker and Compose versions;
- service account numeric UID/GID, supplementary groups, capabilities, runtime directory/socket owner and modes;
- effective NetworkManager permission output and the Polkit/bus-policy interpretation for the service identity;
- backend container UID/GID/groups, host-to-container mapping, socket stat, and read-only mount evidence for the Docker mode;
- GET and rejection-probe status codes, admin/non-admin API results, and confirmation no credentials were present in evidence;
- before/after interface, address and route comparison;
- operator name, conclusion and any deviations.

**GO for read-only diagnostics on this tuple** only if all expected identities/modes match, only the backend can connect through the intended group, the mount is read-only, effective OS permissions are understood and no prohibited write authorization is effective, the API keeps admin isolation, unsupported agent requests are rejected, and the VM network state remains unchanged. GO applies only to the exact tuple and read-only diagnostics.

**NO-GO** if a version is unrecorded, NetworkManager/systemd is not the tested implementation, the agent has capabilities or extra groups, any other container can access the socket, UID/GID mapping is ambiguous, the mount is writable, effective bus/Polkit rights are broad or unknown, an unsupported request is accepted, secrets appear, or any network state changes. Keep the Compose overlay disabled and do not proceed to Wi-Fi scanning or any write feature until a human resolves the finding, repeats the full procedure, and records a GO. This document intentionally does not authorize Wi-Fi scanning; that remains gated by the owner's explicit instruction after VM validation.
