CREATE TABLE "message_star" (
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_star" ADD CONSTRAINT "message_star_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_star" ADD CONSTRAINT "message_star_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_star_uidx" ON "message_star" USING btree ("user_id","message_id");--> statement-breakpoint
CREATE INDEX "message_star_message_idx" ON "message_star" USING btree ("message_id");