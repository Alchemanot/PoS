"""Generate pos_schema.drawio (ER diagram) and the MySQL DDL in db/mysql/ from the table list below.

Column spec: "name type [PK] [UQ] [>table]"; a type ending in "?" is nullable.
">table" is an FK to that table's first PK column. Extra keys/checks/indexes live in EXTRA.
Tables prefixed hub_ / cloud_ exist only on the venue hub / only in the cloud.
Run: python tools/gen_schema_drawio.py
"""
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

# (group title, header colour, [(table, [columns])])
GROUPS = [
    ("Venue layout", "#dae8fc", [
        ("organization", ["id uuid PK", "name text", "tax_number text", "created_at timestamptz"]),
        ("venue", ["id uuid PK", "organization_id uuid >organization", "name text", "tax_number text",
                   "business_day_cutoff time",
                   "offline_card_policy text", "offline_card_limit_minor bigint?",
                   "qr_ordering_enabled boolean", "qr_waiter_confirm boolean",
                   "qr_hold_over_items int", "default_language text", "created_at timestamptz"]),
        ("revenue_center", ["id uuid PK", "venue_id uuid >venue", "name text"]),
        ("dining_area", ["id uuid PK", "revenue_center_id uuid >revenue_center", "name text", "sort_order int"]),
        ("dining_table", ["id uuid PK", "dining_area_id uuid >dining_area", "label text", "seats int",
                          "qr_code_id uuid UQ", "pos_x int", "pos_y int", "active boolean"]),
    ]),
    ("People & devices", "#d5e8d4", [
        ("employee", ["id uuid PK", "organization_id uuid >organization", "full_name text", "pin_hash text",
                      "language text", "active boolean", "created_at timestamptz"]),
        ("employee_venue", ["employee_id uuid PK >employee", "venue_id uuid PK >venue"]),
        ("role", ["id uuid PK", "name text UQ"]),
        ("permission", ["id uuid PK", "code text UQ", "description text"]),
        ("role_permission", ["role_id uuid PK >role", "permission_id uuid PK >permission",
                             "limit_minor bigint?"]),
        ("employee_role", ["employee_id uuid PK >employee", "role_id uuid PK >role"]),
        ("business_day", ["id uuid PK", "venue_id uuid >venue", "business_date date",
                          "status text", "opened_at timestamptz", "closed_at timestamptz?"]),
        ("shift", ["id uuid PK", "employee_id uuid >employee", "business_day_id uuid >business_day",
                   "clock_in timestamptz", "clock_out timestamptz?"]),
        ("device", ["id uuid PK", "venue_id uuid >venue", "kind text", "name text",
                    "enrolment_cert_fingerprint text UQ", "app_version text", "protocol_version int",
                    "status text", "last_seen_at timestamptz?"]),
    ]),
    ("Catalogue (cloud-owned)", "#fff2cc", [
        ("menu", ["id uuid PK", "venue_id uuid >venue", "name text", "active boolean"]),
        ("daypart", ["id uuid PK", "venue_id uuid >venue", "name text", "start_time time", "end_time time"]),
        ("menu_group", ["id uuid PK", "menu_id uuid >menu", "parent_group_id uuid? >menu_group",
                        "name_mk text", "name_sq text?", "name_en text?", "sort_order int"]),
        ("tax_group", ["id uuid PK", "name text", "rate_bp int", "printer_letter text?", "locked boolean"]),
        ("item", ["id uuid PK", "menu_group_id uuid >menu_group", "tax_group_id uuid >tax_group",
                  "name_mk text", "name_sq text?", "name_en text?", "description_mk text?",
                  "description_sq text?", "description_en text?",
                  "allergens text[]?", "is_86 boolean", "active boolean"]),
        ("item_variation", ["id uuid PK", "item_id uuid >item", "name text", "price_minor bigint", "sku text?"]),
        ("price_level", ["id uuid PK", "venue_id uuid >venue", "daypart_id uuid? >daypart", "name text"]),
        ("item_price", ["item_variation_id uuid PK >item_variation", "price_level_id uuid PK >price_level",
                        "price_minor bigint"]),
        ("modifier_group", ["id uuid PK", "name_mk text", "name_sq text?", "name_en text?",
                            "min_select int", "max_select int", "parent_option_id uuid? >modifier_option"]),
        ("modifier_option", ["id uuid PK", "modifier_group_id uuid >modifier_group", "name_mk text",
                             "name_sq text?", "name_en text?",
                             "price_minor bigint", "sort_order int"]),
        ("item_modifier_group", ["item_id uuid PK >item", "modifier_group_id uuid PK >modifier_group",
                                 "sort_order int"]),
        ("prep_station", ["id uuid PK", "venue_id uuid >venue", "name text", "kind text",
                          "is_fallback boolean"]),
        ("station_route", ["id uuid PK", "prep_station_id uuid >prep_station", "target_type text",
                           "target_id uuid", "dining_option text?", "is_override boolean"]),
        ("station_output", ["prep_station_id uuid PK >prep_station", "device_id uuid PK >device",
                            "is_backup boolean"]),
        ("discount", ["id uuid PK", "venue_id uuid >venue", "name text", "kind text", "value int",
                      "requires_approval boolean", "combinable boolean"]),
        ("service_charge", ["id uuid PK", "venue_id uuid >venue", "name text", "rate_bp int?",
                            "amount_minor bigint?"]),
        ("reason_code", ["id uuid PK", "kind text", "code text", "label text"]),
    ]),
    ("Orders (event-sourced)", "#f8cecc", [
        ("orders", ["id uuid PK", "venue_id uuid >venue", "business_day_id uuid >business_day",
                    "dining_table_id uuid? >dining_table", "owner_employee_id uuid >employee",
                    "source text", "dining_option text", "status text", "version int",
                    "idempotency_key uuid UQ", "opened_at timestamptz", "closed_at timestamptz?"]),
        ("table_session", ["id uuid PK", "dining_table_id uuid >dining_table", "order_id uuid? >orders",
                           "qr_session_token text UQ", "locked_by_device_id uuid? >device", "locked_at timestamptz?",
                           "opened_at timestamptz", "closed_at timestamptz?"]),
        ("order_check", ["id uuid PK", "order_id uuid >orders", "number int", "status text",
                         "locked_for_payment boolean", "total_minor bigint", "version int"]),
        ("check_event", ["id uuid PK", "check_id uuid >order_check", "seq bigint", "event_type text",
                         "payload jsonb", "employee_id uuid? >employee", "device_id uuid >device",
                         "idempotency_key uuid UQ", "hub_time timestamptz"]),
        ("order_line", ["id uuid PK", "check_id uuid >order_check",
                        "item_variation_id uuid >item_variation", "seat int?", "course int?",
                        "name_snapshot text", "unit_price_minor bigint", "tax_rate_bp_snapshot int",
                        "tax_letter_snapshot text?", "quantity int", "state text",
                        "prep_station_id uuid? >prep_station", "void_reason_id uuid? >reason_code",
                        "created_by uuid >employee", "created_at timestamptz"]),
        ("order_line_modifier", ["id uuid PK", "order_line_id uuid >order_line",
                                 "modifier_option_id uuid >modifier_option", "name_snapshot text",
                                 "price_minor bigint"]),
        ("check_discount", ["id uuid PK", "check_id uuid >order_check", "order_line_id uuid? >order_line",
                            "discount_id uuid >discount", "amount_minor bigint",
                            "reason_code_id uuid >reason_code", "approved_by uuid? >employee"]),
        ("check_service_charge", ["id uuid PK", "check_id uuid >order_check",
                                  "service_charge_id uuid >service_charge", "amount_minor bigint"]),
        ("kitchen_ticket", ["id uuid PK", "order_id uuid >orders", "prep_station_id uuid >prep_station",
                            "course int?", "status text", "is_copy boolean",
                            "fired_at timestamptz?", "bumped_at timestamptz?"]),
        ("kitchen_ticket_line", ["kitchen_ticket_id uuid PK >kitchen_ticket",
                                 "order_line_id uuid PK >order_line", "changed boolean"]),
        ("qr_order", ["id uuid PK", "table_session_id uuid >table_session", "language text",
                      "status text", "item_count int", "payload jsonb", "reviewed_by uuid? >employee",
                      "order_id uuid? >orders", "created_at timestamptz"]),
    ]),
    ("Money", "#e1d5e7", [
        ("payment", ["id uuid PK", "check_id uuid >order_check", "tender_type text", "amount_minor bigint",
                     "tip_minor bigint", "change_minor bigint", "status text", "is_offline boolean",
                     "provider_reference text?", "terminal_device_id uuid? >device",
                     "employee_id uuid >employee", "idempotency_key uuid UQ", "created_at timestamptz"]),
        ("refund", ["id uuid PK", "payment_id uuid >payment", "sale_id uuid >sale", "amount_minor bigint",
                    "status text", "reason_code_id uuid >reason_code", "approved_by uuid >employee",
                    "idempotency_key uuid UQ", "created_at timestamptz"]),
        ("refund_line", ["id uuid PK", "refund_id uuid >refund", "order_line_id uuid >order_line",
                         "quantity int", "amount_minor bigint", "return_to_stock boolean"]),
        ("cash_drawer_session", ["id uuid PK", "device_id uuid >device", "employee_id uuid >employee",
                                 "business_day_id uuid >business_day", "opening_float_minor bigint",
                                 "expected_minor bigint?", "counted_minor bigint?",
                                 "opened_at timestamptz", "closed_at timestamptz?"]),
        ("cash_movement", ["id uuid PK", "drawer_session_id uuid >cash_drawer_session", "kind text",
                           "amount_minor bigint", "reason_code_id uuid >reason_code",
                           "employee_id uuid >employee", "created_at timestamptz"]),
        ("cloud_settlement_record", ["id uuid PK", "payment_id uuid? >payment", "acquirer text",
                                     "acquirer_reference text", "amount_minor bigint",
                                     "settled_on date", "matched boolean"]),
    ]),
    ("Fiscal & invoicing", "#ffe6cc", [
        ("fiscal_device", ["id uuid PK", "venue_id uuid >venue", "producer text", "serial_number text UQ",
                           "role text", "status text", "active boolean"]),
        ("sale", ["id uuid PK", "check_id uuid >order_check", "fiscal_device_id uuid? >fiscal_device",
                  "fiscal_state text", "fiscal_number text?", "total_minor bigint",
                  "original_sale_id uuid? >sale", "idempotency_key uuid UQ",
                  "printed_at timestamptz?"]),
        # per-tax-group totals, so POS sales reconcile against the printer's own figures
        ("sale_tax_line", ["sale_id uuid PK >sale", "tax_group_id uuid PK >tax_group",
                           "tax_rate_bp int", "printer_letter text?", "gross_minor bigint", "tax_minor bigint"]),
        ("z_report", ["id uuid PK", "fiscal_device_id uuid >fiscal_device",
                      "business_day_id uuid >business_day", "report_number text",
                      "total_minor bigint", "taken_at timestamptz"]),
        ("z_report_tax_line", ["z_report_id uuid PK >z_report", "tax_group_id uuid PK >tax_group",
                               "printer_letter text?", "gross_minor bigint", "tax_minor bigint"]),
        ("manual_receipt_isk03", ["id uuid PK", "business_day_id uuid >business_day", "receipt_number text",
                                  "amount_minor bigint", "issued_at timestamptz",
                                  "reentered_sale_id uuid? >sale"]),
        ("cloud_b2b_invoice", ["id uuid PK", "sale_id uuid >sale", "buyer_tax_number text",
                               "buyer_name text", "efaktura_id text?", "status text",
                               "last_error text?", "submitted_at timestamptz?"]),
    ]),
    ("Stock & audit", "#f5f5f5", [
        # on_hand_qty is a running total maintained from stock_movement, never edited directly
        ("inventory_item", ["id uuid PK", "venue_id uuid >venue", "name text", "unit text",
                            "on_hand_qty numeric", "reorder_level numeric?"]),
        ("recipe_line", ["item_variation_id uuid PK >item_variation",
                         "inventory_item_id uuid PK >inventory_item", "quantity numeric"]),
        ("supplier", ["id uuid PK", "organization_id uuid >organization", "name text",
                      "tax_number text?", "contact text?", "active boolean"]),
        ("purchase", ["id uuid PK", "venue_id uuid >venue", "supplier_id uuid >supplier", "invoice_ref text?",
                      "purchased_at timestamptz"]),
        ("stock_movement", ["id uuid PK", "inventory_item_id uuid >inventory_item", "kind text",
                            "quantity_delta numeric", "ref_type text?", "ref_id uuid?",
                            "employee_id uuid? >employee", "created_at timestamptz"]),
        ("stock_count", ["id uuid PK", "venue_id uuid >venue", "counted_by uuid >employee", "status text",
                         "counted_at timestamptz"]),
        ("stock_count_line", ["stock_count_id uuid PK >stock_count", "inventory_item_id uuid PK >inventory_item",
                              "expected_qty numeric", "counted_qty numeric"]),
        ("purchase_line", ["id uuid PK", "purchase_id uuid >purchase", "inventory_item_id uuid >inventory_item",
                           "quantity numeric", "unit_cost_minor bigint"]),
        ("waste", ["id uuid PK", "inventory_item_id uuid >inventory_item", "order_line_id uuid? >order_line",
                   "quantity numeric", "reason_code_id uuid >reason_code", "employee_id uuid >employee",
                   "logged_at timestamptz"]),
        ("audit_event", ["id uuid PK", "venue_id uuid >venue", "action text", "entity_type text",
                         "entity_id uuid", "employee_id uuid >employee", "approver_id uuid? >employee",
                         "reason_code_id uuid? >reason_code", "device_id uuid >device",
                         "details jsonb", "occurred_at timestamptz"]),
        ("reconciliation_item", ["id uuid PK", "business_day_id uuid >business_day", "kind text",
                                 "ref_type text", "ref_id uuid", "status text",
                                 "resolved_by uuid? >employee", "resolution_reason text?"]),
    ]),
    ("Sync & infrastructure", "#d0cee2", [
        # one row per applied migration file; written by tools/migrate.js and stamped by tools/load_db.ps1
        ("schema_migrations", ["version text PK", "checksum text", "applied_at timestamptz"]),
        ("idempotency_record", ["key uuid PK", "endpoint text", "request_hash text", "response jsonb", "created_at timestamptz"]),
        ("hub_outbox_event", ["event_id uuid PK", "entity_type text", "entity_id uuid", "seq bigint",
                              "payload jsonb", "status text", "attempts int", "next_attempt_at timestamptz",
                              "last_error text?", "created_at timestamptz"]),
        # one row per attempt; never store PINs, tokens or raw terminal responses (card data)
        ("operation_log", ["id uuid PK", "venue_id uuid >venue", "kind text", "ref_type text?",
                           "ref_id uuid?", "attempt_no int", "outcome text", "error_code text?",
                           "error_message text?", "duration_ms int?", "device_id uuid? >device",
                           "employee_id uuid? >employee", "created_at timestamptz"]),
        # order ready, device failure, setup and manager alerts, guest "call waiter"
        ("notification", ["id uuid PK", "venue_id uuid >venue", "kind text", "severity text",
                          "recipient_employee_id uuid? >employee", "recipient_role_id uuid? >role",
                          "ref_type text?", "ref_id uuid?", "message text", "created_at timestamptz",
                          "delivered_at timestamptz?", "read_at timestamptz?",
                          "acknowledged_by uuid? >employee"]),
        ("hub_print_job", ["id uuid PK", "kitchen_ticket_id uuid >kitchen_ticket", "device_id uuid >device",
                           "status text", "is_copy boolean", "attempts int", "next_attempt_at timestamptz",
                           "last_error text?", "acked_at timestamptz?"]),
        ("hub_fiscal_queue", ["id uuid PK", "sale_id uuid >sale", "status text", "attempts int",
                              "next_attempt_at timestamptz",
                              "idempotency_key uuid UQ", "last_error text?"]),
        ("hub_cached_roster", ["employee_id uuid PK >employee", "pin_hash text", "role_ids uuid[]",
                               "failed_pin_count int", "locked_until timestamptz?",
                               "synced_at timestamptz"]),
        ("cloud_received_event", ["event_id uuid PK", "venue_id uuid >venue", "received_at timestamptz"]),
        ("cloud_integration", ["id uuid PK", "venue_id uuid >venue", "kind text", "config jsonb",
                               "status text", "last_sync_at timestamptz?"]),
        ("cloud_support_incident", ["id uuid PK", "venue_id uuid >venue", "device_id uuid? >device",
                                    "severity text", "description text", "log_ref text?",
                                    "status text", "created_at timestamptz"]),
        # downward sync: catalogue, roster and settings changes for one venue, read by the hub after its cursor
        ("cloud_outbox_event", ["event_id uuid PK", "venue_id uuid >venue", "entity_type text", "entity_id uuid",
                                "seq bigint", "payload jsonb", "created_at timestamptz"]),
        # one row per cloud event the hub applied, written in the same transaction, so a re-pull is skipped
        ("hub_inbox_event", ["event_id uuid PK", "seq bigint", "outcome text", "applied_at timestamptz"]),
        # where each side resumes after being offline; for the cloud as peer, peer_id is the venue
        ("sync_cursor", ["id uuid PK", "peer_type text", "peer_id uuid", "direction text", "last_seq bigint",
                         "updated_at timestamptz"]),
        # must-deliver pushes only (decision D1): tickets, approval and guest requests, acked by the device
        ("hub_device_delivery", ["id uuid PK", "device_id uuid >device", "event_type text", "ref_id uuid",
                                 "status text", "attempts int", "next_attempt_at timestamptz",
                                 "acked_at timestamptz?", "last_error text?", "created_at timestamptz"]),
        # every card-terminal request and answer, so an interrupted payment is recovered by asking first;
        # payloads hold references and amounts only, never card data
        ("hub_terminal_request", ["id uuid PK", "payment_id uuid >payment", "terminal_device_id uuid >device",
                                  "request_type text", "status text", "request_payload jsonb",
                                  "response_payload jsonb?", "attempts int", "last_error text?",
                                  "created_at timestamptz"]),
        # messages that kept failing, shown to a manager instead of retrying forever
        ("dead_letter", ["id uuid PK", "source_table text", "ref_id uuid", "payload jsonb", "error text",
                         "failed_at timestamptz", "resolved_by uuid? >employee", "resolved_at timestamptz?"]),
        # a guest calling the waiter or asking for the bill from the QR menu
        ("service_request", ["id uuid PK", "table_session_id uuid >table_session", "kind text", "status text",
                             "created_at timestamptz", "handled_by uuid? >employee", "handled_at timestamptz?"]),
    ]),
]


