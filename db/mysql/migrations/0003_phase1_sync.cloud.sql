-- 0003: Phase 1 schema in the CLOUD only (tables in 03_cloud_only.sql). Hand-written to mirror tools/gen_schema_drawio.py.

-- Allowed values for every status / kind column that had none.
ALTER TABLE `cloud_b2b_invoice` ADD CHECK (`status` IN ('queued','submitted','accepted','rejected','failed'));
ALTER TABLE `cloud_integration` ADD CHECK (`kind` IN ('efaktura','accounting','delivery','import')),
                                ADD CHECK (`status` IN ('active','paused','error'));
ALTER TABLE `cloud_support_incident` ADD CHECK (`severity` IN ('info','warning','critical')),
                                     ADD CHECK (`status` IN ('open','in_progress','resolved'));

-- Downward sync: changes waiting for one venue's hub, gapless seq per venue.
CREATE TABLE `cloud_outbox_event` (
  `event_id` CHAR(36) NOT NULL,
  `venue_id` CHAR(36) NOT NULL,
  `entity_type` VARCHAR(255) NOT NULL,
  `entity_id` CHAR(36) NOT NULL,
  `seq` BIGINT NOT NULL,
  `payload` JSON NOT NULL,
  `created_at` DATETIME(6) NOT NULL,
  UNIQUE KEY `uq_cloud_outbox_seq` (`venue_id`, `seq`),
  PRIMARY KEY (`event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Foreign key of the new table.
ALTER TABLE `cloud_outbox_event` ADD CONSTRAINT `fk_cloud_outbox_event_venue_id` FOREIGN KEY (`venue_id`) REFERENCES `venue` (`id`);
