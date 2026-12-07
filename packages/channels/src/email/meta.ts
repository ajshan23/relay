/** What Relay keeps about an email channel (channel_account.provider_meta). Nothing here is secret. */
export type EmailProviderMeta = {
  /** The channel's own address on the inbound domain; also its external id. */
  inboundAddress: string;
  /** The business's address replies go out from, once its domain passes the DKIM check. */
  fromAddress?: string | null;
  /** The name people see on emails ("Lumen Clinics Support"). */
  fromName?: string | null;
  domainStatus?: "pending" | "verified" | "failed" | "not_started" | null;
  domainRecords?: { type: "CNAME" | "MX" | "TXT"; name: string; value: string }[];
  domainCheckedAt?: string | null;
  /**
   * Not stored: the API adds it for the settings screen. Where the business points its domain's MX to
   * receive at fromAddress directly instead of forwarding (inbound-smtp.<region>.amazonaws.com).
   */
  receiveMx?: string | null;
  /** Added under every reply written in the inbox (plain text, line breaks kept). */
  signature?: string | null;
  /** The first email that arrived: forwarding works. */
  firstReceivedAt?: string | null;
};

/** The address an email from this channel goes out from right now. */
export function emailSender(meta: Partial<EmailProviderMeta>, externalId: string): string {
  return meta.domainStatus === "verified" && meta.fromAddress ? meta.fromAddress : externalId;
}
