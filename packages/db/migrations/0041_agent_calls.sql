CREATE TYPE "public"."ai_agent_answer_calls" AS ENUM('off', 'always', 'no_answer');--> statement-breakpoint
ALTER TYPE "public"."ai_usage_kind" ADD VALUE 'realtime';--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "answer_calls" "ai_agent_answer_calls" DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "call_voice" text DEFAULT 'marin' NOT NULL;--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "answered_by_agent_id" text;