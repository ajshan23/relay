CREATE TABLE "calendar_meeting" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"google_event_id" text NOT NULL,
	"status" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"meet_url" text,
	"guests" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"organizer_email" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calendar_connection" ADD COLUMN "sync_token" text;--> statement-breakpoint
ALTER TABLE "calendar_connection" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_connection" ADD COLUMN "watch_channel_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connection" ADD COLUMN "watch_resource_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connection" ADD COLUMN "watch_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_meeting" ADD CONSTRAINT "calendar_meeting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_meeting" ADD CONSTRAINT "calendar_meeting_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_meeting" ADD CONSTRAINT "calendar_meeting_connection_id_calendar_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."calendar_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_meeting_event_uidx" ON "calendar_meeting" USING btree ("connection_id","google_event_id");--> statement-breakpoint
CREATE INDEX "calendar_meeting_branch_starts_idx" ON "calendar_meeting" USING btree ("branch_id","starts_at");