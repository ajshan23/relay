ALTER TABLE "call" ADD COLUMN "answer_sdp" text;--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "placed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_placed_by_user_id_user_id_fk" FOREIGN KEY ("placed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;