# Keys and checks the column spec can't express. These enforce the hard rules in reference/CLAUDE.md.
EXTRA = {
    "business_day": ["UNIQUE KEY `uq_business_day` (`venue_id`, `business_date`)",
                     "CHECK (`status` IN ('open','closing','closed'))"],
    "dining_table": ["UNIQUE KEY `uq_table_label` (`dining_area_id`, `label`)"],
    "device": ["CHECK (`kind` IN ('cashier','waiter','kds','bar','printer','terminal'))",
               "CHECK (`status` IN ('pending','active','revoked'))"],
    "tax_group": ["CHECK (`rate_bp` BETWEEN 0 AND 10000)"],
    "modifier_group": ["CHECK (`min_select` >= 0 AND `max_select` >= `min_select`)"],
    "prep_station": ["CHECK (`kind` IN ('kitchen','bar','packer'))"],
    "discount": ["CHECK (`kind` IN ('percent','amount'))"],
    "reason_code": ["CHECK (`kind` IN ('void','discount','refund','comp','no_sale','cash','waste'))"],
    "orders": ["KEY `ix_orders_open` (`venue_id`, `status`)",
               "CHECK (`status` IN ('open','closed','cancelled'))"],
    # one open session per table (G1); closed sessions drop out of the unique key
    "table_session": ["`open_table_id` CHAR(36) AS (IF(`closed_at` IS NULL, `dining_table_id`, NULL)) STORED",
                      "UNIQUE KEY `uq_one_open_session_per_table` (`open_table_id`)"],
    "order_check": ["UNIQUE KEY `uq_check_number` (`order_id`, `number`)",
                    "CHECK (`status` IN ('open','paid','voided'))"],
    # per-check event stream ordered by sequence number, never by timestamp (rule 5)
    "check_event": ["UNIQUE KEY `uq_check_event_seq` (`check_id`, `seq`)"],
    "order_line": ["CHECK (`state` IN ('draft','sent','accepted','preparing','ready','served','paid',"
                   "'refunded','removed','cancelled','voided'))",
                   "CHECK (`quantity` > 0 AND `unit_price_minor` >= 0)"],
    "kitchen_ticket": ["CHECK (`status` IN ('held','fired','preparing','ready','bumped','cancelled'))"],
    "qr_order": ["CHECK (`status` IN ('pending','confirmed','rejected','held'))"],
    "payment": ["CHECK (`status` IN ('pending','approved','declined','unknown','failed'))",
                "CHECK (`amount_minor` > 0 AND `tip_minor` >= 0 AND `change_minor` >= 0)"],
    "refund": ["CHECK (`status` IN ('pending','approved','declined','unknown','failed'))",
               "CHECK (`amount_minor` > 0)"],
    "refund_line": ["CHECK (`quantity` > 0 AND `amount_minor` > 0)"],
    "cash_movement": ["CHECK (`kind` IN ('pay_in','pay_out','drop','no_sale'))"],
    "fiscal_device": ["CHECK (`role` IN ('main','backup'))",
                      "CHECK (`status` IN ('ok','paper_out','error','offline','unknown'))"],
    # never two fiscal receipts for one check; corrections and confirmed-failed prints are exempt
    "sale": ["`primary_check_id` CHAR(36) AS (IF(`original_sale_id` IS NULL AND `fiscal_state` <> 'failed', "
             "`check_id`, NULL)) STORED",
             "UNIQUE KEY `uq_one_receipt_per_check` (`primary_check_id`)",
             "UNIQUE KEY `uq_fiscal_number` (`fiscal_device_id`, `fiscal_number`)",
             "KEY `ix_sale_state` (`fiscal_state`)",
             "CHECK (`fiscal_state` IN ('fiscal_pending','completed','failed'))"],
    "z_report": ["UNIQUE KEY `uq_z_report` (`fiscal_device_id`, `report_number`)"],
    "cloud_b2b_invoice": ["CHECK (`status` IN ('queued','submitted','accepted','rejected','failed'))"],
    "stock_movement": ["CHECK (`kind` IN ('sale','refund','purchase','waste','count','adjustment'))"],
    "stock_count": ["CHECK (`status` IN ('open','completed','cancelled'))"],
    "audit_event": ["KEY `ix_audit_time` (`venue_id`, `occurred_at`)"],
    "reconciliation_item": ["CHECK (`kind` IN ('payment_declined','payment_unknown','settlement_mismatch',"
                            "'fiscal_mismatch','totals_mismatch'))",
                            "CHECK (`status` IN ('open','resolved'))"],
    # kind is '<adapter>.<operation>', e.g. terminal.sale, fiscal.last_receipt
    "operation_log": ["KEY `ix_oplog_kind_time` (`kind`, `created_at`)",
                      "CHECK (`outcome` IN ('success','fail','timeout','unknown'))",
                      "CHECK (REGEXP_LIKE(`kind`, '^(terminal|fiscal|printer|cloud|efaktura)[.][a-z_]+$', 'c'))"],
    "notification": ["KEY `ix_notification_inbox` (`recipient_employee_id`, `read_at`)",
                     "CHECK (`kind` IN ('order_ready','device_failure','setup','approval','service_request',"
                     "'manager_alert'))",
                     "CHECK (`severity` IN ('info','warning','critical'))"],
    # read in (created_at, seq) order, not by next_attempt_at: one stuck event must hold back the ones after it
    "hub_outbox_event": ["UNIQUE KEY `uq_outbox_seq` (`entity_type`, `entity_id`, `seq`)",
                         "KEY `ix_outbox_pending` (`status`, `created_at`)",
                         "CHECK (`status` IN ('pending','delivered','dead'))"],
    "hub_print_job": ["KEY `ix_print_job_due` (`status`, `next_attempt_at`)",
                      "CHECK (`status` IN ('pending','sent','acked','failed','dead'))"],
    "hub_fiscal_queue": ["KEY `ix_fiscal_queue_due` (`status`, `next_attempt_at`)",
                         "CHECK (`status` IN ('pending','printing','done','dead'))"],
    "cloud_integration": ["CHECK (`kind` IN ('efaktura','accounting','delivery','import'))",
                          "CHECK (`status` IN ('active','paused','error'))"],
    "cloud_support_incident": ["CHECK (`severity` IN ('info','warning','critical'))",
                               "CHECK (`status` IN ('open','in_progress','resolved'))"],
    # the hub pulls by (venue_id, seq), so seq is gapless per venue
    "cloud_outbox_event": ["UNIQUE KEY `uq_cloud_outbox_seq` (`venue_id`, `seq`)"],
    "hub_inbox_event": ["CHECK (`outcome` IN ('applied','skipped'))"],
    "sync_cursor": ["UNIQUE KEY `uq_sync_cursor` (`peer_type`, `peer_id`, `direction`)",
                    "CHECK (`peer_type` IN ('cloud','hub','device'))",
                    "CHECK (`direction` IN ('up','down'))"],
    "hub_device_delivery": ["KEY `ix_delivery_due` (`status`, `next_attempt_at`)",
                            "CHECK (`event_type` IN ('kitchen_ticket','approval_request','service_request'))",
                            "CHECK (`status` IN ('pending','sent','acked','dead'))"],
    # one card attempt per terminal at a time (G5): in flight or unknown blocks the terminal until resolved
    "hub_terminal_request": ["`active_terminal_id` CHAR(36) AS (IF(`status` IN ('sent','unknown'), "
                             "`terminal_device_id`, NULL)) STORED",
                             "UNIQUE KEY `uq_one_attempt_per_terminal` (`active_terminal_id`)",
                             "KEY `ix_terminal_request_state` (`status`, `created_at`)",
                             "CHECK (`request_type` IN ('sale','refund','void','status'))",
                             "CHECK (`status` IN ('sent','approved','declined','not_found','unknown','failed'))"],
    "dead_letter": ["KEY `ix_dead_letter_open` (`resolved_at`, `failed_at`)"],
    "service_request": ["KEY `ix_service_request_open` (`status`, `created_at`)",
                        "CHECK (`kind` IN ('call_waiter','bill'))",
                        "CHECK (`status` IN ('open','handled','cancelled'))"],
}

