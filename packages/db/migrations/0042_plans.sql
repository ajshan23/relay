CREATE TABLE "ai_credit_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"delta" integer NOT NULL,
	"kind" text NOT NULL,
	"month" text,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_plan" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"plan" text DEFAULT 'trial' NOT NULL,
	"billing_period" text DEFAULT 'm' NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"trial_ends_at" timestamp,
	"paid_until" timestamp,
	"extras" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"updated_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_credit_ledger" ADD CONSTRAINT "ai_credit_ledger_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_plan" ADD CONSTRAINT "organization_plan_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_credit_ledger_org_idx" ON "ai_credit_ledger" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_credit_ledger_overage_uidx" ON "ai_credit_ledger" USING btree ("organization_id","month") WHERE "ai_credit_ledger"."kind" = 'overage';--> statement-breakpoint
-- Businesses that exist before plans start on Growth, complimentary (no end), until the admin sets a plan.
INSERT INTO "organization_plan" ("organization_id", "plan", "note")
SELECT "id", 'growth', 'Existing business when plans started (complimentary)' FROM "organization"
ON CONFLICT ("organization_id") DO NOTHING;--> statement-breakpoint
-- Growth's storage: 25 GB.
UPDATE "storage_usage" SET "limit_bytes" = 25 * 1024::bigint * 1024 * 1024 WHERE "limit_bytes" IS NULL;
