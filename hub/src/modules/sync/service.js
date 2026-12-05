// hub/src/modules/sync/service.js: the sync state every rendered response carries (CLAUDE.md §7.3, reference §7). Owned by sync.
import { pool } from 'shared/db';

/**
 * What the offline banner shows: cloud link, queued upward events, age of the oldest.
 * shortcut: online is false until the outbox-sender records cloud contact (Phase 8), so the banner shows offline until then.
 * @returns {Promise<{online: boolean, queued: number, oldestQueuedAt: Date | null}>}
 */
export async function syncState() {
  // Pending upward events, read by the (status, created_at) index.
  const [[row]] = await pool.query("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM hub_outbox_event WHERE status = 'pending'");
  return { online: false, queued: Number(row.n), oldestQueuedAt: row.oldest };
}
