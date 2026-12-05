# Local MySQL Databases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load the generated POS schema into two databases, `pos_hub` and `pos_cloud`, on the local MySQL 8.4 server, with demo data, rebuildable by one command.

**Architecture:** A PowerShell loader drives `mysql.exe` with a stored login path (so no password is in the script or typed by Claude). It creates each database, `source`s the generated files in order, then the seed, and checks the table counts. Schema errors are fixed in the generator, never in the `.sql` files.

**Tech Stack:** Windows PowerShell 5.1, MySQL 8.4 client (`C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe`, `mysql_config_editor.exe`), Python 3.12 (generator).

**Spec:** `docs/superpowers/specs/2026-12-05-local-mysql-databases-design.md`

## Global Constraints

- Server: local `MySQL84` service, `localhost:3306`.
- `pos_hub` = `01_core.sql` + `02_hub_only.sql` + `seed.sql`; `pos_cloud` = `01_core.sql` + `03_cloud_only.sql` + `seed.sql`.
- Databases: `CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`; session `time_zone='+00:00'`; client `--default-character-set=utf8mb4`.
- Never hand-edit `db/mysql/0*.sql` or `pos_schema.drawio`; fix `tools/gen_schema_drawio.py` and run `python tools/gen_schema_drawio.py`.
- Never drop an existing database unless `-Recreate` is passed.
- Claude never types the MySQL password; the user stores it once with `mysql_config_editor`.
- `pos/` is not a git repo: there are no commit steps.

## Review Focus

1. **Cyrillic seed text** ("Бистро Демо", menu names) must arrive intact, not as `?` or mojibake. Task 2 Step 4 checks it.
2. **A SQL error halfway through** must stop the load and exit non-zero, not leave a half-built database reported as success. Task 1 Step 4 checks it.
3. **Existing databases without `-Recreate`** must be left untouched, with a message saying how to rebuild. Task 1 Step 3 checks it.
4. **Missing login path** (setup step skipped) must fail with a message naming the setup command, not hang on a password prompt. Task 1 Step 5 checks it.
5. **Circular FKs** (`modifier_group` ↔ `modifier_option`) must load. They do, because the generator emits FKs as `ALTER TABLE` after all `CREATE TABLE`s; Task 1 Step 2 proves it.

---

### Task 1: Loader script

**Files:**
- Create: `tools/load_db.ps1`
- Modify (only if the load fails): `tools/gen_schema_drawio.py`, then regenerate

**Interfaces:**
- Produces: `powershell -ExecutionPolicy Bypass -File tools/load_db.ps1 [-Recreate]`. Exit 0 on success, 1 on any failure. Uses login path `pos_local`. Loads `db/mysql/seed.sql` after the schema **if the file exists** (Task 2 creates it).

- [ ] **Step 1 (user, once): store the MySQL login**

The user runs this in their own terminal and types the root password at MySQL's prompt:

```powershell
& 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql_config_editor.exe' set --login-path=pos_local --host=localhost --port=3306 --user=Sandar --password
```

Check: `& '...\mysql.exe' --login-path=pos_local -N -e "SELECT VERSION()"` prints `8.4.x`.

- [ ] **Step 2: Write `tools/load_db.ps1` and run it on an empty server**

Behaviour:
- `param([switch]$Recreate)`; `$ErrorActionPreference='Stop'`; paths resolved from `$PSScriptRoot`, passed to MySQL with forward slashes.
- Helper `Invoke-Sql([string]$Sql, [string]$Db)` runs `mysql.exe --login-path=pos_local --default-character-set=utf8mb4 -N -B [-D $Db] -e $Sql` and throws if `$LASTEXITCODE -ne 0`. Without `--force`, MySQL aborts on the first error.
- Before anything, `Invoke-Sql "SELECT 1"`; on failure print the Step 1 command and exit 1.
- For each of `pos_hub` and `pos_cloud`, check `information_schema.SCHEMATA`. If it exists and there's no `-Recreate`, print `pos_hub already exists; rerun with -Recreate to drop and rebuild` and exit 1 **before touching either database**. If `-Recreate` is passed, `DROP DATABASE`.
- `CREATE DATABASE <db> CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`, then one call: `SET time_zone='+00:00'; source <01_core>; source <0x_only>; [source <seed.sql>]`.
- Expected table count = the number of `^CREATE TABLE` lines in that database's schema files. Actual = `SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='<db>'`. Print `pos_hub: 71/71 tables`. Exit 1 on a mismatch.

