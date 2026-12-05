# Hospitality POS — Backend (CLAUDE.md)

> You are the **senior backend engineer** on this project. Read this file, then the domain rules it imports, before every task.
> When a task conflicts with a rule here or in the reference, **stop and flag it**. Don't quietly deviate.

@../reference/CLAUDE.md

The import above is the domain reference (architecture, money, fiscal, payment rules, scenario IDs). This file covers **how the backend is built**. Read `PHASES.md` (build order and "Done when" checks) at the start of each phase. It isn't imported, to keep every session's context small.
The order of authority when sources disagree is: `../reference/CLAUDE.md` (domain rules) → this file (engineering rules) → `PHASES.md` (build order) → everything else.

---

## 1. Where things stand (update this section when it changes)

| Part | State |
|---|---|
| Schema generator `tools/gen_schema_drawio.py` | ✅ Single source of truth for all tables |
| `db/mysql/01_core.sql`, `02_hub_only.sql`, `03_cloud_only.sql` | ✅ Generated, loaded into local MySQL 8.4 |
| Local databases `pos_hub` (78 tables), `pos_cloud` (77 tables) | ✅ Built by `tools/load_db.ps1`, seeded from `db/mysql/seed.sql` (+ `seed.hub.sql`: the dev PIN roster; dev PINs in its header comment). `-Suffix _test` builds `pos_hub_test` / `pos_cloud_test` |
| Phase 1 sync tables (`cloud_outbox_event`, `hub_inbox_event`, `sync_cursor`, `hub_device_delivery`, `hub_terminal_request`, `dead_letter`, `service_request`) | ✅ Generated with design gaps G1–G5, CHECK lists on every status/kind column, `(status, next_attempt_at)` queue indexes. Queues documented in `docs/message-flow.md` |
| Migration runner `tools/migrate.js`, `schema_migrations` | ✅ Applies `db/mysql/migrations/NNNN_name[.hub|.cloud].sql`; `load_db.ps1` stamps them on a fresh build. `0001`–`0003` (Phase 1) proven equal to a fresh build |
| Schema drift check `npm run check:schema` | ✅ Regenerates and fails if `db/mysql` or the diagram differ from git. The generator is now deterministic |
| `shared/` | ✅ db, errors, ids, money, time, idempotency, outbox, audit, oplog, worker, with tests (Phase 0) |
| `hub/` application code | ✅ Phase 2: Fastify app over mutual TLS (`app.js`, `server.js`), modules `devices` (QR enrolment, heartbeat, revoke), `staff` (PIN login, lockout, approval, `requirePermission`), `venue` (business day, shifts), `sync` (sync state). Tests run over real TLS with the certificates in `hub/test/fixtures` |
| `cloud/` application code | ❌ Not started. Cloud admin moved to Phase 3 with the sync that delivers it (decision D5) |
| Git | ✅ `main` pushed to `github.com/Alchemanot/PoS` (public), LF line endings (`.gitattributes`). No CI service yet: `npm run ci` is the local CI |

The old prototype in `C:\Users\alcea\PoS system` (PostgreSQL + Fastify) is **reference only**. Its patterns (transaction helper, error mapping, scrypt PINs, signed tokens) may be ported, but **its schema is obsolete**. Never connect this code to its database.

---

## 2. Working style: ponytail plugin + project overrides

This project uses the **ponytail** plugin (Claude Code: `/plugin marketplace add DietrichGebert/ponytail`, then `/plugin install ponytail@ponytail`; needs `node` on PATH). It runs at the **full** level by default.

**Ponytail's ladder** applies to every change. Take the first rung that fully works:
1. Does it need to exist? If not, skip it and name it in one line.
2. Is it already in this codebase? Use it the way the surrounding code does.
3. Is it in the standard library or the platform (Node, MySQL)? Use it.
4. Is it an installed dependency? Use it. **Never add a dependency for a few lines.**
5. Can it be one line that a reader understands at a glance?
6. Otherwise, write the minimum code that works.

**Ponytail never cuts the following, and neither do we:** validation at trust boundaries (HTTP, devices, cloud sync), error handling that prevents data or money loss, security, or the tests for money, fiscal and concurrency logic.

**Levels:** `/ponytail ultra` when designing a new module (it questions scope first). `/ponytail lite` for exploratory spikes. `full` for everything else.

