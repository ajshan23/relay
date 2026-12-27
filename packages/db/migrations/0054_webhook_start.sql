CREATE TABLE "automation_webhook" (
	"automation_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"secret_hash" text NOT NULL,
	"secret" text NOT NULL,
	"header_name" text,
	"header_secret" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"automation_id" text NOT NULL,
	"data" jsonb,
	"event_key" text,
	"result" text NOT NULL,
	"contact_id" text,
	"run_id" text,
	"received_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_webhook" ADD CONSTRAINT "automation_webhook_automation_id_automation_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_webhook" ADD CONSTRAINT "automation_webhook_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_request" ADD CONSTRAINT "webhook_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_request" ADD CONSTRAINT "webhook_request_automation_id_automation_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_webhook_secret_uidx" ON "automation_webhook" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "webhook_request_automation_idx" ON "webhook_request" USING btree ("automation_id","id");--> statement-breakpoint
CREATE INDEX "webhook_request_event_idx" ON "webhook_request" USING btree ("automation_id","event_key");--> statement-breakpoint
CREATE INDEX "webhook_request_data_idx" ON "webhook_request" USING btree ("automation_id","id") WHERE "webhook_request"."data" is not null;