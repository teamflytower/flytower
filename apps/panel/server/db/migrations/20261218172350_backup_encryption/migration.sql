ALTER TABLE `backup_targets` ADD `encrypt` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `backups` ADD `offsite_encrypted` integer DEFAULT false NOT NULL;