### Project overrides (they win over ponytail defaults)
- **Comments: every code section says what it does.** This is stricter than ponytail's "only why" rule, and it's required here so anyone can find a fault fast.
  - Every file starts with a 1–3 line **header**: what the file is for and which module owns it.
  - Every exported function, route, SQL statement and logical block gets a **one-line "what" comment** above it.
  - Add a **"why" comment** to any line whose reason isn't obvious (locks, ordering, retries, legal rules).
  - Mark a known shortcut as `// shortcut: <the limit>, <when to upgrade>`. `/ponytail-debt` collects them.
- **Approved dependencies:** `fastify`, `mysql2`. Anything else needs a one-line justification in the PR/commit and an entry in §11.
- **Plain JavaScript (ESM) on Node 24 LTS.** Use JSDoc types on exported functions.
  `// shortcut: no TypeScript build, add tsc --checkJs in CI when a second developer joins.`

---

## 3. Commands

```powershell
# Build both databases from the generated SQL + seed (refuses to overwrite without -Recreate)
powershell -ExecutionPolicy Bypass -File tools/load_db.ps1
powershell -ExecutionPolicy Bypass -File tools/load_db.ps1 -Recreate   # drop and rebuild both

powershell -ExecutionPolicy Bypass -File tools/load_db.ps1 -Suffix _test -Recreate  # test databases

# Change the schema: edit tools/gen_schema_drawio.py, then regenerate ALL outputs
python tools/gen_schema_drawio.py
npm run check:schema                # fails if db/mysql or pos_schema.drawio differ from what the generator makes
npm run migrate                     # apply pending migrations (MIGRATE_DATABASE_URL, MIGRATE_TARGET in .env)
npm run ci                          # schema check + all tests, the local CI

# Once the app exists (npm workspaces at the repo root)
npm install                         # install all workspaces
npm test                            # every module's tests, hub + cloud + shared
npm test -w hub -- --test-name-pattern=payments   # one module only
npm run start -w hub                # hub API on the LAN
npm run enrol-code -w hub -- --kind cashier --name "Till 1" --by <employee id>   # QR code for the venue's first device
npm run start -w cloud              # cloud API
npm run worker -w hub -- outbox-sender   # run ONE worker in the foreground, for debugging
npm run diag -w hub                 # health snapshot: queues, stuck rows, device status (§9)
```

---

## 4. Hard rules (never break these)

1. **Never hand-edit** `db/mysql/0*.sql` or `pos_schema.drawio`. Change the generator, regenerate, and commit together.
2. **Never type or store the MySQL root password.** `db/mysql/local.cnf` holds the throwaway `pos_dev` login for local work only.
   `// shortcut: local.cnf is plaintext inside a OneDrive-synced folder, move it outside OneDrive or into mysql_config_editor before real data exists.`
3. **Never drop a database** except through `load_db.ps1 -Recreate` on local dev databases.
4. **Money** is `BIGINT` minor units (denars) and a JS `number` checked with `Number.isSafeInteger`. **No floats, no `toFixed`, no rounding** except in `shared/src/money.js`.
5. **Time** is `DATETIME(6)` in UTC. Every connection sets `time_zone = '+00:00'`. Convert to `Europe/Skopje` only for display and for the business-day cut-off.
6. **IDs** are UUIDv7 `CHAR(36)`. Devices generate their own IDs offline. The server uses `shared/src/ids.js`.
7. **Every mutating endpoint takes an `Idempotency-Key`** (UUID). A retry returns the stored original response (§6.3).
8. **One transaction per command.** The business change, `audit_event`, the outbox event and the idempotency record are written in the **same** transaction, or none of them are.
9. **Every call to an outside system** (fiscal device, card terminal, printer, cloud, e-Faktura) goes through an adapter and writes one `operation_log` row per attempt.
10. **Never print two fiscal receipts for one sale, and never charge a card twice.** On timeout or crash, **ask the device first** (`lastReceipt()` or `status(paymentId)`) before retrying.
11. **Tests never touch real hardware or real money.** Use the fake adapters (§7.3).
12. **The app's MySQL user has DML only** (`SELECT, INSERT, UPDATE, DELETE`). DDL runs only through the migration runner's user.

---

## 5. Architecture

### 5.1 Processes

```
 devices (waiter app, cashier, KDS, bar, QR menu)
        │  HTTPS + mutual TLS on the venue LAN      ▲ SSE push (tickets, table status, 86)
        ▼                                           │
 ┌──────────────── VENUE HUB (one per venue) ─────────────────┐
 │ hub API (Fastify)  ── modules ──  MySQL pos_hub            │
 │ workers: outbox-sender · inbox-puller · print · fiscal ·   │
 │          terminal-recovery · cleanup                       │
 │ adapters: fiscal printer · card terminal · ticket printers │
 └───────────────┬───────────────────────────▲────────────────┘
   hub_outbox_event (up) │ HTTPS  │ cloud_outbox_event (down)
                 ▼                           │
 ┌──────────────────────── CLOUD ─────────────────────────────┐
 │ cloud API (stateless, N instances) ── MySQL pos_cloud      │
 │ workers: outbox-publisher · efaktura · settlement-import   │
 └────────────────────────────────────────────────────────────┘
```

