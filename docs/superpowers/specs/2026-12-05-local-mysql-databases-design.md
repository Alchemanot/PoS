# Local MySQL databases for the POS — design

**Date:** 2026-12-05 · **Size:** small change

## Intent
The schema exists only as generated `.sql` files and has never been loaded. Stand it up in the MySQL 8.4 server already running on this PC (`MySQL84` service, port 3306) so it can be inspected, tested and built against.

## Goals
- Two databases, matching the hub/cloud architecture in `reference/CLAUDE.md`:
  - `pos_hub` = `01_core.sql` + `02_hub_only.sql`
  - `pos_cloud` = `01_core.sql` + `03_cloud_only.sql`
- Demo data in both, so screens and queries have something to show.
- One command to (re)build both from the files.

## Non-goals
- Docker, CI, a migration runner (Phase 0 of `PHASES.md`; later).
- Phase 1 schema additions (sync tables). This loads the schema as it is today.
- An app database user. The loader runs as the user who types the password.

## Anti-goals
- Hand-editing `db/mysql/*.sql`. Every fix goes in `tools/gen_schema_drawio.py`, then regenerate.
- Silently dropping a database that holds data.
- Claude typing the MySQL root password.

## Approaches
1. **Two databases, hub + cloud** — matches the real deployment and keeps hub-only/cloud-only tables apart, so sync can be tested later. **Picked.**
2. One combined `pos` database — simpler to browse, but mixes tables that never coexist in production and would hide sync bugs. Rejected.

## Design
- **`tools/load_db.ps1`** — calls `C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe`. Logs in with a MySQL login path (`pos_local`) that the user stores once with `mysql_config_editor`, where MySQL's own prompt asks for the password, so the script holds no password and can be rerun without retyping it. Creates both databases with `utf8mb4` / `utf8mb4_0900_ai_ci`, session `time_zone='+00:00'`, loads the files in the order above, then the seed. Stops on the first SQL error. If a database already exists it refuses, unless run with `-Recreate` (drops and rebuilds both).
- **`db/mysql/seed.sql`** — the Phase 0 seed from `PHASES.md`: one organization, one venue ("Бистро Демо"), 2 dining areas, 10 tables, roles (owner, manager, waiter, bartender, cook), 5 employees, a small menu covering the 10% and 18% tax groups. Fixed UUIDs so it can be referenced. Loaded into both databases.
- **Check** — after loading, the script compares the table count in `information_schema` for each database with the number of tables in its files, and prints both.
- **Fixing load errors** — expected on first run. Fix in the generator, regenerate, rerun with `-Recreate`.

## Left to the builder
Exact seed rows (prices, names, PIN hashes as placeholders), script output format.
