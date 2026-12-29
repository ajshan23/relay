import type { TemplatePurpose } from "@relay/core/templates";
import { and, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "./executor";
import { templateChannel as C, messageTemplate as T } from "./schema/templates";

/**
 * The channel decides what a template counts as: WhatsApp approves a "utility" one as marketing when it
 * reads like an offer, or moves it later. Relay follows, because the purpose decides who a broadcast may
 * reach (people who opted out of marketing) and an edit has to carry the category WhatsApp has.
 *
 * With copies on several business accounts, marketing on one of them counts for the template. Code
 * (login) templates have wording of their own, so they never change into or out of another kind.
 * What it was and when it moved are kept, so people can be told. Returns the templates that changed.
 */
export async function followChannelPurpose(
  db: DbOrTx,
  externalId: string,
  purpose: TemplatePurpose | null | undefined,
): Promise<{ templateId: string; organizationId: string }[]> {
  if (!purpose || purpose === "login") return [];
  const other = alias(C, "other_copy");
  return db
    .update(T)
    .set({
      purpose,
      purposeFrom: sql`${T.purpose}`,
      purposeChangedAt: new Date(),
      purposeNext: null,
      purposeNextAt: null,
      purposeSeenAt: null,
    })
    .where(
      and(
        inArray(T.id, db.select({ id: C.templateId }).from(C).where(eq(C.externalId, externalId))),
        ne(T.purpose, "login"),
        ne(T.purpose, purpose),
        purpose === "updates"
          ? notExists(
              db
                .select({ one: sql`1` })
                .from(other)
                .where(
                  and(
                    eq(other.templateId, T.id),
                    ne(other.externalId, externalId),
                    inArray(other.status, ["ready", "paused"]),
                  ),
                ),
            )
          : undefined,
      ),
    )
    .returning({ templateId: T.id, organizationId: T.organizationId });
}

/**
 * The channel says it will move a template to another category (WhatsApp: a day ahead). Nothing changes
 * yet; it's kept so people hear about it in time. Returns the templates this is news for.
 */
export async function planChannelPurpose(
  db: DbOrTx,
  externalId: string,
  next: { purpose: TemplatePurpose; at: Date | null },
): Promise<{ templateId: string; organizationId: string }[]> {
  return db
    .update(T)
    .set({ purposeNext: next.purpose, purposeNextAt: next.at, purposeSeenAt: null })
    .where(
      and(
        inArray(T.id, db.select({ id: C.templateId }).from(C).where(eq(C.externalId, externalId))),
        ne(T.purpose, next.purpose),
        // The same notice again (webhooks can come twice) isn't news.
        or(
          isNull(T.purposeNext),
          ne(T.purposeNext, next.purpose),
          sql`${T.purposeNextAt} is distinct from ${next.at?.toISOString() ?? null}::timestamp`,
        ),
      ),
    )
    .returning({ templateId: T.id, organizationId: T.organizationId });
}