- **The hub is the authority during service.** It must work with the internet down (reference §2).
- **The cloud is the system of record** for the catalogue, configuration, users and reporting.
- **The API and the workers are separate processes from the same codebase.** If a worker crashes, ordering keeps working; if the API crashes, the queues are untouched. Either can be restarted on its own for debugging.

### 5.2 Modular monolith, with each module in four layers

Each business area is a **module** that owns its tables. A request flows in one direction only:

```
routes.js  →  service.js  →  repo.js  →  MySQL
(HTTP in/out,  (business rules,  (SQL only,
 validation)    transactions)     no rules)
                    │
                    └→ adapters/ (outside systems), shared/ (db, money, ids, outbox, audit)
```

- **routes.js** validates input with JSON schema, reads the auth context, calls one service function and shapes the response. It has **no SQL and no business rules**.
- **service.js** holds the business rules and opens the transaction. It is the **only** layer that calls `tx()`, adapters or the outbox.
- **repo.js** has one function per SQL statement and takes a `conn`. It has **no rules and no HTTP knowledge**.
- **schemas.js** holds the request and response JSON schemas, which also document the API.
- A module **never imports another module's repo**. It calls the other module's `service.js` export instead. This keeps each module's failures inside the module.

**Why this matters for debugging:** a wrong HTTP status is in routes; a wrong total or a rule broken is in service; a wrong row is in repo or SQL. Each layer is testable on its own.

### 5.3 Hub modules (map to `PHASES.md`)

| Module | Owns tables | Phase |
|---|---|---|
| `venue` | venue, revenue_center, dining_area, dining_table, business_day, shift | 2 |
| `staff` | employee*, role*, permission, hub_cached_roster | 2 |
| `devices` | device, hub_device_delivery | 2 |
| `catalogue` (read side) | menu*, item*, modifier*, tax_group, price_level, prep_station, station_* | 3 |
| `sync` | hub_outbox_event, hub_inbox_event, sync_cursor, dead_letter | 1, 3, 8 |
| `orders` | orders, table_session, order_check, check_event, order_line*, check_discount, check_service_charge, qr_order | 4, 9 |
| `kitchen` | kitchen_ticket*, hub_print_job | 5 |
| `payments` | payment, hub_terminal_request, refund*, cash_drawer_session, cash_movement | 6 |
| `fiscal` | fiscal_device, sale, sale_tax_line, hub_fiscal_queue, z_report*, manual_receipt_isk03 | 7 |
| `stock` | inventory_item, recipe_line, stock_*, purchase*, supplier, waste | 10 |
| `audit` | audit_event, operation_log, notification, reconciliation_item | all |

---

## 6. Project structure

```
pos/
├─ CLAUDE.md                     # this file
├─ PHASES.md                     # build order and "done when" checks
├─ package.json                  # npm workspaces: shared, hub, cloud
├─ .env.example                  # every setting, documented; real .env is git-ignored
├─ db/mysql/                     # GENERATED by tools/gen_schema_drawio.py, never hand-edit
│  ├─ 01_core.sql 02_hub_only.sql 03_cloud_only.sql seed.sql
│  ├─ migrations/0001_*.sql      # generated numbered migrations (Phase 0)
│  ├─ create_dev_user.sql local.cnf   # local dev login only
├─ tools/
│  ├─ gen_schema_drawio.py       # schema source of truth
│  ├─ load_db.ps1                # build local pos_hub / pos_cloud
│  ├─ migrate.js                 # applies migrations, records schema_migrations
│  └─ diag/*.sql                 # read-only diagnostic queries (§9)
├─ shared/src/                   # used by hub AND cloud; no business rules
│  ├─ db.js                      # pool, tx(), deadlock retry
│  ├─ errors.js                  # AppError + MySQL error → HTTP status
│  ├─ ids.js money.js time.js    # UUIDv7, integer money, UTC/business-day
│  ├─ idempotency.js             # stored-response replay
│  ├─ outbox.js audit.js oplog.js# same-transaction writers
│  ├─ worker.js                  # single-instance worker loop (GET_LOCK + backoff)
│  └─ contracts/                 # JSON schemas shared by hub, cloud and devices + PROTOCOL_VERSION
├─ hub/
│  ├─ src/server.js app.js config.js
│  ├─ src/modules/<module>/{routes,service,repo,schemas}.js
│  ├─ src/adapters/{fiscal,terminal,printer}/{port.js,fake.js,<vendor>.js}
│  ├─ src/realtime/sse.js        # device push stream
│  ├─ src/workers/*.js           # one file per worker
│  └─ test/<module>.test.js      # integration tests against pos_hub_test
├─ cloud/                        # same shape as hub/
└─ docs/
   ├─ message-flow.md            # every queue: writer, reader, retry, dead-letter (Phase 1 deliverable)
   ├─ runbook.md                 # symptom → first query → module (§9 seed)
   └─ superpowers/{specs,plans}/ # existing design-note convention: keep using it
```