LONG_TEXT = {"message", "error_message", "last_error", "error", "contact", "resolution_reason"}


def sql_type(name, typ):
    if typ == "text":
        return "TEXT" if name in LONG_TEXT or name.startswith("description") else "VARCHAR(255)"
    # uuid as CHAR(36): readable; generate UUIDv7 so InnoDB primary keys insert in order
    return {"uuid": "CHAR(36)", "text[]": "JSON", "uuid[]": "JSON", "jsonb": "JSON",
            "timestamptz": "DATETIME(6)", "numeric": "DECIMAL(12,3)", "boolean": "BOOLEAN",
            "int": "INT", "bigint": "BIGINT", "date": "DATE", "time": "TIME"}[typ]


W, HEAD, ROW, GAP, STUB_GAP, COL_GAP, TOP, MAX_H = 330, 30, 22, 50, 30, 170, 110, 1200
TABLE = ("swimlane;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=30;horizontalStack=0;"
         "resizeParent=1;resizeLast=0;collapsible=1;marginBottom=0;html=1;strokeColor=#666666;"
         "swimlaneFillColor=#ffffff;fontSize=13;")
ROW_STYLE = ("text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=6;"
             "overflow=hidden;rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;"
             "fontFamily=Courier New;fontSize=11;")
LEGEND = ("Unprefixed = on hub and cloud · <i>hub_</i> = hub-only · <i>cloud_</i> = cloud-only · "
          "times are UTC · money = BIGINT minor units (denars) · *_snapshot = copied at order time · ? = nullable · "
          "edges: FK (many) → PK (one) · dashed grey boxes = tables from another page")


