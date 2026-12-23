CREATE TYPE "public"."learn_status" AS ENUM('queued', 'reading', 'thinking', 'ready', 'failed');--> statement-breakpoint
ALTER TYPE "public"."ai_usage_kind" ADD VALUE 'learn';--> statement-breakpoint
CREATE TABLE "learn_run" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"agent_id" text,
	"kind" text NOT NULL,
	"url" text,
	"status" "learn_status" DEFAULT 'queued' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"facts" jsonb,
	"facts_text" text,
	"error_code" text,
	"error" text,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "start_milestone" (
	"organization_id" text NOT NULL,
	"step" text NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "start_milestone_organization_id_step_pk" PRIMARY KEY("organization_id","step")
);
--> statement-breakpoint
ALTER TABLE "learn_run" ADD CONSTRAINT "learn_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learn_run" ADD CONSTRAINT "learn_run_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learn_run" ADD CONSTRAINT "learn_run_agent_id_ai_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agent"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learn_run" ADD CONSTRAINT "learn_run_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "start_milestone" ADD CONSTRAINT "start_milestone_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learn_run_branch_idx" ON "learn_run" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "learn_run_org_idx" ON "learn_run" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learn_run_active_uidx" ON "learn_run" USING btree ("branch_id") WHERE "learn_run"."status" in ('queued', 'reading', 'thinking');