---

## 7. Communication layer

### 7.1 API ↔ database

```js
// shared/src/db.js: one MySQL pool per process plus the transaction helper. Owned by shared.
import mysql from 'mysql2/promise'; // MySQL driver with a promise API

// Create the pool. Every setting here exists to keep money and time exact.
export const pool = mysql.createPool({
  uri: process.env.DATABASE_URL,      // mysql://pos_hub_app:***@localhost:3306/pos_hub
  connectionLimit: Number(process.env.DB_POOL_SIZE ?? 10), // hub: 10 is plenty for one venue
  charset: 'utf8mb4_0900_ai_ci',      // Cyrillic menu names arrive intact
  timezone: 'Z',                      // DATETIME values are read and written as UTC
  supportBigNumbers: true,            // BIGINT money...
  bigNumberStrings: true,             // ...arrives as a string; money.js converts it and checks it is safe
  dateStrings: ['DATE'],              // business dates stay 'YYYY-MM-DD', never shifted by the timezone
  namedPlaceholders: true,            // SQL uses :name, which is readable in logs
});

// Pin every new connection's session to UTC, so NOW() and DATETIME agree with the app.
pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']); // safe to re-run the whole transaction

// Run fn(conn) in one transaction, retrying deadlocks up to 3 times. Everything commits or nothing does.
export async function tx(fn, { attempts = 3 } = {}) {
  for (let i = 1; ; i++) {                       // loop only to retry deadlocks
    const conn = await pool.getConnection();    // borrow a connection
    try {
      await conn.beginTransaction();            // start
      const result = await fn(conn);            // the command's work, all on this conn
      await conn.commit();                      // keep it
      return result;
    } catch (err) {
      await conn.rollback().catch(() => {});    // undo; ignore a dead connection
      if (!RETRYABLE.has(err.code) || i >= attempts) throw err; // not retryable: let the error handler answer
    } finally {
      conn.release();                           // always return the connection to the pool
    }
  }
}
```

```js
// shared/src/errors.js: one error shape for every client, and MySQL refusals mapped to HTTP statuses.

// A domain error that the HTTP layer turns into a clean response (details: e.g. sold-out alternatives).
export class AppError extends Error {
  constructor(status, code, message, details) { super(message); Object.assign(this, { status, code, details }); }
}

// MySQL error code → HTTP status. Anything unlisted is a 500 and is logged with its stack.
export const MYSQL_STATUS = {
  ER_DUP_ENTRY: 409,                 // unique key, e.g. a second open session on the same table
  ER_NO_REFERENCED_ROW_2: 422,       // FK target missing
  ER_ROW_IS_REFERENCED_2: 409,       // delete blocked by children
  ER_CHECK_CONSTRAINT_VIOLATED: 422, // CHECK rule, e.g. change on a card payment
  ER_BAD_NULL_ERROR: 422,            // required value missing
  ER_DATA_TOO_LONG: 422,             // text longer than the column
  ER_LOCK_DEADLOCK: 503,             // still deadlocked after retries: the client may retry with the same key
};
```

**Rules for the data layer**
- **Use parameterised SQL only** (`:name` placeholders). Never build SQL from user text.
- **Concurrency on checks** uses **optimistic locking**: `UPDATE order_check SET version = version + 1 ... WHERE id = :id AND version = :expected`. If 0 rows change, return `409 STALE_VERSION` and the device reloads. For short critical sections (payment start, table lock), use `SELECT ... FOR UPDATE` and keep them short.
- **Lock order is fixed** to avoid deadlocks: `table_session → orders → order_check → order_line → payment → sale`.
- **Never hold a transaction open across a network call** to a device or the cloud. Write the intent, commit, call the device, then write the result in a new transaction.
- **Database users:** `pos_dev` (local, all privileges on the two databases), `pos_hub_app` / `pos_cloud_app` (DML only), `pos_migrate` (DDL, used only by `tools/migrate.js`).

