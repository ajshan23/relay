ALTER TABLE "message_template" ADD COLUMN "purpose_from" text;--> statement-breakpoint
ALTER TABLE "message_template" ADD COLUMN "purpose_changed_at" timestamp;--> statement-breakpoint
ALTER TABLE "message_template" ADD COLUMN "purpose_next" text;--> statement-breakpoint
ALTER TABLE "message_template" ADD COLUMN "purpose_next_at" timestamp;--> statement-breakpoint
ALTER TABLE "message_template" ADD COLUMN "purpose_seen_at" timestamp;--> statement-breakpoint
-- Templates WhatsApp already moved: its messages are kept for 30 days, so say what happened and when.
UPDATE "message_template" t
SET "purpose_from" = m.was, "purpose_changed_at" = m.at
FROM (
  SELECT DISTINCT ON (tc.template_id)
    tc.template_id,
    CASE c.change->'value'->>'previous_category' WHEN 'UTILITY' THEN 'updates' WHEN 'MARKETING' THEN 'marketing' END AS was,
    CASE c.change->'value'->>'new_category' WHEN 'UTILITY' THEN 'updates' WHEN 'MARKETING' THEN 'marketing' END AS now,
    w.received_at AS at
  FROM "webhook_event" w
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(w.payload->'entry') = 'array' THEN w.payload->'entry' ELSE '[]'::jsonb END) AS e(entry)
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(e.entry->'changes') = 'array' THEN e.entry->'changes' ELSE '[]'::jsonb END) AS c(change)
  JOIN "template_channel" tc ON tc.external_id = c.change->'value'->>'message_template_id'
  WHERE w.object = 'whatsapp_business_account'
    AND c.change->>'field' = 'template_category_update'
    AND c.change->'value'->>'previous_category' IS NOT NULL
  ORDER BY tc.template_id, w.received_at DESC
) m
WHERE t.id = m.template_id AND m.was IS NOT NULL AND m.now = t.purpose AND m.was <> t.purpose;