Run: `powershell -ExecutionPolicy Bypass -File tools/load_db.ps1`
Expected: `pos_hub: 71/71 tables`, `pos_cloud: 72/72 tables`, exit 0. On a SQL error, fix the generator, run `python tools/gen_schema_drawio.py`, and rerun with `-Recreate` until it passes.

- [ ] **Step 3: Refuses to overwrite**

Run the script again without `-Recreate`.
Expected: the "already exists" message, exit 1, and the table counts unchanged.

- [ ] **Step 4: Stops on a SQL error**

Temporarily copy `db/mysql/02_hub_only.sql` to the scratchpad, append `SELECT * FROM no_such_table;` to the real file, and run with `-Recreate`.
Expected: a MySQL error, exit 1, and no `71/71` line for `pos_hub`. Restore the file by running `python tools/gen_schema_drawio.py`, then rerun with `-Recreate` → exit 0.

- [ ] **Step 5: Missing login path**

Run with `$env:MYSQL_TEST_LOGIN_FILE` pointed at a non-existent file.
Expected: the setup hint, exit 1, no prompt.

### Task 2: Demo seed

**Files:**
- Create: `db/mysql/seed.sql`

**Interfaces:**
- Consumes: `tools/load_db.ps1` (it sources `seed.sql` automatically).
- Produces: fixed UUIDs for later tests, in the form `00000000-0000-7000-8000-0000000000NN`, unique across the file.

- [ ] **Step 1: Write the seed check (expected to fail)**

The verification query, run against each database:

```sql
SELECT (SELECT COUNT(*) FROM organization)=1 AND (SELECT COUNT(*) FROM venue WHERE name='Бистро Демо')=1
   AND (SELECT COUNT(*) FROM dining_area)=2 AND (SELECT COUNT(*) FROM dining_table)=10
   AND (SELECT COUNT(*) FROM role)=5 AND (SELECT COUNT(*) FROM employee)=5
   AND (SELECT COUNT(*) FROM employee_role)=5 AND (SELECT COUNT(*) FROM employee_venue)=5
   AND (SELECT GROUP_CONCAT(rate_bp ORDER BY rate_bp) FROM tax_group)='1000,1800'
   AND (SELECT COUNT(DISTINCT tax_group_id) FROM item)=2 AS seed_ok;
```

Run: `mysql.exe --login-path=pos_local --default-character-set=utf8mb4 -N -D pos_hub -e "<query>"`
Expected now: `0`.

- [ ] **Step 2: Write `db/mysql/seed.sql`**

Starts with `SET NAMES utf8mb4;` and uses one plain `INSERT` per table, in FK order. It contains:
- 1 `organization`; 1 `venue` "Бистро Демо" (`business_day_cutoff` `'05:00:00'`, `offline_card_policy` `'cash_only'`, `qr_ordering_enabled` 1, `qr_waiter_confirm` 1, `qr_hold_over_items` 20, `default_language` `'mk'`).
- 1 `revenue_center`; 2 `dining_area`s ("Главна сала", "Зимска башта"); 10 `dining_table`s (6 and 4, labels 1–10, `active` 1).
- `role`s Owner, Manager, Waiter, Bartender, Cook; 5 `employee`s, one per role, each in `employee_role` and `employee_venue`. `pin_hash` is `'seed-placeholder'`.
- `tax_group`s "ДДВ 10%" (`rate_bp` 1000) and "ДДВ 18%" (`rate_bp` 1800), both `locked` 1 with `printer_letter` NULL, because the letters are unconfirmed (CLAUDE.md §8).
- 1 `menu`; `menu_group`s "Храна" and "Пијалоци"; 4 `item`s, each with one `item_variation` with `price_minor` in denars:
  - Пица Маргарита, 10%
  - Шопска салата, 10%
  - Скопско пиво 0.5, 18%
  - Ракија, 18%

  Give at least one item `allergens` such as `'["gluten","milk"]'`, and set `is_86` 0 and `active` 1 on every item.
- Every `created_at` is `UTC_TIMESTAMP(6)`.

- [ ] **Step 3: Rebuild and run the check**

Run: `powershell -ExecutionPolicy Bypass -File tools/load_db.ps1 -Recreate`, then the Step 1 query on `pos_hub` and on `pos_cloud`.
Expected: exit 0 and `1` for both.

- [ ] **Step 4: Cyrillic is intact**

Run: `mysql.exe --login-path=pos_local --default-character-set=utf8mb4 -N -D pos_hub -e "SELECT HEX(name) FROM venue"`
Expected: begins `D091D0B8` (UTF-8 for "Би"), not `3F3F` (`??`).