### 7.2 Hub ↔ cloud sync (transactional outbox, both directions)

**Upward (hub → cloud), for sales, payments, events and audit:**
1. A hub service writes the business change **and** a `hub_outbox_event` (event ID, entity, per-entity `seq`, JSON payload) in **one** transaction.
2. **Exactly one** `outbox-sender` worker per hub (guarded by `GET_LOCK`) reads `status = 'pending'` events in `(created_at, seq)` order and POSTs them in batches to `cloud /sync/events`.
3. The cloud applies each event in its own transaction: `INSERT INTO cloud_received_event`. On a duplicate key it skips the event (already applied); otherwise it applies the event and commits. It **stops at the first failure** and returns the last applied `event_id`, so order is preserved.
4. The hub marks events up to that point `delivered`, then backs off (`attempts`, `next_attempt_at`) and retries the rest. After N failures the event becomes `dead`, a `dead_letter` row is written and a manager is notified.

**Downward (cloud → hub), for catalogue, roster and settings:** the cloud writes `cloud_outbox_event` (per-venue `seq`). The hub's `inbox-puller` asks for events after `sync_cursor.last_seq`, applies each one with a `hub_inbox_event` row in the same transaction (duplicates skipped), then moves the cursor. A new hub, or one that is too far behind, gets a full snapshot first.

**The contract:** request and response shapes live in `shared/contracts/sync.schema.json`, and both sides validate against them. Every request carries `X-Protocol-Version`. The cloud accepts versions `[current-2, current]` plus a server-set minimum. On a mismatch, sync pauses and alerts support, and nothing is dropped.

```js
// shared/src/outbox.js: write an outbox event inside the caller's transaction. Owned by shared.
import { uuidv7 } from './ids.js';

// Append the next event for one entity. Must be called with the same conn as the business change.
export async function enqueue(conn, { entityType, entityId, payload }) {
  // Next per-entity sequence number; FOR UPDATE serialises writers for this entity only.
  const [[{ next }]] = await conn.query(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM hub_outbox_event WHERE entity_type = :entityType AND entity_id = :entityId FOR UPDATE',
    { entityType, entityId });
  // Insert the event; it becomes visible to the sender only when the caller commits.
  await conn.query(
    `INSERT INTO hub_outbox_event (event_id, entity_type, entity_id, seq, payload, status, attempts, next_attempt_at, created_at)
     VALUES (:id, :entityType, :entityId, :seq, :payload, 'pending', 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
    { id: uuidv7(), entityType, entityId, seq: Number(next), payload: JSON.stringify(payload) });
}
```

### 7.3 Hub ↔ devices and hardware

**Staff devices** (waiter app, cashier, KDS, bar):
- **Commands** use HTTPS REST over the LAN with **mutual TLS**. Every request carries an `Idempotency-Key`, the device's `X-Protocol-Version` and a session token (PIN login).
- The hub matches the client certificate's SHA-256 fingerprint to `device.enrolment_cert_fingerprint` and refuses revoked or unknown devices.
- **Push** uses Server-Sent Events (`GET /stream`, no extra dependency). Two kinds of message (decision D1, `docs/superpowers/specs/2026-12-05-backend-design.md` §4):
  - **Must-deliver** (kitchen tickets, approval requests, guest requests): recorded in `hub_device_delivery`, acked by the device, retried, and replayed after `Last-Event-ID` on reconnect.
  - **State hints** (table status, menu/86, check changed): carry an `id` and the new version, with no row and no ack. On reconnect the device reloads what it shows.
  `// shortcut: SSE is one-way, switch to WebSocket only if devices need sub-100 ms two-way traffic.`
- **Every response the UI renders carries `sync: { online, queued, oldestQueuedAt }`** (reference §7).

**Hardware** sits behind a **port** (an interface) with one real adapter per vendor and one **fake**:

```js
// hub/src/adapters/terminal/port.js: the card-terminal contract every vendor adapter implements.
/**
 * @typedef {object} TerminalPort
 * @property {(req:{paymentId:string, amountMinor:number}) => Promise<{status:'approved'|'declined', providerReference?:string}>} sale
 * @property {(paymentId:string) => Promise<{status:'approved'|'declined'|'not_found'|'unreachable', providerReference?:string}>} status
 * @property {(req:{paymentId:string, amountMinor:number}) => Promise<{status:'approved'|'declined'}>} refund
 */

// Pick the adapter from config. Tests and local dev always get the fake.
export async function loadTerminal(kind = process.env.TERMINAL_ADAPTER ?? 'fake') {
  return (await import(`./${kind}.js`)).default; // e.g. fake.js, halkbank.js (one file per bank ECR driver)
}
```

```js
// shared/src/oplog.js: wrap every outside call so it is timed, logged and bounded.
import { uuidv7 } from './ids.js'; // row IDs follow the UUIDv7 rule

// Run fn with a timeout and write one operation_log row per attempt, whatever the outcome.
export async function withOplog(pool, { venueId, kind, refType, refId, attemptNo, timeoutMs = 30_000 }, fn) {
  const started = Date.now();                                       // for duration_ms
  let outcome = 'success', error;                                   // default: it worked
  try {
    return await Promise.race([fn(), timeout(timeoutMs)]);          // never wait forever on hardware
  } catch (err) {
    outcome = err.code === 'ETIMEOUT' ? 'timeout' : 'fail';         // timeout = state unknown, ask the device later
    error = err; throw err;
  } finally {
    // Logged outside the business transaction, so a rollback can't erase the trace.
    await pool.query(
      `INSERT INTO operation_log (id, venue_id, kind, ref_type, ref_id, attempt_no, outcome, error_code, error_message, duration_ms, created_at)
       VALUES (:id, :venueId, :kind, :refType, :refId, :attemptNo, :outcome, :code, :msg, :ms, UTC_TIMESTAMP(6))`,
      { id: uuidv7(), venueId, kind, refType, refId, attemptNo, outcome, code: error?.code ?? null, msg: error?.message ?? null, ms: Date.now() - started });
  }
}

// Reject after ms milliseconds with a recognisable code.
const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('device timeout'), { code: 'ETIMEOUT' })), ms));
```

- **Fakes support fault injection** for drills and tests: `POS_FAKE_FAULT=terminal:timeout|declined|unreachable`, `fiscal:paper_out|timeout`, `printer:offline`. Every scenario ID in the reference (`PAY-N-*`, `FIS-N-*`, `KDS-N-*`) must be reproducible with a fake.
- **Card payment sequence (no double charge):** create a `payment` (pending) and a `hub_terminal_request`, then **commit** → call `sale()` through `withOplog` → on success, record the outcome in a new transaction. On timeout, the `terminal-recovery` worker calls `status(paymentId)` **before** any new attempt. `not_found` → failed, and the next attempt gets a new payment ID. `unreachable` → `unknown`, which blocks new card attempts on that terminal until a manager checks.
- **Fiscal sequence (never two receipts):** `sale` in `fiscal_pending`, plus `hub_fiscal_queue` with an idempotency key → the `fiscal` worker prints → it stores the fiscal number. On error, `lastReceipt()` decides between "already printed" and "print again". On hub restart, pending fiscal sales are finished first (FIS-N-02).

### 7.4 Idempotency (every mutating endpoint)

**Exempt, on purpose:** routes whose answer is a secret (`POST /auth/pin-login`, `/auth/approve`, `/devices/enrolment-codes`: a token must never sit in `idempotency_record`, and a retry just issues a fresh one) and routes that are idempotent by nature (`/devices/enrol`: a retry by the same certificate returns the same device; `/devices/heartbeat` only overwrites "last seen"). Every other mutating route takes the key.

```js
// shared/src/idempotency.js: run a command once per key and replay the stored response on retries.
import { AppError } from './errors.js'; // clean 422 for a reused key

// Wrap a service command. The work and the stored response commit together.
export async function once(tx, { key, endpoint }, work) {
  return tx(async (conn) => {
    // Seen before? Return the original answer (a different endpoint with the same key is a client bug).
    const [[prev]] = await conn.query('SELECT endpoint, response FROM idempotency_record WHERE `key` = :key FOR UPDATE', { key });
    if (prev) { if (prev.endpoint !== endpoint) throw new AppError(422, 'KEY_REUSED', 'idempotency key used for another request'); return prev.response; }
    const response = await work(conn);  // first time: do the work on this transaction
    // Store the answer. A concurrent duplicate blocks here and then fails with ER_DUP_ENTRY, and the client retries.
    await conn.query('INSERT INTO idempotency_record (`key`, endpoint, response, created_at) VALUES (:key, :endpoint, :response, UTC_TIMESTAMP(6))',
      { key, endpoint, response: JSON.stringify(response) });
    return response;
  });
}
```

