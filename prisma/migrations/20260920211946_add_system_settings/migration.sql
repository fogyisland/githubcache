-- CreateTable
CREATE TABLE `system_settings` (
    `key` VARCHAR(64) PRIMARY KEY,
    `value` TEXT NOT NULL,
    `updated_at` DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- SeedContext: M38 fresh-install seed
-- site_name is seeded with the same default the M38 fallback chain
-- uses (DB -> env SITE_NAME -> hardcoded "GitHub Metadata Cache").
-- site_url is NEVER seeded — operators must set it explicitly via the
-- new /admin/system-settings page.
INSERT INTO `system_settings` (`key`, `value`) VALUES
  ('site_name', 'GitHub Metadata Cache')
ON DUPLICATE KEY UPDATE value = value;