def parse(col):
    parts = col.split()
    name, typ = parts[0], parts[1]
    nullable = typ.endswith("?")
    flags = parts[2:]
    fk = next((f[1:] for f in flags if f.startswith(">")), None)
    keys = [k for k in ("PK", "FK" if fk else None, "UQ") if k and (k == "FK" or k in flags)]
    return name, typ.rstrip("?"), nullable, keys, fk


def new_page(root, pid, name):
    diagram = ET.SubElement(root, "diagram", id=pid, name=name)
    model = ET.SubElement(diagram, "mxGraphModel", grid="1", gridSize="10", page="0", math="0", shadow="0")
    cells = ET.SubElement(model, "root")
    ET.SubElement(cells, "mxCell", id="0")
    ET.SubElement(cells, "mxCell", id="1", parent="0")

    def cell(id_, value, style, x, y, w, h, parent="1"):
        c = ET.SubElement(cells, "mxCell", id=f"{pid}_{id_}", value=value, style=style,
                          parent=parent if parent == "1" else f"{pid}_{parent}", vertex="1")
        ET.SubElement(c, "mxGeometry", x=str(x), y=str(y), width=str(w), height=str(h), **{"as": "geometry"})
        return f"{pid}_{id_}"

    def edge(i, src, dst, nullable):
        end = "ERzeroToOne" if nullable else "ERmandOne"
        e = ET.SubElement(cells, "mxCell", id=f"{pid}_e{i}", parent="1", source=src, target=dst, edge="1",
                          style=f"edgeStyle=entityRelationEdgeStyle;html=1;rounded=1;startArrow=ERmany;"
                                f"endArrow={end};startFill=0;endFill=0;strokeColor=#555555;")
        ET.SubElement(e, "mxGeometry", relative="1", **{"as": "geometry"})

    return cell, edge


