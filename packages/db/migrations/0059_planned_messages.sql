CREATE TYPE "public"."planned_status" AS ENUM('planned', 'sending', 'failed');--> statement-breakpoint
CREATE TABLE "planned_message" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"only_if_silent" boolean DEFAULT false NOT NULL,
	"type" text NOT NULL,
	"content" jsonb NOT NULL,
	"attachment_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"reply_to_message_id" text,
	"status" "planned_status" DEFAULT 'planned' NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "planned_message" ADD CONSTRAINT "planned_message_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_message" ADD CONSTRAINT "planned_message_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_message" ADD CONSTRAINT "planned_message_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "planned_message_conversation_idx" ON "planned_message" USING btree ("conversation_id","send_at");--> statement-breakpoint
CREATE INDEX "planned_message_due_idx" ON "planned_message" USING btree ("send_at") WHERE "planned_message"."status" <> 'failed';