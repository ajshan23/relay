import { type createDb, sql } from "@relay/db";
import { reportProblem } from "@relay/errors";

/*
 * The facts about each chat's messages that the inbox counts by (unread, who wrote last, hand-overs) are
 * kept on the conversation by database triggers. This works them out again from the messages for every
 * chat that changed lately, and puts right any that differ. None should: a count above zero is a bug.
 */

type Db = ReturnType<typeof createDb>["db"];
const CHUNK = 500;

export function createChatStateCheck({ db }: { db: Db }) {
  return async (hours = 3) => {
    let after = "";
    let checked = 0;
    let repaired = 0;
    for (;;) {
      const rows = await db.execute<{ id: string }>(sql`
        select id from conversation
        where updated_at > (now() at time zone 'utc') - make_interval(hours => ${hours}::int) and id > ${after}
        order by id limit ${CHUNK}`);
      const last = rows.at(-1)?.id;
      if (!last) break;
      const [done] = await db.execute<{ n: number }>(sql`
        select refresh_chat_state(array(select jsonb_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::jsonb))) as n`);
      checked += rows.length;
      repaired += done?.n ?? 0;
      after = last;
      if (rows.length < CHUNK) break;
    }
    if (repaired)
      reportProblem(`${repaired} of ${checked} chats had wrong counts and are repaired`, {
        area: "chat counts",
      });
    return { checked, repaired };
  };
}
