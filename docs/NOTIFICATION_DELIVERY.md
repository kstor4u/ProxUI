# Notification delivery and history

## Channels and preferences

V0.6 currently supports the Telegram channel only. Preferences are stored per ProxUI owner in TelegramAlertSubscription:

- node availability transitions;
- ProxUI task completion;
- important Proxmox audit events (guest lifecycle/configuration, snapshots, backups and server connection changes);
- storage threshold transitions (existing storage alert opt-in);
- maximum successful deliveries per hour: default 20, configurable from 1 to 60.

Preferences can be changed from the authenticated Notifications page or Telegram commands:
- /events nodes on|off
- /events tasks on|off
- /events operations on|off
- /events limit 1..60

The Telegram identity must be mapped through TELEGRAM_USER_MAP. The web API never accepts a Telegram chat ID from the browser.

## Persistent delivery model

NotificationDelivery is keyed uniquely by ownerId + channel + eventKey. Each record stores only a bounded title and rendered message, event type, attempt count, delivery timestamps, status and a fixed error code.

Statuses:
- pending: created but not claimed;
- sending: claimed by a worker;
- sent: Telegram accepted the message;
- failed: delivery failed; retries are bounded to three attempts with a five-minute cooldown;
- suppressed: hourly anti-noise limit reached; retained in history but not retried.

The hourly limit counts successful deliveries across the user's Telegram notifications. Suppressed events are recorded so that a threshold transition does not repeatedly spam on every polling cycle.

## Idempotency and recovery

- Node events use the exact server/node/state transition as the event key. The stored state advances only after success, suppression or terminal failure.
- Task events use the persisted ProxmoxTask ID and completion state.
- Operational events use the AuditLog ObjectId cursor. Enabling this preference seeds the cursor at the activation boundary, so historic events are not replayed.
- Storage events use server/node/storage/severity transitions.
- Unique indexes prevent duplicate records for a repeated event key after process restart.
- Failed deliveries retry after cooldown; after three attempts they become terminal and are visible as failed.

## Data minimization

- No API token, Telegram bot token, certificate, HIS manifest, raw task log, arbitrary command output or full audit details are stored in the notification message.
- Task notifications include only server, node, action and guest type/ID; arbitrary Proxmox exit text is not forwarded.
- Operational notifications include only a fixed action label and a bounded target label; audit details and IP addresses are omitted.
- The history API filters by the authenticated owner and returns Cache-Control: no-store.

## API

- GET /api/notifications?page=1&limit=50
- GET /api/notifications/preferences
- PATCH /api/notifications/preferences

The API requires an authenticated session. Preferences can be changed only after the account has an associated Telegram subscription. No notification send endpoint is exposed to the browser.
