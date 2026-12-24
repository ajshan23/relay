ALTER TYPE "public"."ai_agent_status" ADD VALUE 'testing';--> statement-breakpoint
CREATE TABLE "agent_tester" (
	"agent_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"conversation_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_tester_agent_id_contact_id_pk" PRIMARY KEY("agent_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "after_hours" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "test_code" text;--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "test_code_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_tester" ADD CONSTRAINT "agent_tester_agent_id_ai_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tester" ADD CONSTRAINT "agent_tester_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tester" ADD CONSTRAINT "agent_tester_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_tester_contact_idx" ON "agent_tester" USING btree ("contact_id");--> statement-breakpoint
-- Businesses whose agent has been answering customers since before this was noted: not their first day.
INSERT INTO "start_milestone" ("organization_id", "step", "at")
SELECT "organization_id", 'first_customer', min("created_at") FROM "ai_usage" WHERE "kind" = 'reply' GROUP BY 1
ON CONFLICT DO NOTHING;
