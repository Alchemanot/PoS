# POS backend: design

**Date:** 2026-12-05 · **Size:** large (whole backend) · **Mode:** ponytail ultra

## Intent
Design the hub and cloud backend so that Phases 0–12 in `PHASES.md` can be built module by module without redesign.

## What this doc does not repeat
`CLAUDE.md` already decides the processes, the four layers per module, the module→table map, `tx()`, error mapping, the outbox in both directions, `withOplog`, idempotency, the worker loop, adapters and fakes, health endpoints and testing. **This doc covers only what CLAUDE.md leaves open:**

1. How a check command works (event + projection in one transaction)
2. The API surface per module, with permissions and scenario IDs
3. Auth: device, staff session, manager approval
4. Realtime push
5. Schema gaps found in the live `pos_hub` (go into Phase 1)
6. Build order: the first thin slice
7. Decisions that need the owner

## Ultra: what I pushed back on (not built, with reason)
| Cut | Why | Upgrade when |
|---|---|---|
| Docker Compose (Phase 0) | MySQL 8.4 already runs locally, and `load_db.ps1` builds both databases | a second developer, or CI needs it |
| A JWT library | HMAC-SHA256 from `node:crypto` signs a session token in ~15 lines | never, unless an outside party must verify tokens |
| A private CA for device certificates | Devices make a self-signed cert, the hub pins its SHA-256 fingerprint (CLAUDE.md §7.3 already matches by fingerprint). `TLS_CA` is not needed for devices | a security audit asks for a CA |
| A UUID or validation library | UUIDv7 is ~10 lines on `crypto.randomBytes`; Fastify validates JSON schema itself | never |
| An ack row for every SSE message | see decision D1 | — |
| Warm-standby hub in app code | MySQL replication + a switch-over procedure is ops, not app code | Phase 12 |
| Cloud reporting/admin API now | nothing reads it before Phases 2–3 (admin) and 11 (reports) | that phase |
| A `devices/` client SDK | the clients live in `apps/`, outside this backend | — |

---

## 1. Check commands: one event, one projection, one transaction

The reference requires event sourcing for money-bearing flows (`check_event`) **and** CLAUDE.md requires optimistic locking on `order_check.version`. One counter does both:

> **`check_event.seq` = the new `order_check.version`.** The unique key `(check_id, seq)` already in the schema then enforces the optimistic lock at the database level too.

Every check command in `orders/service.js` follows the same steps inside `once(tx, …)`:

```
1. load check (no lock) and verify the device sent the current version → else 409 STALE_VERSION
2. apply the business rule (state machine, permission, 86, payment lock)
3. write projection rows (order_line, order_line_modifier, check_discount …)
4. INSERT check_event (seq = expected + 1, payload = everything needed to replay)
5. UPDATE order_check SET version = expected + 1, total_minor = :t
     WHERE id = :id AND version = :expected      → 0 rows = 409 STALE_VERSION
6. audit_event (voids, discounts, comps, refunds, no-sale, reopen, price override)
7. outbox.enqueue(entityType 'check', entityId checkId, payload = the event)
8. return the check as the device renders it, plus `sync`
```

- The projection tables are what reads use. `check_event` is the history and the replay source.
- **Replay test** (Phase 4 "done when"): `fold(events)` in `orders/replay.js` must equal the stored lines and `total_minor`. This file is used only by tests and `npm run diag`.
- Lock order from CLAUDE.md (`table_session → orders → order_check → order_line → payment → sale`) applies whenever a command takes `FOR UPDATE`.

### Event catalogue (`check_event.event_type`)
| Event | Written by | Scenario IDs |
|---|---|---|
| `check.opened` | open table / new check | ORD-E-02 (books to the current business day) |
| `lines.added` | add items with modifiers (snapshot name, price, tax rate, tax letter) | ORD-N-01, ORD-N-02, SYN-E-01 |
| `lines.removed` | draft lines only | STA-N-01 |
| `lines.sent` | send / fire a course (creates kitchen tickets in the same tx) | KDS-E-01, KDS-N-03 |
| `line.state_changed` | kitchen accepted / preparing / ready / served, ready→preparing within the window | STA-E-01 |
| `line.voided` | after send: reason + approver; after payment: refused | STA-N-01, STA-N-02, PRM-N-01 |
| `discount.applied` / `discount.removed` | within role limit, else approval | PRM-E-01 |
| `service_charge.applied` | | |
| `check.split` / `check.merged` / `check.transferred` | lines move with their kitchen status | ORD-E-01 |
| `payment.started` / `payment.approved` / `payment.declined` / `payment.failed` / `payment.unknown` | payments module, through the orders service | PAY-* |
| `check.closed` | when tenders ≥ total; creates `sale` (fiscal_pending) + `hub_fiscal_queue` in the same tx | PAY-E-01, PAY-E-02 |
| `check.fiscalised` | fiscal worker stores the fiscal number | FIS-N-01, FIS-N-02 |
| `check.reopened` | manager only, audited | |