---

## 8. Workers

```js
// shared/src/worker.js: run one named worker loop, at most one copy per database, with backoff.

// Loop forever: take the lock, process one batch, sleep longer when idle or failing.
export async function runWorker(pool, name, processBatch, { idleMs = 1000, maxBackoffMs = 60_000 } = {}) {
  const conn = await pool.getConnection();                                   // the lock lives on this session
  const [[{ got }]] = await conn.query('SELECT GET_LOCK(:name, 0) AS got', { name: `pos_worker_${name}` });
  if (!got) throw new Error(`worker ${name} is already running`);           // a second copy would break ordering
  let wait = idleMs;                                                         // current sleep
  for (;;) {
    try {
      const handled = await processBatch();                                  // returns the number of items done
      wait = handled ? 0 : idleMs;                                           // busy: go again now; idle: poll later
    } catch (err) {
      console.error(JSON.stringify({ worker: name, err: err.message }));     // structured line, easy to grep
      wait = Math.min(Math.max(wait * 2, idleMs), maxBackoffMs);             // back off exponentially on errors
    }
    await new Promise((r) => setTimeout(r, wait));
  }
}
```

| Worker | Reads | Writes | Gives up after N tries → |
|---|---|---|---|
| `outbox-sender` | hub_outbox_event | status, attempts, next_attempt_at, last_error | dead_letter + manager notification |
| `inbox-puller` | cloud API | hub_inbox_event, sync_cursor, catalogue tables | sync paused + support alert |
| `print` | hub_print_job | status, attempts, acked_at | backup printer, then floor alert |
| `fiscal` | hub_fiscal_queue, sale | fiscal_number, fiscal_state | sales blocked on that device + manager alert |
| `terminal-recovery` | hub_terminal_request | payment.status | `unknown` + manager check |
| `cleanup` | idempotency_record, delivered outbox, old operation_log | deletes | **never deletes financial or fiscal rows** |

`docs/message-flow.md` must list every queue in this table form (the Phase 1 deliverable).

---

## 9. Debugging and validating a fault fast

**Every request and job has a correlation ID.** Fastify's `request.id` (a UUID) goes into every log line, `operation_log`, `audit_event.details` and the outbox payload. Use it to follow one action from tablet → hub → device → cloud.

**Logs:** Fastify's built-in pino JSON logs on stdout, at `info` in production and `debug` locally. Never log PINs, tokens, card data or full payloads with personal data.

**Health endpoints (hub):**
- `GET /health/live`: the process is up.
- `GET /health/ready`: the DB answers `SELECT 1` and the migrations are current.
- `GET /health/queues`: counts and the oldest item for every queue, the last cloud contact, and device and printer status.

**Runbook seed** (move it to `docs/runbook.md` and grow it):

| Symptom | First check | Then look in |
|---|---|---|
| Ticket didn't reach the kitchen | `SELECT status, attempts, last_error FROM hub_print_job WHERE kitchen_ticket_id = ?` | `kitchen` module, `print` worker, printer adapter |
| Cloud totals ≠ hub totals | `SELECT COUNT(*), MIN(created_at) FROM hub_outbox_event WHERE status = 'pending'` + `dead_letter` | `sync` module, `outbox-sender` |
| Card payment stuck "processing" | `SELECT * FROM hub_terminal_request WHERE payment_id = ?` + `operation_log` for that ref | `payments`, `terminal-recovery` |
| Day won't close | `SELECT id, fiscal_state FROM sale WHERE fiscal_state <> 'completed'` | `fiscal` worker, `fiscal_device` status |
| 409 errors on a busy table | `check_event` seq for the check, `order_check.version` | `orders` service: is the client reloading after STALE_VERSION? |
| Price wrong on a bill | the `order_line` snapshot vs `item_price` | `catalogue` sync time vs line `created_at` |

**Isolation tricks:**
- Run **one worker in the foreground** (`npm run worker -w hub -- fiscal`) with the others stopped.
- Set `*_ADAPTER=fake` plus `POS_FAKE_FAULT=...` to reproduce a hardware fault on a laptop.
- `tools/diag/*.sql` are **read-only** queries, safe to run on a live hub.

---

## 10. Testing

