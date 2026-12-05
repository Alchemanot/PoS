# Message flow: every queue, who writes it, who reads it, what happens after the last retry

The Phase 1 deliverable (`PHASES.md`). One page, kept current: when a queue changes, change this table (CLAUDE.md §13 step 6).
Statuses are the CHECK lists in `tools/gen_schema_drawio.py`. Retry counts and backoff are config, set when each worker is built; nothing here hard-codes them.

## Queues

| Queue (where) | Written by (same transaction as) | Read by | Order and retry | After the last retry |
|---|---|---|---|---|
| `hub_outbox_event` (hub) | any hub service through `shared/outbox.js enqueue()` (the business change) | `outbox-sender` worker, one per hub (`GET_LOCK`) → `cloud POST /sync/events` | `status='pending'` in `(created_at, seq)` order; the cloud stops at the first failure and returns the last applied event; `attempts` + `next_attempt_at` back off the batch | `status='dead'` + `dead_letter` row + `notification` (`manager_alert`). Later events **for the same entity** wait behind it (per-entity order); other entities keep flowing |
| `cloud_outbox_event` (cloud) | cloud services (catalogue, roster, settings change) | hub `inbox-puller`: events after `sync_cursor(peer_type='cloud', direction='down').last_seq` | gapless `seq` per venue; each event applied with its `hub_inbox_event` row, then the cursor moves | never skipped: sync pauses, `cloud_support_incident` raised, the event is retried after a fix. A hub too far behind gets a full snapshot |
| `hub_print_job` (hub) | `kitchen` service when a ticket fires (the ticket) | `print` worker → printer adapter | `status` pending → sent → acked; `next_attempt_at` backoff; reprints are new jobs with `is_copy` | backup printer (`station_output.is_backup`), then `status='dead'` + `notification` (`device_failure`) to waiter and manager within seconds. No ticket is silently lost (KDS-N-*) |
| `hub_device_delivery` (hub) | hub services for must-deliver pushes only: `kitchen_ticket`, `approval_request`, `service_request` (decision D1) | hub API process (polls once a second) → SSE `GET /stream`; the device acks | pending → sent → acked; replayed after `Last-Event-ID` on reconnect; `next_attempt_at` backoff | `status='dead'`; a kitchen ticket falls back to its printer (KDS-N-01/02); `notification` to the manager |
| `hub_fiscal_queue` (hub) | `fiscal` service when a check is paid (the `sale` row in `fiscal_pending`) | `fiscal` worker → fiscal adapter | pending → printing → done; on any error **ask `lastReceipt()` before printing again** (never two receipts); on restart, finish pending sales first (FIS-N-02) | `status='dead'` + `dead_letter`; sales on that device stay blocked; manager alert; backup device needs manager approval |
| `hub_terminal_request` (hub) | `payments` service before calling the terminal (the pending `payment`), then committed | `terminal-recovery` worker, for rows still `sent` after the timeout | one active attempt per terminal (G5: `sent` or `unknown` blocks the next); recovery calls `status(paymentId)` **before** any new attempt | approved → recorded once; `not_found` → failed, next attempt gets a new payment ID; `unreachable` → `unknown`, terminal blocked + `reconciliation_item` (`payment_unknown`) until a manager checks |
| `cloud_b2b_invoice` (cloud) | cloud when a B2B sale arrives | `efaktura` worker → e-Faktura | queued → submitted → accepted; retried while the platform is down | `rejected` / `failed` → manager alert |

## Supporting tables (not queues)

| Table | Role |
|---|---|
| `cloud_received_event` | the cloud's duplicate guard for upward events: insert first, skip on duplicate key |
| `hub_inbox_event` | the hub's duplicate guard for downward events (`applied` or `skipped`) |
| `sync_cursor` | where each side resumes; unique per `(peer_type, peer_id, direction)` |
| `dead_letter` | everything any worker gave up on, open until `resolved_by` / `resolved_at` are set by a manager |
| `idempotency_record` | stored answers for device retries; a reused key with another endpoint or body is refused (G4) |
| `operation_log` | one row per attempt at any outside call (`kind` = `<adapter>.<operation>`), written outside the business transaction |
| `notification`, `service_request` | state shown to staff; `service_request` reaches the waiter through `hub_device_delivery` |

## Clean-up (`cleanup` worker)

Deletes old `idempotency_record`, `delivered` outbox events, acked deliveries and old `operation_log` rows after a set number of days. **Never** deletes `dead_letter` rows that are unresolved, or anything financial or fiscal (5-year retention, reference §4).