### Money (`shared/src/money.js`, the only file that rounds)
- Line gross = `unit_price_minor × quantity + Σ modifier price × quantity`. Prices are tax-inclusive, as on the fiscal printer.
- Tax per receipt is worked out **per tax group, on the group total** (gross × rate_bp / (10 000 + rate_bp)), the way fiscal printers do it, not per line.
- The rounding rule for the tax part is printer-specific and unconfirmed (reference §8). It lives in one function with a test per fiscal producer, and a `// shortcut:` until a producer confirms it.

---

## 2. API surface

All mutating routes take `Idempotency-Key` and, for check commands, `expectedVersion`. **Perm** is a `permission.code`. An amount-limited perm reads `role_permission.limit_minor`. Over the limit, or without the perm, the call needs an approval token (§3).

### Hub, for staff devices (mutual TLS + session token)
| Module | Route | Perm | Scenarios / notes |
|---|---|---|---|
| staff | `POST /auth/pin-login` | — | offline via `hub_cached_roster`, lockout after 5 wrong PINs |
| staff | `POST /auth/approve` | the action's perm | manager PIN → approval token (§3), PRM-N-02 |
| staff | `POST /shifts/clock-in`, `/clock-out` | — | |
| devices | `POST /devices/enrol` | — (one-time code, no session) | stores the cert fingerprint |
| devices | `POST /devices/heartbeat` | — | updates `last_seen_at`, checks protocol version |
| devices | `POST /devices/:id/revoke` | `device.manage` | refused on the next request |
| venue | `GET /floor` | — | areas, tables, session status, `sync` |
| venue | `POST /business-days/open` | `day.open` | FIS-E-02: refused while yesterday's Z report is missing |
| venue | `POST /business-days/current/close` | `day.close` | REC-N-01: refused while payments are pending/unknown or sales are fiscal_pending |
| catalogue | `GET /menu?lang=` | — | with `is_86`, ETag for cheap reloads |
| catalogue | `POST /items/:id/86` | `item.86` | hub-local, pushed at once, synced up |
| orders | `POST /tables/:id/sessions` | `order.create` | opens table + order + check 1 |
| orders | `POST /tables/:id/lock`, `DELETE …/lock` | — | ORD-N-03, lock expires after 2 min without renewal |
| orders | `GET /checks/:id`, `GET /checks/:id/events?after=` | — | |
| orders | `POST /checks/:id/lines` | `order.create` | ORD-N-01, ORD-N-02 (409 with alternatives), PAY-N-03 (refused while locked for payment, client opens a new check) |
| orders | `DELETE /checks/:id/lines/:lineId` | — | draft only |
| orders | `POST /checks/:id/send` | `order.create` | body: course (optional) |
| orders | `POST /checks/:id/lines/:lineId/void` | `line.void_after_send` | reason required |
| orders | `POST /checks/:id/discounts` | `discount.apply` (limit) | PRM-E-01 |
| orders | `POST /checks/:id/service-charges` | `service_charge.apply` | |
| orders | `POST /checks/:id/split`, `POST /orders/:id/transfer`, `POST /orders/merge` | `order.move` | ORD-E-01 |
| kitchen | `GET /stations/:id/tickets` | — | KDS initial load |
| kitchen | `POST /tickets/:id/bump`, `POST /tickets/:id/lines/:lineId/state` | — | STA-E-01 |
| kitchen | `POST /tickets/:id/reprint` | — | always `is_copy`, KDS-N-03 |
| payments | `POST /checks/:id/payments` | `payment.take` | cash or card; PAY-N-01…04, PAY-E-01/02, OFF-E-01 |
| payments | `GET /payments/:id` | — | device polls a card attempt |
| payments | `POST /payments/:id/resolve` | `payment.resolve_unknown` | manager settles an `unknown` |
| payments | `POST /refunds` | `refund.create` (limit) | linked to the original sale, FIS-E-01 |
| payments | `POST /drawers/open`, `/drawers/:id/movements`, `/drawers/:id/close` | `drawer.*` | no-sale is a movement, audited |
| fiscal | `GET /fiscal/status` | — | |
| fiscal | `POST /fiscal/devices/:id/activate` | `fiscal.switch_device` | FIS-N-03 |
| fiscal | `POST /fiscal/z-report` | `day.close` | |
| fiscal | `POST /fiscal/manual-receipts`, `…/:id/reenter` | `fiscal.manual_receipt` | ISK-03 |
| orders (qr) | `POST /qr-orders/:id/confirm`, `/reject` | `qr.review` | |
| audit | `GET /notifications`, `POST /notifications/:id/ack` | — | |
| realtime | `GET /stream` | — | §4 |
| health | `GET /health/live`, `/ready`, `/queues` | — | no auth on live/ready; queues needs a session |

