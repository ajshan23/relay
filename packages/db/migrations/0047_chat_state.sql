ALTER TABLE "conversation" ADD COLUMN "unread_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "last_real" text;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "last_real_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "team_replied_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "handoff_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "handoff_reason" text;--> statement-breakpoint
-- What one message means for its chat. One place, used by the triggers and by the repair below.
CREATE FUNCTION chat_message_facts(m message) RETURNS TABLE (is_real boolean, is_unread boolean, is_team boolean, is_handoff boolean, reason text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT
    m.type NOT IN ('note', 'reaction') AND coalesce(m.content ->> 'via', '') <> 'phone_app_history',
    m.direction = 'inbound' AND m.type <> 'reaction' AND coalesce(m.content ->> 'via', '') <> 'phone_app_history',
    m.direction = 'outbound' AND m.sender_type = 'user' AND m.type <> 'note',
    h.yes,
    CASE WHEN h.yes THEN coalesce(m.content -> 'handoff' ->> 'reason',
      substring(m.content ->> 'text' from E' handed this (?:chat|call) over: ([^\n]*?)\\.?(?:\n|$)')) END
  FROM (SELECT m.type = 'note' AND m.sender_type = 'ai_agent'
    AND ((m.content -> 'handoff') IS NOT NULL
      OR coalesce(m.content ->> 'text', '') ~ ' handed this (chat|call) over:') AS yes) h
$$;
--> statement-breakpoint
-- Works the chats' facts out again from all their messages. Returns how many were different.
CREATE FUNCTION refresh_chat_state(ids text[]) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE changed integer;
BEGIN
  -- Locked first: a message saved at this very moment is then either seen below or added after.
  PERFORM 1 FROM conversation WHERE id = ANY(ids) ORDER BY id FOR NO KEY UPDATE;
  WITH facts AS (
    SELECT c.id,
      max(m.sent_at) FILTER (WHERE f.is_unread) AS unread_at,
      (array_agg(m.direction::text || ':' || m.sender_type::text ORDER BY m.sent_at DESC, m.id DESC) FILTER (WHERE f.is_real))[1] AS last_real,
      max(m.sent_at) FILTER (WHERE f.is_real) AS last_real_at,
      max(m.sent_at) FILTER (WHERE f.is_team) AS team_replied_at,
      max(m.sent_at) FILTER (WHERE f.is_handoff) AS handoff_at,
      (array_agg(f.reason ORDER BY m.sent_at DESC, m.id DESC) FILTER (WHERE f.is_handoff))[1] AS handoff_reason
    FROM conversation c
    LEFT JOIN message m ON m.conversation_id = c.id
    LEFT JOIN LATERAL chat_message_facts(m) f ON true
    WHERE c.id = ANY(ids)
    GROUP BY c.id
  )
  UPDATE conversation c SET unread_at = f.unread_at, last_real = f.last_real, last_real_at = f.last_real_at,
    team_replied_at = f.team_replied_at, handoff_at = f.handoff_at, handoff_reason = f.handoff_reason
  FROM facts f
  WHERE c.id = f.id AND (c.unread_at, c.last_real, c.last_real_at, c.team_replied_at, c.handoff_at, c.handoff_reason)
    IS DISTINCT FROM (f.unread_at, f.last_real, f.last_real_at, f.team_replied_at, f.handoff_at, f.handoff_reason);
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END $$;
--> statement-breakpoint
-- New messages only ever move the facts forward, once per statement however many rows it adds.
CREATE FUNCTION message_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Always in the same order, so two broadcasts to the same people never wait for each other.
  PERFORM 1 FROM conversation WHERE id IN (SELECT conversation_id FROM added) ORDER BY id FOR NO KEY UPDATE;
  UPDATE conversation c SET
    unread_at = greatest(c.unread_at, x.unread_at),
    last_real = CASE WHEN x.last_real_at >= coalesce(c.last_real_at, '-infinity') THEN x.last_real ELSE c.last_real END,
    last_real_at = greatest(c.last_real_at, x.last_real_at),
    team_replied_at = greatest(c.team_replied_at, x.team_replied_at),
    handoff_reason = CASE WHEN x.handoff_at >= coalesce(c.handoff_at, '-infinity') THEN x.handoff_reason ELSE c.handoff_reason END,
    handoff_at = greatest(c.handoff_at, x.handoff_at)
  FROM (
    SELECT m.conversation_id,
      max(m.sent_at) FILTER (WHERE f.is_unread) AS unread_at,
      (array_agg(m.direction::text || ':' || m.sender_type::text ORDER BY m.sent_at DESC, m.id DESC) FILTER (WHERE f.is_real))[1] AS last_real,
      max(m.sent_at) FILTER (WHERE f.is_real) AS last_real_at,
      max(m.sent_at) FILTER (WHERE f.is_team) AS team_replied_at,
      max(m.sent_at) FILTER (WHERE f.is_handoff) AS handoff_at,
      (array_agg(f.reason ORDER BY m.sent_at DESC, m.id DESC) FILTER (WHERE f.is_handoff))[1] AS handoff_reason
    FROM added m CROSS JOIN LATERAL chat_message_facts(m) f
    GROUP BY m.conversation_id
  ) x
  WHERE c.id = x.conversation_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION message_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refresh_chat_state(ARRAY(SELECT DISTINCT conversation_id FROM removed));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION message_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refresh_chat_state(ARRAY[OLD.conversation_id, NEW.conversation_id]);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER message_added AFTER INSERT ON message REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION message_added();
--> statement-breakpoint
CREATE TRIGGER message_removed AFTER DELETE ON message REFERENCING OLD TABLE AS removed
  FOR EACH STATEMENT EXECUTE FUNCTION message_removed();
--> statement-breakpoint
-- Status changes (every tick) don't touch any of this and don't fire it.
CREATE TRIGGER message_moved AFTER UPDATE OF conversation_id, type, direction, sender_type, sent_at ON message
  FOR EACH ROW WHEN ((OLD.conversation_id, OLD.type, OLD.direction, OLD.sender_type, OLD.sent_at)
    IS DISTINCT FROM (NEW.conversation_id, NEW.type, NEW.direction, NEW.sender_type, NEW.sent_at))
  EXECUTE FUNCTION message_moved();
--> statement-breakpoint
SELECT refresh_chat_state(ARRAY(SELECT id FROM conversation));