def draw_table(cell, tname, cols, colour, x, y, stub_of=None):
    """Draw a table; a stub (table owned by another page) shows only its PK rows. Returns {row name: id}."""
    if stub_of:
        cols = [c for c in cols if "PK" in c.split()[2:]]
    h = HEAD + ROW * len(cols)
    label = f"{tname}<br><span style='font-weight:normal;font-size:10px'>→ {stub_of}</span>" if stub_of else tname
    style = TABLE + (f"fillColor=#eeeeee;dashed=1;startSize=40;" if stub_of else f"fillColor={colour};")
    head = 40 if stub_of else HEAD
    tid = cell(f"t_{tname}", label, style, x, y, W, h - HEAD + head)
    rows = {}
    for ci, col in enumerate(cols):
        name, typ, nullable, keys, _ = parse(col)
        tag = f"{'/'.join(keys):<6}".replace(" ", "&nbsp;") if keys else "&nbsp;" * 6
        rows[name] = cell(f"t_{tname}_{name}", f"{tag} {name}: {sql_type(name, typ)}{'?' if nullable else ''}",
                          ROW_STYLE + ("fontStyle=1;" if "PK" in keys else ""),
                          0, head + ci * ROW, W, ROW, parent=f"t_{tname}")
    return rows, h - HEAD + head


