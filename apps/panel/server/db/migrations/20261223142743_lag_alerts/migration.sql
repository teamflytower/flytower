ALTER TABLE `metrics` ADD `mspt_p95` real;--> statement-breakpoint
ALTER TABLE `metrics` ADD `mspt_p99` real;--> statement-breakpoint
ALTER TABLE `metrics` ADD `heap_mb` integer;--> statement-breakpoint
ALTER TABLE `metrics` ADD `heap_max_mb` integer;--> statement-breakpoint
ALTER TABLE `metrics` ADD `gc_pauses` integer;--> statement-breakpoint
ALTER TABLE `metrics` ADD `gc_ms` real;--> statement-breakpoint
ALTER TABLE `servers` ADD `lag_alerts` text;--> statement-breakpoint
-- Channels that already hear when a server stops responding hear about lag too, as new ones do.
UPDATE `notify_channels` SET `events` = (
	SELECT json_group_array(`value`) FROM (
		SELECT `value` FROM json_each(`notify_channels`.`events`)
		UNION SELECT 'server.lagging'
		UNION SELECT 'server.lag_spike'
	)
) WHERE EXISTS (
	SELECT 1 FROM json_each(`notify_channels`.`events`) WHERE `value` = 'server.unresponsive'
);--> statement-breakpoint
UPDATE `user_notify_channels` SET `events` = (
	SELECT json_group_array(`value`) FROM (
		SELECT `value` FROM json_each(`user_notify_channels`.`events`)
		UNION SELECT 'server.lagging'
		UNION SELECT 'server.lag_spike'
	)
) WHERE EXISTS (
	SELECT 1 FROM json_each(`user_notify_channels`.`events`) WHERE `value` = 'server.unresponsive'
);
