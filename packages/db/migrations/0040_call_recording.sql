ALTER TYPE "public"."ai_usage_kind" ADD VALUE 'summary';--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "recording_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "transcript" jsonb;--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "summary" jsonb;