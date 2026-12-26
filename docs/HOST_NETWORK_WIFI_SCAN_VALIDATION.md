# Wi-Fi scan: disposable VM validation

**Prerequisite:** the read-only host-agent procedure in [HOST_NETWORK_VM_VALIDATION.md](HOST_NETWORK_VM_VALIDATION.md) has a recorded GO for the exact VM image, NetworkManager version, service identity and Docker mode. This procedure is a separate, explicit opt-in check. It does not authorize Wi-Fi profile creation, connection/disconnection, credential storage, VPN, routes or captive-portal interaction.

## 1. Confirm the OS permission

On the disposable VM, record the exact NetworkManager version and the complete output of:

```sh
NetworkManager --version
sudo -u proxos-net-agent nmcli general permissions
```

Identify the Wi-Fi scan permission exposed by that installed NetworkManager version. It must permit only the scan operation for this service identity. Profile read/write, activation/deactivation, device control, route or other configuration permissions must not be granted. If the scan permission is denied, ambiguous, or requires broad privileges, stop with NO-GO. Do not add capabilities, run the agent as root, or install a broad Polkit rule.

## 2. Enable the scan only for this VM test

The agent deliberately defaults to disabled. After the permission review above, enable the explicit flag in a systemd drop-in:

```sh
sudo install -d -m 0755 /etc/systemd/system/proxos-host-agent.service.d
printf '%s\\n' '[Service]' 'Environment=HOST_AGENT_WIFI_SCAN_ENABLED=true' \\
  | sudo tee /etc/systemd/system/proxos-host-agent.service.d/20-wifi-scan-validation.conf >/dev/null
```

Then restart and verify the effective setting:

```sh
sudo systemctl daemon-reload
sudo systemctl restart proxos-host-agent.service
sudo systemctl show proxos-host-agent.service -p Environment
```

Do not change the service identity, capability set, D-Bus socket access, runtime directory or Compose mount as part of this test.

## 3. Exercise the bounded scan

Use the ProxUI administrator session and scan one Wi-Fi interface identified by the status view. Confirm the request is made only through the authenticated admin API:

- `GET /host-network/wifi/scan?interface=<interface>`
- A valid result contains only SSID, BSSID, signal strength, frequency, security classification, interface and observation time.
- A malformed interface is rejected before the agent is called.
- The API enforces five requests per minute per client.
- The agent enforces a 30-second cooldown per interface; a repeated scan during the cooldown returns HTTP 429.
- Unknown query parameters, duplicate interface parameters, request bodies and unsupported agent paths are rejected.
- Anonymous and non-admin sessions cannot invoke the endpoint.

Do not capture or publish raw profiles, credentials, D-Bus payloads or unrelated network details. Do not use the scan to connect to, authenticate with, or bypass a network.

## 4. Verify no configuration mutation

Capture these read-only snapshots immediately before and after the scan and compare them:

```sh
nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device status
ip -brief address
ip route show table all
```

The scan may briefly use the wireless radio but must not alter connection association, profiles, addresses, routes or VPN state. Inspect the agent journal and confirm it contains no credentials or raw profile data:

```sh
journalctl -u proxos-host-agent.service --since '-10 minutes' --no-pager
```

Any unexpected state change, secret exposure, permission expansion, unbounded response, or unsupported request being accepted is NO-GO.

## 5. Disable the feature after validation

Remove the drop-in override (or set the flag to false), then reload and restart:

```sh
sudo rm /etc/systemd/system/proxos-host-agent.service.d/20-wifi-scan-validation.conf
sudo systemctl daemon-reload
sudo systemctl restart proxos-host-agent.service
sudo systemctl show proxos-host-agent.service -p Environment
```

Verify that `GET /v1/wifi/scan` now returns 404 at the agent boundary and that status diagnostics continue to work. The default installation must remain scan-disabled.

## GO / NO-GO record

Record the VM image, exact OS/systemd/NetworkManager/Node/Docker versions, the service account UID/GID, the effective scan permission decision, the scan result shape (with SSID/BSSID redacted in shared evidence), rate-limit results, before/after interface/address/route comparison, and operator conclusion.

A GO applies only to the exact tested tuple and the read-only scan operation. It does not approve saved-profile inventory, profile writes, Wi-Fi connection changes, VPN, routes or captive portal authentication. Those require separate designs, validation and explicit approval.
