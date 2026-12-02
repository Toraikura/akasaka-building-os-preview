CREATE TABLE `cloud_assets` (`id` text PRIMARY KEY NOT NULL, `title` text NOT NULL, `category` text NOT NULL, `original_name` text NOT NULL, `original_size` integer NOT NULL, `created_at` text NOT NULL, `metadata` text NOT NULL, `source_version` text NOT NULL);
--> statement-breakpoint
CREATE INDEX `cloud_assets_created` ON `cloud_assets` (`created_at`);
--> statement-breakpoint
CREATE TABLE `asset_staff` (`id` text PRIMARY KEY NOT NULL, `username` text NOT NULL, `display_name` text NOT NULL, `pin_hash` text NOT NULL, `active` integer NOT NULL DEFAULT 1, `role` text NOT NULL DEFAULT 'staff');
--> statement-breakpoint
CREATE TABLE `asset_sessions` (`token_hash` text PRIMARY KEY NOT NULL, `staff_id` text NOT NULL, `account_hash` text NOT NULL, `expires_at` integer NOT NULL);
--> statement-breakpoint
CREATE TABLE `asset_attempts` (`id` text PRIMARY KEY NOT NULL, `ip_hash` text NOT NULL, `attempted_at` integer NOT NULL);
--> statement-breakpoint
CREATE INDEX `asset_attempts_time` ON `asset_attempts` (`attempted_at`);
