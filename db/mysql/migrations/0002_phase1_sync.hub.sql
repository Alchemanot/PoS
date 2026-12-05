-- 0002: Phase 1 schema on the venue HUB only (tables in 02_hub_only.sql). Hand-written to mirror tools/gen_schema_drawio.py.

-- Outbox: a status (pending / delivered / dead) and a backoff time replace the delivered flag.
-- Columns are added nullable, filled from the old data, then made NOT NULL, so existing rows survive.
ALTER TABLE `hub_outbox_event`
  ADD COLUMN `status` VARCHAR(255) AFTER `payload`,
  ADD COLUMN `next_attempt_at` DATETIME(6) AFTER `attempts`;
UPDATE `hub_outbox_event` SET `status` = IF(`delivered`, 'delivered', 'pending'), `next_attempt_at` = `created_at`;
ALTER TABLE `hub_outbox_event`
  MODIFY `status` VARCHAR(255) NOT NULL,
  MODIFY `next_attempt_at` DATETIME(6) NOT NULL,
  DROP INDEX `ix_outbox_pending`,
  DROP COLUMN `delivered`,
  ADD KEY `ix_outbox_pending` (`status`, `created_at`),
  ADD CHECK (`status` IN ('pending','delivered','dead'));

-- Print and fiscal queues: backoff time, a 'dead' status, and the index the workers read by.
ALTER TABLE `hub_print_job` ADD COLUMN `next_attempt_at` DATETIME(6) AFTER `attempts`;
UPDATE `hub_print_job` SET `next_attempt_at` = UTC_TIMESTAMP(6);
ALTER TABLE `hub_print_job`
  MODIFY `next_attempt_at` DATETIME(6) NOT NULL,
  ADD KEY `ix_print_job_due` (`status`, `next_attempt_at`),
  ADD CHECK (`status` IN ('pending','sent','acked','failed','dead'));

ALTER TABLE `hub_fiscal_queue` ADD COLUMN `next_attempt_at` DATETIME(6) AFTER `attempts`;
UPDATE `hub_fiscal_queue` SET `next_attempt_at` = UTC_TIMESTAMP(6);
ALTER TABLE `hub_fiscal_queue`
  MODIFY `next_attempt_at` DATETIME(6) NOT NULL,
  ADD KEY `ix_fiscal_queue_due` (`status`, `next_attempt_at`),
  ADD CHECK (`status` IN ('pending','printing','done','dead'));

-- G3: PIN lockout survives a restart.
ALTER TABLE `hub_cached_roster`
  ADD COLUMN `failed_pin_count` INT NOT NULL AFTER `role_ids`,
  ADD COLUMN `locked_until` DATETIME(6) AFTER `failed_pin_count`;

-- Each cloud event the hub applied, so a re-pull is skipped.
CREATE TABLE `hub_inbox_event` (
  `event_id` CHAR(36) NOT NULL,
  `seq` BIGINT NOT NULL,
  `outcome` VARCHAR(255) NOT NULL,
  `applied_at` DATETIME(6) NOT NULL,
  CHECK (`outcome` IN ('applied','skipped')),
  PRIMARY KEY (`event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Must-deliver pushes to devices (decision D1), acked and retried.
CREATE TABLE `hub_device_delivery` (
  `id` CHAR(36) NOT NULL,
  `device_id` CHAR(36) NOT NULL,
  `event_type` VARCHAR(255) NOT NULL,
  `ref_id` CHAR(36) NOT NULL,
  `status` VARCHAR(255) NOT NULL,
  `attempts` INT NOT NULL,
  `next_attempt_at` DATETIME(6) NOT NULL,
  `acked_at` DATETIME(6),
  `last_error` TEXT,
  `created_at` DATETIME(6) NOT NULL,
  KEY `ix_delivery_due` (`status`, `next_attempt_at`),
  CHECK (`event_type` IN ('kitchen_ticket','approval_request','service_request')),
  CHECK (`status` IN ('pending','sent','acked','dead')),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Card-terminal requests and answers; G5 allows one in-flight or unknown attempt per terminal.
CREATE TABLE `hub_terminal_request` (
  `id` CHAR(36) NOT NULL,
  `payment_id` CHAR(36) NOT NULL,
  `terminal_device_id` CHAR(36) NOT NULL,
  `request_type` VARCHAR(255) NOT NULL,
  `status` VARCHAR(255) NOT NULL,
  `request_payload` JSON NOT NULL,
  `response_payload` JSON,
  `attempts` INT NOT NULL,
  `last_error` TEXT,
  `created_at` DATETIME(6) NOT NULL,
  `active_terminal_id` CHAR(36) AS (IF(`status` IN ('sent','unknown'), `terminal_device_id`, NULL)) STORED,
  UNIQUE KEY `uq_one_attempt_per_terminal` (`active_terminal_id`),
  KEY `ix_terminal_request_state` (`status`, `created_at`),
  CHECK (`request_type` IN ('sale','refund','void','status')),
  CHECK (`status` IN ('sent','approved','declined','not_found','unknown','failed')),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Foreign keys of the new tables.
ALTER TABLE `hub_device_delivery` ADD CONSTRAINT `fk_hub_device_delivery_device_id` FOREIGN KEY (`device_id`) REFERENCES `device` (`id`);
ALTER TABLE `hub_terminal_request` ADD CONSTRAINT `fk_hub_terminal_request_payment_id` FOREIGN KEY (`payment_id`) REFERENCES `payment` (`id`);
ALTER TABLE `hub_terminal_request` ADD CONSTRAINT `fk_hub_terminal_request_terminal_device_id` FOREIGN KEY (`terminal_device_id`) REFERENCES `device` (`id`);
