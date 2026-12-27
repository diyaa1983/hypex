-- المنسقين: زيارات العملاء بدون بيع أو طلبات شراء

CREATE TABLE IF NOT EXISTS crm_coordinator (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(40) NOT NULL,
  name_ar VARCHAR(180) NOT NULL,
  phone VARCHAR(40) NULL DEFAULT NULL,
  address_ar VARCHAR(255) NULL DEFAULT NULL,
  notes VARCHAR(500) NULL DEFAULT NULL,
  user_id INT UNSIGNED NULL DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_crm_coordinator_code (code),
  KEY idx_crm_coordinator_user (user_id),
  KEY idx_crm_coordinator_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS crm_customer_coordinator (
  customer_id INT UNSIGNED NOT NULL,
  coordinator_id INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_id, coordinator_id),
  KEY idx_ccc_coord (coordinator_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sal_coord_tour (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  coordinator_id INT UNSIGNED NOT NULL,
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  notes VARCHAR(500) NULL DEFAULT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  posted_at DATETIME NULL DEFAULT NULL,
  posted_by INT UNSIGNED NULL DEFAULT NULL,
  created_by INT UNSIGNED NULL DEFAULT NULL,
  updated_by INT UNSIGNED NULL DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_sal_coord_tour_coord (coordinator_id),
  KEY idx_sal_coord_tour_dates (date_from, date_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sal_coord_tour_line (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tour_id INT UNSIGNED NOT NULL,
  customer_id INT UNSIGNED NOT NULL,
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  weekday TINYINT NOT NULL DEFAULT 0,
  region_id INT UNSIGNED NULL DEFAULT NULL,
  region_address_id INT UNSIGNED NULL DEFAULT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sal_coord_tour_line (tour_id, customer_id, weekday),
  KEY idx_sal_coord_tour_line_cust (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sal_coord_route (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  coordinator_id INT UNSIGNED NOT NULL,
  tour_id INT UNSIGNED NULL DEFAULT NULL,
  route_date DATE NOT NULL,
  notes VARCHAR(255) NULL DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sal_coord_route_day (coordinator_id, route_date),
  KEY idx_sal_coord_route_tour (tour_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sal_coord_route_line (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  route_id INT UNSIGNED NOT NULL,
  customer_id INT UNSIGNED NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  visit_checkin_at DATETIME NULL DEFAULT NULL,
  visit_checkout_at DATETIME NULL DEFAULT NULL,
  checkin_lat DECIMAL(10,7) NULL DEFAULT NULL,
  checkin_lng DECIMAL(10,7) NULL DEFAULT NULL,
  checkout_lat DECIMAL(10,7) NULL DEFAULT NULL,
  checkout_lng DECIMAL(10,7) NULL DEFAULT NULL,
  checkin_method VARCHAR(20) NULL DEFAULT NULL,
  visit_notes VARCHAR(500) NULL DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_sal_coord_route_line_route (route_id, customer_id),
  KEY idx_sal_coord_route_line_visit (visit_checkin_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO sys_group (code, name_ar, description)
VALUES ('COORDINATORS', 'المنسقين', 'حسابات هاتف المنسقين — زيارات بدون بيع');

INSERT IGNORE INTO sys_screen (code, name_ar, screen_type, sort_order) VALUES
('coordinators', 'المنسقين', 'screen', 910),
('coordinator_route', 'جولات المنسقين', 'screen', 920),
('coordinator_tour_map', 'خريطة جولة المنسق', 'screen', 930),
('coordinator_gps_tracker', 'تتبع مواقع المنسقين', 'screen', 940),
('report_coordinator_tours', 'تقرير جولات المنسقين', 'report', 950),
('report_coordinator_visits', 'تقرير زيارات المنسقين', 'report', 960);

INSERT IGNORE INTO sys_group_permission (group_id, screen_id, allowed)
SELECT g.id, s.id, 1
FROM sys_group g
INNER JOIN sys_screen s ON s.code IN (
  'coordinators','coordinator_route','coordinator_tour_map',
  'coordinator_gps_tracker','report_coordinator_tours','report_coordinator_visits'
)
WHERE g.code IN ('ADMINS', 'administrators', 'admin');