### Hub, for guests (venue Wi-Fi, no client cert, rate-limited per token)
| Route | Notes |
|---|---|
| `GET /qr/:token/menu?lang=` | menu only when the session is closed or unknown; allergens or "ask staff" |
| `POST /qr/:token/orders` | becomes `qr_order`; held when `venue.qr_waiter_confirm` or more than `qr_hold_over_items` items |
| `POST /qr/:token/requests` | call waiter / bring bill → `service_request` |

The guest listener is a **second Fastify instance on its own port** without `requestCert`, so a missing client certificate on staff routes can never be confused with a guest. It shares the modules.

### Cloud (hub authenticated by its client certificate)
| Route | Notes |
|---|---|
| `POST /sync/events` | upward batch, CLAUDE.md §7.2; SYN-N-01, SYN-N-02 |
| `GET /sync/feed?after=` | downward events after `sync_cursor.last_seq` |
| `GET /sync/snapshot` | a new or far-behind hub |
| `/admin/*` | Phase 2–3, catalogue/venue/staff CRUD, each write enqueues `cloud_outbox_event` |
| `/reports/*` | Phase 11, reads only |

---

## 3. Auth

- **Device:** the hub's HTTPS server uses `requestCert: true, rejectUnauthorized: false`, then an `onRequest` hook reads `req.socket.getPeerCertificate().fingerprint256` and looks it up in `device` (cached in memory for 30 s, so a revoke lands within 30 s). Unknown or revoked → 401. Protocol version outside the supported range → 426 with the minimum version.
- **Staff session:** `POST /auth/pin-login` takes `{employeeId, pin}`. The hub checks the scrypt hash from `hub_cached_roster` and returns a token: base64url(`{employeeId, deviceId, roleIds, exp}`) + HMAC-SHA256 with `POS_SECRET`. The token is bound to the device: a token presented by another certificate is refused. Lifetime 12 h; PIN switching issues a new token.
  `// shortcut: tokens are stateless, so logout is client-side and revoking one employee waits for expiry; add a revoked-token table if a venue needs instant revoke.`
- **Lockout:** 5 wrong PINs → locked for 5 minutes, stored in the roster table (gap G3) so a restart doesn't reset it.
- **Manager approval:** `POST /auth/approve {pin, action, refId, amountMinor}` returns a token for that action, ref and device, valid 60 s. The command checks it and writes the approver into `audit_event.approver_id`. This meets PRM-N-02 (tied to device and time).
- **Permission checks live in the service layer** (`staff.requirePermission(ctx, code, amountMinor, approval)`), never only in routes or UI. Phase 2 "done when".

## 4. Realtime push (SSE)

- `GET /stream` subscribes the device to topics by kind: waiter/cashier → `floor`, `menu`, `notifications:<employee>`; KDS/bar → `station:<id>`.
- **Two kinds of message:**
  - **State hints** (`floor`, `menu`, `check:<id>` changed): carry an id and the new version, but no ack. On reconnect the device reloads the screen it shows. Losing one costs a reload, never data.
  - **Must-deliver** (kitchen tickets, approval requests, guest requests): recorded in `hub_device_delivery`, acked by the device, retried, and replayed after `Last-Event-ID`. A KDS that doesn't ack within N seconds triggers the print fallback (KDS-N-01, KDS-N-02).
