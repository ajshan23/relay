CREATE TABLE "chat_lesson" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"chats" integer NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"agent_answer" text,
	"status" text DEFAULT 'new' NOT NULL,
	"source_id" text,
	"decided_by_user_id" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_lesson_run" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"agent_id" text,
	"status" "learn_status" DEFAULT 'queued' NOT NULL,
	"chats" integer DEFAULT 0 NOT NULL,
	"questions" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "chat_lesson" ADD CONSTRAINT "chat_lesson_run_id_chat_lesson_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."chat_lesson_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson" ADD CONSTRAINT "chat_lesson_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson" ADD CONSTRAINT "chat_lesson_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson" ADD CONSTRAINT "chat_lesson_source_id_knowledge_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_source"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson" ADD CONSTRAINT "chat_lesson_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson_run" ADD CONSTRAINT "chat_lesson_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson_run" ADD CONSTRAINT "chat_lesson_run_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson_run" ADD CONSTRAINT "chat_lesson_run_agent_id_ai_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."ai_agent"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_lesson_run" ADD CONSTRAINT "chat_lesson_run_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_lesson_branch_idx" ON "chat_lesson" USING btree ("organization_id","branch_id","status");--> statement-breakpoint
CREATE INDEX "chat_lesson_run_branch_idx" ON "chat_lesson_run" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_lesson_run_org_idx" ON "chat_lesson_run" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_lesson_run_active_uidx" ON "chat_lesson_run" USING btree ("branch_id") WHERE "chat_lesson_run"."status" in ('queued', 'reading', 'thinking');