def depth_of(tables):
    """Column per table: 0 for tables with no in-group parent, else 1 + deepest parent (cycles cut)."""
    parents = {t: {parse(c)[4] for c in cols} - {None, t} for t, cols in tables}
    local = set(parents)

    def depth(t, seen=()):
        ps = [p for p in parents[t] & local if p not in seen]
        return 1 + max(depth(p, seen + (t,)) for p in ps) if ps else 0
    return {t: depth(t) for t in parents}, parents


def build():
    root = ET.Element("mxfile", host="app.diagrams.net")
    home = {t: (title, colour, cols) for title, colour, tables in GROUPS for t, cols in tables}
    all_fks = {parse(c)[4] for _, _, tables in GROUPS for _, cols in tables for c in cols} - {None}
    missing = sorted(all_fks - set(home))
    if missing:
        sys.exit(f"FK targets without a table: {missing}")

    # Page 1: overview — every group as a box listing its tables, no edges.
    cell, _ = new_page(root, "p0", "Overview")
    cell("title", f"<b style='font-size:20px'>Hospitality POS — database schema (MySQL 8.4)</b><br>"
         f"One page per group (tabs below). {LEGEND}",
         "text;html=1;align=left;verticalAlign=top;fontSize=13;whiteSpace=wrap;", 0, 0, 1400, 70)
    for gi, (title, colour, tables) in enumerate(GROUPS):
        x, y = (gi % 4) * (W + 60), TOP + (gi // 4) * 480
        box = f"g{gi}"
        cell(box, f"{title} ({len(tables)})", TABLE + f"fillColor={colour};", x, y, W, HEAD + ROW * len(tables))
        for ti, (t, _) in enumerate(tables):
            cell(f"g{gi}_{ti}", t, ROW_STYLE, 0, HEAD + ti * ROW, W, ROW, parent=box)

    n_edges = 0
    for gi, (title, colour, tables) in enumerate(GROUPS, start=1):
        cell, edge = new_page(root, f"p{gi}", title)
        cell("title", f"<b style='font-size:20px'>{title}</b><br>{LEGEND}",
             "text;html=1;align=left;verticalAlign=top;fontSize=12;whiteSpace=wrap;", 0, 0, 1400, 60)
        local = dict(tables)
        depth, parents = depth_of(tables)
        stubs = sorted({p for ps in parents.values() for p in ps} - set(local),
                       key=lambda t: ([g for g, *_ in GROUPS].index(home[t][0]), t))  # name breaks ties: set order varies per run
        shift = 1 if stubs else 0
        columns = {}
        for t, _ in tables:
            columns.setdefault(depth[t] + shift, []).append(t)
        if stubs:
            columns[0] = stubs

        rows, mid_y, x = {}, {}, -(W + COL_GAP)
        for col in sorted(columns):
            x += W + COL_GAP
            # order each column by its parents' height, so edges run roughly straight
            names = sorted(columns[col], key=lambda t: sum(mid_y.get(p, 0) for p in parents.get(t, ()))
                           / max(1, len([p for p in parents.get(t, ()) if p in mid_y])))
            y = TOP
            for t in names:
                stub_of = home[t][0] if t not in local else None
                h = HEAD + ROW * len(home[t][2])
                if y > TOP and y + h > TOP + MAX_H:  # wrap a long column into the next one
                    x, y = x + W + COL_GAP, TOP
                r, h = draw_table(cell, t, home[t][2], colour, x, y, stub_of)
                rows[t], mid_y[t] = r, y + h / 2
                y += h + (STUB_GAP if stub_of else GAP)

        for t, cols in tables:
            for c in cols:
                name, _, nullable, _, fk = parse(c)
                if fk:
                    target_pk = next(parse(pc)[0] for pc in home[fk][2] if "PK" in pc.split()[2:])
                    edge(n_edges, rows[t][name], rows[fk][target_pk], nullable)
                    n_edges += 1

    return ET.ElementTree(root), len(home), n_edges


def ddl():
    """MySQL DDL per scope: '' = core (hub and cloud), 'hub_' = hub only, 'cloud_' = cloud only."""
    cols_of = {t: cols for _, _, tables in GROUPS for t, cols in tables}
    unknown = set(EXTRA) - set(cols_of)
    if unknown:
        sys.exit(f"EXTRA names unknown tables: {sorted(unknown)}")
    scope_of = lambda t: next((p for p in ("hub_", "cloud_") if t.startswith(p)), "")
    creates, fks = {"": [], "hub_": [], "cloud_": []}, {"": [], "hub_": [], "cloud_": []}
    for t, cols in cols_of.items():
        lines, pks, uniques = [], [], []
        for c in cols:
            name, typ, nullable, keys, fk = parse(c)
            lines.append(f"`{name}` {sql_type(name, typ)}{'' if nullable else ' NOT NULL'}")
            pks += [name] if "PK" in keys else []
            if "UQ" in keys:
                uniques.append(f"UNIQUE KEY `{f'uq_{t}_{name}'[:64]}` (`{name}`)")
            if fk:
                if scope_of(fk) not in ("", scope_of(t)):
                    sys.exit(f"{t}.{name} points at {fk}, which is not deployed alongside it")
                pk = next(parse(pc)[0] for pc in cols_of[fk] if "PK" in pc.split()[2:])
                fks[scope_of(t)].append(f"ALTER TABLE `{t}` ADD CONSTRAINT `{f'fk_{t}_{name}'[:64]}` "
                                        f"FOREIGN KEY (`{name}`) REFERENCES `{fk}` (`{pk}`);")
        lines += uniques + EXTRA.get(t, [])
        lines.append("PRIMARY KEY (" + ", ".join(f"`{p}`" for p in pks) + ")")
        creates[scope_of(t)].append(f"CREATE TABLE `{t}` (\n  " + ",\n  ".join(lines) +
                                    "\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;")
    files = {"": ("01_core.sql", "Run on BOTH the venue hub and the cloud, first."),
             "hub_": ("02_hub_only.sql", "Run on the venue hub only, after 01_core.sql."),
             "cloud_": ("03_cloud_only.sql", "Run in the cloud only, after 01_core.sql.")}
    out_dir = Path(__file__).resolve().parent.parent / "db" / "mysql"
    out_dir.mkdir(parents=True, exist_ok=True)
    for scope, (fname, note) in files.items():
        body = (f"-- Generated by tools/gen_schema_drawio.py — edit that file, not this one.\n-- {note}\n"
                "-- MySQL 8.4, InnoDB, utf8mb4. Store all DATETIMEs in UTC.\nSET NAMES utf8mb4;\n\n"
                + "\n\n".join(creates[scope]) + "\n\n-- Foreign keys last, so table order doesn't matter\n"
                + "\n".join(fks[scope]) + "\n")
        (out_dir / fname).write_text(body, encoding="utf-8", newline="\n")  # LF on Windows too, matching .gitattributes
    return out_dir, sum(map(len, creates.values()))


if __name__ == "__main__":
    tree, n_tables, n_edges = build()
    out = Path(__file__).resolve().parent.parent / "pos_schema.drawio"
    ET.indent(tree)
    with open(out, "w", encoding="utf-8", newline="\n") as f:  # LF on Windows too: ET.write(path) uses CRLF there
        tree.write(f, encoding="unicode", xml_declaration=False)
    print(f"wrote {out} — {n_tables} tables, {n_edges} FK edges, {len(GROUPS) + 1} pages")
    sql_dir, n_sql = ddl()
    print(f"wrote {sql_dir} — {n_sql} CREATE TABLE statements")
