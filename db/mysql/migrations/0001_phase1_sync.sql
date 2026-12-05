-- 0001: Phase 1 schema on BOTH hub and cloud (tables in 01_core.sql). Hand-written to mirror tools/gen_schema_drawio.py;
-- a Phase 0 database migrated with 0001-0003 was compared column by column with a fresh build before commit.

-- G1, G2: one open session per table, and a lock time so a crashed tablet's lock can expire.
ALTER TABLE `table_session`
  ADD COLUMN `locked_at` DATETIME(6) AFTER `locked_by_device_id`,
  ADD COLUMN `open_table_id` CHAR(36) AS (IF(`closed_at` IS NULL, `dining_table_id`, NULL)) STORED,
  ADD UNIQUE KEY `uq_one_open_session_per_table` (`open_table_id`);

-- G4: request fingerprint, so a reused key with another body is refused. Old rows get '' and simply never match.
ALTER TABLE `idempotency_record` ADD COLUMN `request_hash` VARCHAR(255) NOT NULL AFTER `endpoint`;

-- Allowed values for every status / kind column that had none.
ALTER TABLE `device` ADD CHECK (`kind` IN ('cashier','waiter','kds','bar','printer','terminal')),
                     ADD CHECK (`status` IN ('pending','active','revoked'));
ALTER TABLE `prep_station` ADD CHECK (`kind` IN ('kitchen','bar','packer'));
ALTER TABLE `discount` ADD CHECK (`kind` IN ('percent','amount'));
ALTER TABLE `reason_code` ADD CHECK (`kind` IN ('void','discount','refund','comp','no_sale','cash','waste'));
ALTER TABLE `orders` ADD CHECK (`status` IN ('open','closed','cancelled'));
ALTER TABLE `order_check` ADD CHECK (`status` IN ('open','paid','voided'));
ALTER TABLE `kitchen_ticket` ADD CHECK (`status` IN ('held','fired','preparing','ready','bumped','cancelled'));
ALTER TABLE `refund` ADD CHECK (`status` IN ('pending','approved','declined','unknown','failed'));
ALTER TABLE `cash_movement` ADD CHECK (`kind` IN ('pay_in','pay_out','drop','no_sale'));
ALTER TABLE `fiscal_device` ADD CHECK (`status` IN ('ok','paper_out','error','offline','unknown'));
ALTER TABLE `stock_movement` ADD CHECK (`kind` IN ('sale','refund','purchase','waste','count','adjustment'));
ALTER TABLE `stock_count` ADD CHECK (`status` IN ('open','completed','cancelled'));
ALTER TABLE `reconciliation_item`
  ADD CHECK (`kind` IN ('payment_declined','payment_unknown','settlement_mismatch','fiscal_mismatch','totals_mismatch')),
  ADD CHECK (`status` IN ('open','resolved'));
ALTER TABLE `operation_log` ADD CHECK (REGEXP_LIKE(`kind`, '^(terminal|fiscal|printer|cloud|efaktura)[.][a-z_]+$', 'c'));
ALTER TABLE `notification`
  ADD CHECK (`kind` IN ('order_ready','device_failure','setup','approval','service_request','manager_alert'));

-- Where each side resumes after being offline.
CREATE TABLE `sync_cursor` (
  `id` CHAR(36) NOT NULL,
  `peer_type` VARCHAR(255) NOT NULL,
  `peer_id` CHAR(36) NOT NULL,
  `direction` VARCHAR(255) NOT NULL,
  `last_seq` BIGINT NOT NULL,
  `updated_at` DATETIME(6) NOT NULL,
  UNIQUE KEY `uq_sync_cursor` (`peer_type`, `peer_id`, `direction`),
  CHECK (`peer_type` IN ('cloud','hub','device')),
  CHECK (`direction` IN ('up','down')),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Messages that kept failing, shown to a manager instead of retrying forever.
CREATE TABLE `dead_letter` (
  `id` CHAR(36) NOT NULL,
  `source_table` VARCHAR(255) NOT NULL,
  `ref_id` CHAR(36) NOT NULL,
  `payload` JSON NOT NULL,
  `error` TEXT NOT NULL,
  `failed_at` DATETIME(6) NOT NULL,
  `resolved_by` CHAR(36),
  `resolved_at` DATETIME(6),
  KEY `ix_dead_letter_open` (`resolved_at`, `failed_at`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A guest calling the waiter or asking for the bill from the QR menu.
CREATE TABLE `service_request` (
  `id` CHAR(36) NOT NULL,
  `table_session_id` CHAR(36) NOT NULL,
  `kind` VARCHAR(255) NOT NULL,
  `status` VARCHAR(255) NOT NULL,
  `created_at` DATETIME(6) NOT NULL,
  `handled_by` CHAR(36),
  `handled_at` DATETIME(6),
  KEY `ix_service_request_open` (`status`, `created_at`),
  CHECK (`kind` IN ('call_waiter','bill')),
  CHECK (`status` IN ('open','handled','cancelled')),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Foreign keys of the new tables.
ALTER TABLE `dead_letter` ADD CONSTRAINT `fk_dead_letter_resolved_by` FOREIGN KEY (`resolved_by`) REFERENCES `employee` (`id`);
ALTER TABLE `service_request` ADD CONSTRAINT `fk_service_request_table_session_id` FOREIGN KEY (`table_session_id`) REFERENCES `table_session` (`id`);
ALTER TABLE `service_request` ADD CONSTRAINT `fk_service_request_handled_by` FOREIGN KEY (`handled_by`) REFERENCES `employee` (`id`);