- In-process `Map<topic, Set<reply>>` in `realtime/sse.js`. Workers in other processes publish via the database: they write `hub_device_delivery` rows, and the API process polls that table once a second.
  `// shortcut: 1 s DB poll between worker and API processes, switch to a local socket if tickets need < 1 s.`

---

## 5. Schema gaps in the live `pos_hub` (add in Phase 1, in the generator)

Phase 1 in `PHASES.md` already lists seven new tables and the `next_attempt_at`/`dead`/index changes. Found on top of those:

| # | Table | Gap | Fix |
|---|---|---|---|
| G1 | `table_session` | nothing stops two open sessions on one table (CLAUDE.md's `ER_DUP_ENTRY` example assumes it does) | generated `open_table_id = IF(closed_at IS NULL, dining_table_id, NULL)` + unique, as `sale.primary_check_id` does |
| G2 | `table_session` | a table lock has no time, so a crashed tablet holds it forever | add `locked_at DATETIME(6)` |
| G3 | `hub_cached_roster` | no PIN lockout state | add `failed_pin_count INT`, `locked_until DATETIME(6)`; the roster sync must not overwrite them |
| G4 | `idempotency_record` | a reused key with a **different body** on the same endpoint silently gets the old answer | add `request_hash CHAR(64)`; mismatch → 422 `KEY_REUSED` |
| G5 | `hub_terminal_request` (new in Phase 1) | "one attempt per terminal at a time" needs a database guard | generated `active_terminal_id = IF(status IN ('sent','unknown'), terminal_device_id, NULL)` + unique |

## 6. Build order: thin slice first

Inside the phases, build a **cash-only slice end to end** before widening any module:

1. **Phase 0:** `git init`, npm workspaces, `shared/` (db, errors, ids, money, idempotency, outbox, audit, oplog, worker), `tools/migrate.js`, `load_db.ps1 -Suffix _test`.
2. **Phase 1:** schema additions (PHASES table + G1–G5), `docs/message-flow.md`.
3. **Slice:** PIN login → open table → add lines → send → kitchen ticket to the fake printer → cash payment → `check.closed` → fake fiscal print → sale completed. One integration test drives it over HTTP.
4. Then widen: card payments with the fake terminal and every PAY-N drill, fiscal faults, voids/discounts/approvals, split/merge, KDS, sync up, sync down, QR, stock, reports.

Why: the slice touches every shared piece (idempotency, outbox, event + projection, workers, adapters), so their bugs show up before 11 modules depend on them.

## 7. Decisions (all accepted by the owner, 2026-12-05)

| # | Question | Decision |
|---|---|---|
| D1 | CLAUDE.md §7.3 records **every** SSE message in `hub_device_delivery`. That is a database row per table-status change per tablet. | Record only must-deliver messages (§4); state hints are reload triggers. Changes CLAUDE.md §7.3. |
| D2 | How the fiscal printer is wired. The hub's `fiscal` worker drives it through an adapter, which needs the printer reachable from the hub box (LAN or serial-over-IP). If it is USB on the cashier PC, a small bridge on that PC is needed. | Ask the fiscal producer; prefer a LAN model so the hub drives it directly. |
| D3 | `PHASES.md` Phase 0 asks for Docker Compose. | Skip it; the local MySQL service and `load_db.ps1` do the job. Change Phase 0's "done when". |
| D4 | Lock timeout 2 min, session 12 h, approval 60 s, PIN lockout 5 tries / 5 min. | Accept as defaults in `.env.example`; venues rarely change them. |
| D5 | Phase 2 lists cloud admin, but nothing carries its edits to the hub before Phase 3. | Move cloud venue/staff admin to Phase 3 (owner, 2026-12-05). |
| D6 | How a tablet proves it may enrol. | A signed 15-minute QR code that carries the new device's id, so a second use collides on the primary key: no code table (owner, 2026-12-05). The first device's code comes from `npm run enrol-code -w hub` on the hub box. |

## Open questions carried from the reference (never hard-coded)
Tax-letter mapping, takeaway VAT, tax rounding per producer, whether card sales need a fiscal receipt, tips/service charges fiscal treatment, backup-device threshold, e-Faktura status, bank ECR capabilities (reference §8). Each sits behind config or an adapter.
