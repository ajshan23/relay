import { createHash, createVerify } from "node:crypto";

/*
 * Amazon SNS delivers SES news (received emails, delivery events) to our webhook. Every SNS message is
 * signed with a certificate SNS publishes; we check the signature before trusting anything in it.
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 *
 * The same message reaches Relay two ways: over HTTPS (the webhook, instant) and through an SQS queue
 * the worker reads (kept for days, so nothing is lost while the API is down). Both check it with
 * checkSnsMessage and store it under sesWebhookRecord's dedupe key, so whichever copy comes second is
 * a no-op.
 */

export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: "1" | "2";
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

const CERT_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Only SNS's own certificate addresses are fetched. */
export function isSnsCertUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && CERT_HOST.test(u.hostname) && u.pathname.endsWith(".pem");
  } catch {
    return false;
  }
}

/** A SubscribeURL we may call: SNS's own API, over https. */
export function isSnsSubscribeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && CERT_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

export function snsStringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? [
          "Message",
          "MessageId",
          ...(m.Subject !== undefined ? ["Subject"] : []),
          "Timestamp",
          "TopicArn",
          "Type",
        ]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((k) => `${k}\n${(m as Record<string, unknown>)[k] ?? ""}\n`).join("");
}

const certs = new Map<string, { pem: string; until: number }>();

async function cert(url: string, fetcher: typeof fetch): Promise<string> {
  const hit = certs.get(url);
  if (hit && hit.until > Date.now()) return hit.pem;
  const res = await fetcher(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`SNS certificate fetch failed (${res.status})`);
  const pem = await res.text();
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error("SNS certificate is not a certificate");
  certs.set(url, { pem, until: Date.now() + 24 * 60 * 60_000 });
  return pem;
}

export function isSnsMessage(v: unknown): v is SnsMessage {
  const m = v as Partial<SnsMessage> | null;
  return (
    !!m &&
    typeof m.Type === "string" &&
    typeof m.MessageId === "string" &&
    typeof m.TopicArn === "string" &&
    typeof m.Signature === "string" &&
    typeof m.SigningCertURL === "string"
  );
}

/** True when the message really comes from SNS. Throws only when the certificate can't be fetched. */
export async function verifySnsMessage(m: SnsMessage, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (m.SignatureVersion !== "1" && m.SignatureVersion !== "2") return false;
  if (!isSnsCertUrl(m.SigningCertURL)) return false;
  const pem = await cert(m.SigningCertURL, fetcher);
  const verifier = createVerify(m.SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1");
  verifier.update(snsStringToSign(m), "utf8");
  try {
    return verifier.verify(pem, m.Signature, "base64");
  } catch {
    return false;
  }
}

export type SnsCheck =
  | {
      ok: true;
      message: SnsMessage;
      /** The SES notification inside a Notification; null for other types or a body that isn't JSON. */
      payload: Record<string, unknown> | null;
    }
  | { ok: false; status: 400 | 401 | 403; reason: string };

/**
 * Checks a message that claims to come from SNS: its shape, its topic (when `topics` is not empty) and
 * its signature. Throws only when SNS's certificate can't be fetched (try again later).
 */
export async function checkSnsMessage(
  body: unknown,
  topics: string[],
  verify: (m: SnsMessage) => Promise<boolean> = verifySnsMessage,
): Promise<SnsCheck> {
  if (!isSnsMessage(body)) return { ok: false, status: 400, reason: "Not an SNS message" };
  if (topics.length && !topics.includes(body.TopicArn))
    return { ok: false, status: 403, reason: "Unknown topic" };
  if (!(await verify(body))) return { ok: false, status: 401, reason: "Invalid signature" };
  let payload: Record<string, unknown> | null = null;
  if (body.Type === "Notification") {
    try {
      const parsed = JSON.parse(body.Message) as unknown;
      // A test message typed in the SNS console is plain text: nothing to store.
      if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
    } catch {}
  }
  return { ok: true, message: body, payload };
}

/** The topics a deployment accepts, from SES_SNS_TOPIC_ARNS (comma-separated; empty: any that signs). */
export function snsTopics(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * How an SES notification is stored (webhook_event.object and dedupeKey). The key comes from SNS's own
 * message id, which is the same on every copy SNS delivers, by HTTPS or by SQS.
 */
export function sesWebhookRecord(payload: Record<string, unknown>, snsMessageId: string) {
  const object =
    payload.notificationType === "Received"
      ? "received"
      : typeof payload.eventType === "string"
        ? `event:${payload.eventType}`
        : String(payload.notificationType ?? "other");
  return { object, dedupeKey: createHash("sha256").update(snsMessageId).digest("hex") };
}
