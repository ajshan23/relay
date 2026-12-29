import { sql } from "drizzle-orm";
import { contact } from "./schema/messaging";

/** contact.source of someone who wrote on a business's website. */
export const WEBSITE_VISITOR = "website";

/**
 * Leaves out website visitors when a phone number or an email address is used to find out who someone is.
 * They typed theirs in a form anybody can fill in: joining the number's real owner to that contact would
 * let the visitor's chat reach the owner's bookings and details.
 */
export const detailsAreTheirs = sql`${contact.source} <> ${WEBSITE_VISITOR}`;
