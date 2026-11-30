CREATE TABLE `directory_groups` (
	`schoolId` text NOT NULL,
	`groupId` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`schoolId`, `groupId`),
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `group_links` (
	`schoolId` text NOT NULL,
	`groupId` text NOT NULL,
	`teamId` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`schoolId`, `groupId`),
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`teamId`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `group_members` (
	`schoolId` text NOT NULL,
	`groupId` text NOT NULL,
	`userId` text NOT NULL,
	`source` text NOT NULL,
	`confirmedAt` integer NOT NULL,
	PRIMARY KEY(`schoolId`, `groupId`, `userId`, `source`),
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `group_members_user` ON `group_members` (`userId`);--> statement-breakpoint
CREATE TABLE `school_secrets` (
	`id` text PRIMARY KEY NOT NULL,
	`schoolId` text NOT NULL,
	`envelope` text NOT NULL,
	`last4` text NOT NULL,
	`expiresAt` text,
	`addedAt` integer NOT NULL,
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `school_secrets_school` ON `school_secrets` (`schoolId`);--> statement-breakpoint
CREATE TABLE `schools` (
	`id` text PRIMARY KEY NOT NULL,
	`host` text NOT NULL,
	`name` text NOT NULL,
	`tenantId` text NOT NULL,
	`clientId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `schools_host_unique` ON `schools` (`host`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`hash` text PRIMARY KEY NOT NULL,
	`schoolId` text NOT NULL,
	`userId` text NOT NULL,
	`expiresAt` integer NOT NULL,
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`userId`);--> statement-breakpoint
CREATE TABLE `setup_links` (
	`hash` text PRIMARY KEY NOT NULL,
	`schoolId` text NOT NULL,
	`email` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`usedBy` text,
	FOREIGN KEY (`schoolId`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `memberships` ADD `source` text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `schoolId` text;--> statement-breakpoint
ALTER TABLE `users` ADD `schoolId` text;--> statement-breakpoint
ALTER TABLE `users` ADD `name` text;