- **Runner:** `node:test` (built into Node, no extra dependency).
- **Integration tests use a real MySQL database**, never mocks of SQL. They run against `pos_hub_test` / `pos_cloud_test` (settings in `.env.test`), built by `load_db.ps1 -Suffix _test`.
- Tests use fresh UUIDs per test instead of cleaning tables, so test files run in parallel.
- **Each module has `test/<module>.test.js`.** It runs in isolation and seeds its own rows with fixed UUIDs (`00000000-0000-7000-8000-0000000000NN`, the seed convention).
- **Always tested (ponytail agrees, these are never "trivial"):** money arithmetic and tax totals, idempotent replay, optimistic-lock conflicts, outbox ordering and duplicate delivery, the card-timeout recovery paths, the never-two-fiscal-receipts paths, permission checks, business-day cut-off at 00:00–04:00.
- **Scenario IDs from the reference are test names:** `test('PAY-N-01 timeout then approved → recorded once', ...)`. Each phase's "Done when" checks from `PHASES.md` become tests or scripted drills.
- **A bug fix starts with a failing test**, then a search for every caller of the broken code (ponytail rule: fix the root cause once).

---

## 11. Configuration (`.env.example`, every key documented)

| Key | Process | Meaning |
|---|---|---|
| `DATABASE_URL` | hub, cloud | `mysql://<app user>:***@localhost:3306/pos_hub` |
| `DB_POOL_SIZE` | hub, cloud | pool size (hub 10, cloud by load) |
| `MIGRATE_DATABASE_URL`, `MIGRATE_TARGET` | tools/migrate.js | DDL login (`pos_migrate` in production) and `hub` or `cloud` |
| `TABLE_LOCK_TIMEOUT_S`, `SESSION_TTL_H`, `APPROVAL_TTL_S`, `PIN_MAX_ATTEMPTS`, `PIN_LOCKOUT_MIN` | hub | decision D4 defaults: 120 s, 12 h, 60 s, 5 tries, 5 min |
| `POS_SECRET` | hub | signs staff session tokens (≥ 32 random bytes) |
| `VENUE_ID` | hub | the venue this hub serves |
| `CLOUD_URL`, `HUB_CLIENT_CERT`, `HUB_CLIENT_KEY` | hub | upward sync endpoint and the hub's identity |
| `TLS_CERT`, `TLS_KEY` | hub | the hub's TLS identity; devices are pinned by certificate fingerprint, so no CA |
| `TERMINAL_ADAPTER`, `FISCAL_ADAPTER`, `PRINTER_ADAPTER` | hub | `fake` or a vendor file name |
| `HUB_PORT` | hub | HTTPS port for devices (default 8443) |
| `PROTOCOL_MIN` | hub | emergency floor: refuse device protocol versions below it (default 1) |
| `POS_FAKE_FAULT` | hub (dev/test only) | fault injection for the fakes |
| `LOG_LEVEL` | all | `debug` locally, `info` in production |

The app **fails at startup** with a clear message if a required key is missing. Secrets never go in the repository or in logs.

**Dependencies:** `fastify` (HTTP, validation, logging), `mysql2` (MySQL). Add new ones here with a reason.

---

## 12. Scalability (build for one venue, don't block many)

- **Hub:** one per venue, scaled vertically. One API process plus one process per worker. MySQL on the same wired, UPS-backed box, with a warm-standby hub (reference §2).
- **Cloud:** the API is **stateless**, so N instances can run behind a load balancer. Workers are singletons via `GET_LOCK`, or sharded by `venue_id` when one instance can't keep up.
- **Every cloud query is scoped by `venue_id`** (and organization). Indexes start with `venue_id`. Reporting moves to a read replica when it slows the write path.
- **Queues** are read by `(status, next_attempt_at)` indexes (Phase 1). Batches are capped (e.g. 100), and no worker loads an unbounded result.
- **Retention jobs** keep the operational tables small. Financial and fiscal data is kept for **5 years** (reference §4).

---

## 13. How to work on a task

1. Read the relevant phase in `PHASES.md` and the reference sections it touches. Find the scenario IDs.
2. **Schema first:** if a table or column is missing, change the generator → regenerate → `load_db.ps1 -Recreate` (locally) → add a migration.
3. Write the tests from the scenario IDs and the "Done when" checks. They should fail.
4. Build in the module's layers: repo → service → routes. Use the ladder in §2 at every step.
5. Run the module's tests, then `npm test`. For hardware paths, run the fake-fault drills too.
6. Update §1 (state), the runbook and `docs/message-flow.md` if a queue changed.
7. Report what changed, which tests prove it, and any `shortcut:` you added.

**Ask before:** adding a dependency, changing a table another module owns, touching fiscal, payment or sync code paths without a test, or anything in the reference's open questions (§8 there). Never hard-code those values.
