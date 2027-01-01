ALTER TABLE "message" ADD COLUMN "starred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "forwarded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "message_starred_idx" ON "message" USING btree ("organization_id","sent_at") WHERE "message"."starred";