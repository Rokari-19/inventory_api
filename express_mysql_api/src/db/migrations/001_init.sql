-- Migration 001: Initial schema for Auth, Legacy Core, and Multi-Branch Operations (MySQL 8.0.16+ InnoDB)

CREATE TABLE IF NOT EXISTS auth_user (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(150) NOT NULL,
  email VARCHAR(254) NOT NULL DEFAULT '',
  password VARCHAR(255) NOT NULL,
  first_name VARCHAR(150) NOT NULL DEFAULT '',
  last_name VARCHAR(150) NOT NULL DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_staff TINYINT(1) NOT NULL DEFAULT 0,
  is_superuser TINYINT(1) NOT NULL DEFAULT 0,
  last_login DATETIME(6) NULL,
  date_joined DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_auth_user_username UNIQUE (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS authtoken_token (
  `key` VARCHAR(40) NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  created DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_authtoken_user UNIQUE (user_id),
  CONSTRAINT fk_authtoken_user FOREIGN KEY (user_id) REFERENCES auth_user (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Legacy Core Tables

CREATE TABLE IF NOT EXISTS core_supplier (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  supplier_name VARCHAR(65) NOT NULL,
  supplier_email VARCHAR(100) NOT NULL,
  supplier_phone BIGINT NOT NULL,
  supplier_slug VARCHAR(50) NULL,
  CONSTRAINT uq_core_supplier_slug UNIQUE (supplier_slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS core_item (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(65) NOT NULL,
  `desc` VARCHAR(255) NULL,
  price DECIMAL(8, 2) NOT NULL,
  date_added DATE NULL,
  quantity INT NOT NULL,
  item_slug VARCHAR(50) NULL,
  CONSTRAINT uq_core_item_slug UNIQUE (item_slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS core_item_supplier (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  item_id BIGINT NOT NULL,
  supplier_id BIGINT NOT NULL,
  CONSTRAINT uq_core_item_supplier UNIQUE (item_id, supplier_id),
  CONSTRAINT fk_core_item_supplier_item FOREIGN KEY (item_id) REFERENCES core_item (id) ON DELETE CASCADE,
  CONSTRAINT fk_core_item_supplier_supplier FOREIGN KEY (supplier_id) REFERENCES core_supplier (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Multi-Branch Operations Tables

CREATE TABLE IF NOT EXISTS operations_organization (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(180) NOT NULL,
  slug VARCHAR(200) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_operations_org_slug UNIQUE (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_location (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  name VARCHAR(150) NOT NULL,
  code VARCHAR(30) NOT NULL,
  address TEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_location_org_code UNIQUE (organization_id, code),
  CONSTRAINT uq_location_org_name UNIQUE (organization_id, name),
  CONSTRAINT fk_location_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_membership (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  role VARCHAR(20) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_org_membership_user UNIQUE (organization_id, user_id),
  CONSTRAINT fk_membership_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_membership_locations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  membership_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  CONSTRAINT uq_membership_location UNIQUE (membership_id, location_id),
  CONSTRAINT fk_membership_loc_membership FOREIGN KEY (membership_id) REFERENCES operations_membership (id) ON DELETE CASCADE,
  CONSTRAINT fk_membership_loc_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_category (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_category_org_name UNIQUE (organization_id, name),
  CONSTRAINT fk_category_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_unitofmeasure (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  name VARCHAR(60) NOT NULL,
  symbol VARCHAR(12) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_unit_org_symbol UNIQUE (organization_id, symbol),
  CONSTRAINT fk_unit_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_product (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  category_id BIGINT NOT NULL,
  unit_id BIGINT NOT NULL,
  sku VARCHAR(64) NOT NULL,
  name VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  reorder_level DECIMAL(16, 3) NOT NULL DEFAULT 0.000,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_product_org_sku UNIQUE (organization_id, sku),
  CONSTRAINT ck_product_reorder_nonnegative CHECK (reorder_level >= 0),
  CONSTRAINT fk_product_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_product_category FOREIGN KEY (category_id) REFERENCES operations_category (id) ON DELETE RESTRICT,
  CONSTRAINT fk_product_unit FOREIGN KEY (unit_id) REFERENCES operations_unitofmeasure (id) ON DELETE RESTRICT,
  INDEX idx_product_org_name (organization_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_supplier (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  name VARCHAR(180) NOT NULL,
  email VARCHAR(254) NOT NULL DEFAULT '',
  phone VARCHAR(32) NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_supplier_org_name UNIQUE (organization_id, name),
  CONSTRAINT fk_supplier_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_supplierproduct (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  supplier_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  supplier_sku VARCHAR(80) NOT NULL DEFAULT '',
  last_unit_cost DECIMAL(16, 2) NULL,
  minimum_order_quantity DECIMAL(16, 3) NOT NULL DEFAULT 1.000,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_supplier_product UNIQUE (supplier_id, product_id),
  CONSTRAINT fk_supprod_supplier FOREIGN KEY (supplier_id) REFERENCES operations_supplier (id) ON DELETE RESTRICT,
  CONSTRAINT fk_supprod_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stockbalance (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  quantity DECIMAL(16, 3) NOT NULL DEFAULT 0.000,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_stock_product_location UNIQUE (product_id, location_id),
  CONSTRAINT ck_stock_quantity_nonnegative CHECK (quantity >= 0),
  CONSTRAINT fk_balance_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT,
  CONSTRAINT fk_balance_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  INDEX idx_stock_location_product (location_id, product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stockmovement (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  movement_type VARCHAR(20) NOT NULL,
  quantity_delta DECIMAL(16, 3) NOT NULL,
  balance_after DECIMAL(16, 3) NOT NULL,
  reference VARCHAR(100) NOT NULL DEFAULT '',
  idempotency_key VARCHAR(100) NOT NULL,
  reason TEXT NOT NULL,
  created_by_id BIGINT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_movement_idempotency UNIQUE (idempotency_key),
  CONSTRAINT fk_movement_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT,
  CONSTRAINT fk_movement_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_movement_user FOREIGN KEY (created_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT,
  INDEX idx_movement_loc_prod_created (location_id, product_id, created_at DESC),
  INDEX idx_movement_type_created (movement_type, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_purchaseorder (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  supplier_id BIGINT NOT NULL,
  destination_id BIGINT NOT NULL,
  reference VARCHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  created_by_id BIGINT NOT NULL,
  approved_by_id BIGINT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_purchase_order_reference UNIQUE (organization_id, reference),
  CONSTRAINT fk_po_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_po_supplier FOREIGN KEY (supplier_id) REFERENCES operations_supplier (id) ON DELETE RESTRICT,
  CONSTRAINT fk_po_destination FOREIGN KEY (destination_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_po_created_by FOREIGN KEY (created_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT,
  CONSTRAINT fk_po_approved_by FOREIGN KEY (approved_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_purchaseorderline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  purchase_order_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  ordered_quantity DECIMAL(16, 3) NOT NULL,
  received_quantity DECIMAL(16, 3) NOT NULL DEFAULT 0.000,
  unit_cost DECIMAL(16, 2) NOT NULL,
  CONSTRAINT uq_purchase_order_product UNIQUE (purchase_order_id, product_id),
  CONSTRAINT ck_po_received_nonnegative CHECK (received_quantity >= 0),
  CONSTRAINT ck_po_received_lte_ordered CHECK (received_quantity <= ordered_quantity),
  CONSTRAINT ck_po_ordered_positive CHECK (ordered_quantity > 0),
  CONSTRAINT fk_pol_order FOREIGN KEY (purchase_order_id) REFERENCES operations_purchaseorder (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pol_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_purchasereceipt (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  purchase_order_id BIGINT NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  received_by_id BIGINT NOT NULL,
  received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_po_receipt_idempotency UNIQUE (purchase_order_id, idempotency_key),
  CONSTRAINT fk_receipt_po FOREIGN KEY (purchase_order_id) REFERENCES operations_purchaseorder (id) ON DELETE RESTRICT,
  CONSTRAINT fk_receipt_user FOREIGN KEY (received_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_purchasereceiptline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT NOT NULL,
  purchase_order_line_id BIGINT NOT NULL,
  quantity DECIMAL(16, 3) NOT NULL,
  unit_cost DECIMAL(16, 2) NOT NULL,
  CONSTRAINT fk_receipt_line_receipt FOREIGN KEY (receipt_id) REFERENCES operations_purchasereceipt (id) ON DELETE RESTRICT,
  CONSTRAINT fk_receipt_line_pol FOREIGN KEY (purchase_order_line_id) REFERENCES operations_purchaseorderline (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stocktransfer (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  reference VARCHAR(64) NOT NULL,
  source_id BIGINT NOT NULL,
  destination_id BIGINT NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  requested_by_id BIGINT NOT NULL,
  approved_by_id BIGINT NULL,
  dispatched_at DATETIME(6) NULL,
  received_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_transfer_reference UNIQUE (organization_id, reference),
  CONSTRAINT ck_transfer_distinct_locations CHECK (source_id <> destination_id),
  CONSTRAINT fk_transfer_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_source FOREIGN KEY (source_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_dest FOREIGN KEY (destination_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_req_by FOREIGN KEY (requested_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_app_by FOREIGN KEY (approved_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stocktransferline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  transfer_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity DECIMAL(16, 3) NOT NULL,
  received_quantity DECIMAL(16, 3) NULL,
  discrepancy_reason TEXT NOT NULL,
  CONSTRAINT uq_transfer_product UNIQUE (transfer_id, product_id),
  CONSTRAINT ck_transfer_quantity_positive CHECK (quantity > 0),
  CONSTRAINT ck_transfer_received_within_dispatched CHECK (received_quantity IS NULL OR (received_quantity >= 0 AND received_quantity <= quantity)),
  CONSTRAINT ck_transfer_discrepancy_has_reason CHECK (received_quantity IS NULL OR received_quantity = quantity OR discrepancy_reason <> ''),
  CONSTRAINT fk_transfer_line_transfer FOREIGN KEY (transfer_id) REFERENCES operations_stocktransfer (id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_line_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_sale (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  reference VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  created_by_id BIGINT NOT NULL,
  completed_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_sale_reference UNIQUE (organization_id, reference),
  CONSTRAINT fk_sale_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sale_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sale_created_by FOREIGN KEY (created_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_saleline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  sale_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity DECIMAL(16, 3) NOT NULL,
  unit_price DECIMAL(16, 2) NOT NULL,
  CONSTRAINT uq_sale_product UNIQUE (sale_id, product_id),
  CONSTRAINT ck_sale_quantity_positive CHECK (quantity > 0),
  CONSTRAINT fk_saleline_sale FOREIGN KEY (sale_id) REFERENCES operations_sale (id) ON DELETE RESTRICT,
  CONSTRAINT fk_saleline_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_auditevent (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  actor_id BIGINT NOT NULL,
  action VARCHAR(80) NOT NULL,
  object_type VARCHAR(100) NOT NULL,
  object_id VARCHAR(64) NOT NULL,
  metadata JSON NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_audit_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_id) REFERENCES auth_user (id) ON DELETE RESTRICT,
  INDEX idx_audit_org_created (organization_id, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stockadjustment (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  reference VARCHAR(64) NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  requested_by_id BIGINT NOT NULL,
  reviewed_by_id BIGINT NULL,
  reviewed_at DATETIME(6) NULL,
  review_note TEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_adjustment_org_reference UNIQUE (organization_id, reference),
  CONSTRAINT fk_adj_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_adj_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_adj_req_by FOREIGN KEY (requested_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT,
  CONSTRAINT fk_adj_rev_by FOREIGN KEY (reviewed_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_stockadjustmentline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  adjustment_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity_delta DECIMAL(16, 3) NOT NULL,
  CONSTRAINT uq_adjustment_product UNIQUE (adjustment_id, product_id),
  CONSTRAINT ck_adjustment_delta_nonzero CHECK (quantity_delta <> 0),
  CONSTRAINT fk_adjline_adj FOREIGN KEY (adjustment_id) REFERENCES operations_stockadjustment (id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjline_product FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_openingstockimport (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT NOT NULL,
  location_id BIGINT NOT NULL,
  reference VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  imported_by_id BIGINT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT uq_opening_import_idempotency UNIQUE (organization_id, idempotency_key),
  CONSTRAINT uq_opening_import_reference UNIQUE (organization_id, reference),
  CONSTRAINT fk_openimp_org FOREIGN KEY (organization_id) REFERENCES operations_organization (id) ON DELETE RESTRICT,
  CONSTRAINT fk_openimp_location FOREIGN KEY (location_id) REFERENCES operations_location (id) ON DELETE RESTRICT,
  CONSTRAINT fk_openimp_user FOREIGN KEY (imported_by_id) REFERENCES auth_user (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_openingstockimportline (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  stock_import_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity DECIMAL(16, 3) NOT NULL,
  movement_id BIGINT NOT NULL,
  CONSTRAINT uq_opening_import_product UNIQUE (stock_import_id, product_id),
  CONSTRAINT uq_opening_import_movement UNIQUE (movement_id),
  CONSTRAINT ck_opening_import_qty_positive CHECK (quantity > 0),
  CONSTRAINT fk_openimpline_imp FOREIGN KEY (stock_import_id) REFERENCES operations_openingstockimport (id) ON DELETE RESTRICT,
  CONSTRAINT fk_openimpline_prod FOREIGN KEY (product_id) REFERENCES operations_product (id) ON DELETE RESTRICT,
  CONSTRAINT fk_openimpline_mov FOREIGN KEY (movement_id) REFERENCES operations_stockmovement (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
