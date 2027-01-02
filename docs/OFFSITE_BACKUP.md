# Scheduled encrypted off-site MongoDB backups

ProxUI provides a Restic-backed runner and a systemd timer. The runner creates a compressed logical MongoDB archive, streams it into an encrypted Restic repository, applies a bounded retention policy grouped by host and tags (not by the changing stdin archive filename), and records the archive SHA-256, byte count and Restic snapshot ID. A local repository is rejected by default.

## Requirements

- A dedicated off-host SFTP, S3, REST, B2, Azure, GCS or rclone Restic repository in a separate failure domain.
- Restic, jq, Docker Compose and the ProxUI deployment installed on the host.
- A dedicated remote backup identity with least-privilege access.
- A Restic password file owned by root with mode 0600 or 0400; every existing component of its path and the Compose directory/file path must be a real, non-symlink path.
- For SFTP: a dedicated SSH key and a host key verified out of band. Do not disable host-key checking.

## Configure

1. Create the protected configuration directory and password:
   ~~~bash
   sudo install -d -o root -g root -m 0700 /etc/proxui
   sudo install -o root -g root -m 0600 deployment/offsite-backup.env.example /etc/proxui/offsite-backup.env
   sudo sh -c 'umask 077; openssl rand -base64 48 > /etc/proxui/restic-password'
   sudo install -d -o root -g root -m 0700 /root/.ssh
   ~~~
2. Edit /etc/proxui/offsite-backup.env. Set the actual remote repository, absolute Compose directory, stable host label and retention policy. Keep PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false.
3. For SFTP, install the dedicated private key as /root/.ssh/id_ed25519 (0600) and a separately verified known_hosts file as /root/.ssh/known_hosts (0644). Restrict the remote account to this repository. Restic retention pruning requires delete permission within this repository; use provider-side immutable retention or a separately administered retention control if protection against deletion by the backup identity is required.
4. Initialize the encrypted repository once:
   ~~~bash
   sudo bash -c 'set -a; . /etc/proxui/offsite-backup.env; set +a; restic init'
   ~~~
5. Store a protected recovery copy of the Restic password separately from the repository and the ProxUI host. Without it, the backup data is unrecoverable.

## Install the runner and schedule

~~~bash
sudo install -o root -g root -m 0750 scripts/backup-mongodb-offsite.sh /usr/local/sbin/proxui-backup-mongodb-offsite
sudo install -o root -g root -m 0644 deployment/systemd/proxui-backup.service /etc/systemd/system/
sudo install -o root -g root -m 0644 deployment/systemd/proxui-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start proxui-backup.service
sudo systemctl status proxui-backup.service --no-pager
sudo cat /var/lib/proxui-backup/last-success.json
sudo systemctl enable --now proxui-backup.timer
systemctl list-timers proxui-backup.timer
~~~

The timer runs daily at 02:15 UTC/local system time with a randomized delay and persistent catch-up after downtime. A failed service must be investigated; do not infer success from a running timer. Alert on service failures and when last-success.json becomes older than the agreed RPO.

The temporary plaintext archive is created under the systemd-managed /run/proxui-backup directory (tmpfs) with mode 0600 and deleted on exit; it is not staged on persistent disk. Restic encrypts data before upload. The evidence record is root-only and contains no credentials or repository URL.

## Restore validation

Restore from the remote repository into an isolated disposable MongoDB instance using the same Restic password. Verify the archive SHA-256 against last-success.json before mongorestore. Follow the destructive restore lock and reconciliation steps in the V1 production runbook; never restore over production as a test.

CI runs a fake Docker/Restic test for the runner's safety and command contract, plus a real Restic local-repository integration that verifies the encrypted payload, repository integrity, restored archive checksum and actual retention pruning. The integration seeds 13 distinct monthly snapshots, runs the configured `forget --prune` policy, and verifies that the oldest monthly snapshot is removed. Production retention groups snapshots by host and tags so the changing `--stdin-filename` does not split each archive into a separate group. The systemd unit also applies kernel, clock, namespace, realtime-scheduling and syscall-architecture restrictions; CI asserts these unit directives but does not replace a host-level sandbox review. These checks do not prove remote connectivity, independent failure-domain separation, actual retention pruning on the configured remote repository, recovery of the production Restic password or a successful off-host restore. Those remain explicit release evidence gates.
