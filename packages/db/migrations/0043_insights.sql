ALTER TABLE "conversation" ADD COLUMN "closed_at" timestamp;--> statement-breakpoint
CREATE INDEX "call_branch_ringing_idx" ON "call" USING btree ("branch_id","ringing_at");--> statement-breakpoint
CREATE INDEX "message_org_sent_idx" ON "message" USING btree ("organization_id","sent_at");--> statement-breakpoint
-- Chats closed before this change: their last update is the best guess for when.
UPDATE "conversation" SET "closed_at" = "updated_at" WHERE "status" = 'closed' AND "closed_at" IS NULL;
--> statement-breakpoint
-- Every path that closes or reopens a chat (inbox, AI agent, automations, broadcasts, WhatsApp) keeps
-- closed_at right without remembering to: set when it closes, cleared when it opens again.
CREATE OR REPLACE FUNCTION conversation_closed_at() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'closed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'closed') THEN
    NEW.closed_at := now() AT TIME ZONE 'utc';
  ELSIF NEW.status = 'open' THEN
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER conversation_closed_at BEFORE INSERT OR UPDATE OF status ON "conversation"
  FOR EACH ROW EXECUTE FUNCTION conversation_closed_at();
