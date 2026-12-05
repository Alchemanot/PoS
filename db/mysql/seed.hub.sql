-- Hub-only dev seed, loaded after seed.sql by tools/load_db.ps1 into pos_hub*. Never load outside local dev.
-- The PIN roster the hub logs staff in against; in service the cloud → hub sync fills it (Phase 3).
SET NAMES utf8mb4;

INSERT INTO hub_cached_roster (employee_id, pin_hash, role_ids, failed_pin_count, locked_until, synced_at)
SELECT e.id, e.pin_hash, JSON_ARRAYAGG(er.role_id), 0, NULL, UTC_TIMESTAMP(6)
FROM employee e JOIN employee_role er ON er.employee_id = e.id WHERE e.active GROUP BY e.id, e.pin_hash;
