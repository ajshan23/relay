import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { organization, user } from "./auth";
import { branch } from "./branches";
import { channelAccount } from "./channels";

/**
 * A developer key for one WhatsApp number (Settings → Developers). Apps send through Relay's
 * Meta-compatible API with it instead of a Meta token: same paths and bodies, Relay adds the number's
 * own token, so Meta bills the business's own account. The key itself is shown once and only its
 * sha256 is kept.
 */
export const apiKey = pgTable(
  "api_key",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** The number's branch, so chats the key starts land in the right inbox. */
    branchId: text("branch_id")
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    /** The one number this key may send from. Disconnecting the number deletes its keys. */
    channelAccountId: text("channel_account_id")
      .notNull()
      .references(() => channelAccount.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The first characters of the key ("rly_live_ab12"), so people can tell keys apart. */
    prefix: text("prefix").notNull(),
    /** sha256 of the whole key, hex. */
    hash: text("hash").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    lastUsedAt: timestamp("last_used_at"),
    /** Set when revoked: the key stops working at once and the row stays for the record. */
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("api_key_hash_uidx").on(t.hash),
    index("api_key_org_idx").on(t.organizationId, t.createdAt),
    index("api_key_channel_idx").on(t.channelAccountId).where(sql`${t.revokedAt} is null`),
  ],
);
