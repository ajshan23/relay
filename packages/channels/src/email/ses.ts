import { randomUUID } from "node:crypto";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  CreateEmailIdentityCommand,
  GetAccountCommand,
  GetEmailIdentityCommand,
  PutEmailIdentityMailFromAttributesCommand,
  SESv2Client,
  SendEmailCommand,
} from "@aws-sdk/client-sesv2";
import { fileStorage } from "@relay/core";
import MailComposer from "nodemailer/lib/mail-composer";
import { GraphError, GraphUncertainError } from "../meta/errors";
import type { RawEmailLocation } from "./parse";

/*
 * Amazon SES for the email channel: sending (raw MIME, so we control threading headers and files),
 * domain checks (DKIM) for the business's own address, and reading received emails from S3.
 *
 * Without AWS keys (local development) nothing reaches AWS: sends are printed and get a made-up id,
 * and received emails are read from Relay's own file storage (the "@local" bucket), which is where the
 * dev "drop an .eml" route puts them.
 */

export type SesConfig = {
  region: string;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
  /** The configuration set whose events (delivery, bounce, complaint, open) go to our SNS topic. */
  configurationSet?: string | null;
  /** The domain every email channel's own address is on, e.g. in.operium.pro. */
  inboundDomain: string;
};

/** Received emails stored by Relay itself (dev route), instead of an S3 bucket SES writes to. */
export const LOCAL_MAIL_BUCKET = "@local";

export type DomainCheck = {
  status: "pending" | "verified" | "failed" | "not_started";
  /** CNAME records the business adds to its DNS (Easy DKIM). */
  records: { type: "CNAME" | "MX" | "TXT"; name: string; value: string }[];
};

export type SesClient = {
  /** False while developing without AWS keys. */
  live: boolean;
  config: SesConfig;
  sendRaw(input: {
    raw: Uint8Array;
    from: string;
    to: string[];
    tags: Record<string, string>;
  }): Promise<{ messageId: string }>;
  readRaw(where: RawEmailLocation): Promise<Uint8Array>;
  /** Starts (or re-reads) the DKIM check for a domain the business sends from. */
  checkDomain(domain: string): Promise<DomainCheck>;
  /** Messages per second SES allows this AWS account (null when unknown). */
  maxSendRate(): Promise<number | null>;
};

export function createSesClient(config: SesConfig): SesClient {
  const live = !!(config.accessKeyId && config.secretAccessKey);
  let ses: SESv2Client | undefined;
  let s3: S3Client | undefined;
  // Always real AWS: the server's AWS_ENDPOINT_URL_S3 points Relay's file storage at Neon, and the AWS
  // SDK would otherwise send these clients there too (the received email is in SES's own S3 bucket).
  const sesClient = () => {
    if (!ses) ses = new SESv2Client({ ...awsClientConfig(config), maxAttempts: 2 });
    return ses;
  };
  const s3Client = () => {
    if (!s3) s3 = new S3Client(awsClientConfig(config));
    return s3;
  };

  return {
    live,
    config,
    async sendRaw({ raw, from, to, tags }) {
      if (!live) {
        console.log(`[email] (no AWS keys, not sent) from ${from} to ${to.join(", ")}, ${raw.length} bytes`);
        return { messageId: `local-${randomUUID()}` };
      }
      try {
        const res = await sesClient().send(
          new SendEmailCommand({
            FromEmailAddress: from,
            Destination: { ToAddresses: to },
            Content: { Raw: { Data: raw } },
            ConfigurationSetName: config.configurationSet || undefined,
            EmailTags: Object.entries(tags).map(([Name, Value]) => ({ Name, Value: tagValue(Value) })),
          }),
        );
        if (!res.MessageId) throw new GraphUncertainError("SES answered without a message id");
        return { messageId: res.MessageId };
      } catch (err) {
        throw sesError(err);
      }
    },
    async readRaw(where) {
      if (where.bucket === LOCAL_MAIL_BUCKET) return fileStorage().get(where.key);
      const res = await s3Client().send(new GetObjectCommand({ Bucket: where.bucket, Key: where.key }));
      if (!res.Body) throw new Error("The received email is missing from S3.");
      return res.Body.transformToByteArray();
    },
    async checkDomain(domain) {
      if (!live)
        return {
          status: "pending",
          records: [
            ...[1, 2, 3].map((n) => ({
              type: "CNAME" as const,
              name: `relaydev${n}._domainkey.${domain}`,
              value: `relaydev${n}.dkim.amazonses.com`,
            })),
            {
              type: "MX" as const,
              name: `bounce.${domain}`,
              value: `10 feedback-smtp.${config.region}.amazonses.com`,
            },
            { type: "TXT" as const, name: `bounce.${domain}`, value: '"v=spf1 include:amazonses.com ~all"' },
          ],
        };
      try {
        let identity = await sesClient()
          .send(new GetEmailIdentityCommand({ EmailIdentity: domain }))
          .catch((err: unknown) => {
            if ((err as { name?: string }).name === "NotFoundException") return null;
            throw err;
          });
        if (!identity) {
          await sesClient().send(new CreateEmailIdentityCommand({ EmailIdentity: domain }));
          // Bounces then come from bounce.<domain>, which keeps SPF and DMARC aligned.
          await sesClient()
            .send(
              new PutEmailIdentityMailFromAttributesCommand({
                EmailIdentity: domain,
                MailFromDomain: `bounce.${domain}`,
                BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
              }),
            )
            .catch(() => undefined);
          identity = await sesClient().send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
        }
        const dkim = identity.DkimAttributes;
        const records: DomainCheck["records"] = (dkim?.Tokens ?? []).map((t) => ({
          type: "CNAME",
          name: `${t}._domainkey.${domain}`,
          value: `${t}.dkim.amazonses.com`,
        }));
        const mailFrom = identity.MailFromAttributes?.MailFromDomain;
        if (mailFrom) {
          records.push({
            type: "MX",
            name: mailFrom,
            value: `10 feedback-smtp.${config.region}.amazonses.com`,
          });
          records.push({ type: "TXT", name: mailFrom, value: '"v=spf1 include:amazonses.com ~all"' });
        }
        const s = dkim?.Status;
        return {
          status:
            s === "SUCCESS"
              ? "verified"
              : s === "FAILED"
                ? "failed"
                : s === "NOT_STARTED"
                  ? "not_started"
                  : "pending",
          records,
        };
      } catch (err) {
        throw sesError(err);
      }
    },
    async maxSendRate() {
      if (!live) return null;
      try {
        const res = await sesClient().send(new GetAccountCommand({}));
        return res.SendQuota?.MaxSendRate ?? null;
      } catch {
        return null;
      }
    },
  };
}

/** Client settings for the SES and S3 clients: AWS itself, whatever AWS_ENDPOINT_URL* the server sets. */
export function awsClientConfig(config: SesConfig) {
  const credentials =
    config.accessKeyId && config.secretAccessKey
      ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }
      : undefined;
  return { region: config.region, credentials, ignoreConfiguredEndpointUrls: true };
}

/** SES tag values allow letters, digits, "_", "-", "." and "@" is not one of them. */
function tagValue(v: string) {
  return v.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 256);
}

/** SES errors in the same shape as Meta's, so the outbox and broadcasts handle them the same way. */
export function sesError(err: unknown): Error {
  if (err instanceof GraphError || err instanceof GraphUncertainError) return err;
  const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = e.name ?? "Error";
  const status = e.$metadata?.httpStatusCode ?? 0;
  const message = sesMessage(name, e.message ?? String(err));
  if (name === "TooManyRequestsException" || name === "LimitExceededException" || name === "Throttling")
    return new GraphError(message, "rateLimited", 429, undefined, { ses: name });
  if (name === "AccessDeniedException" || name === "InvalidClientTokenId" || name === "SignatureDoesNotMatch")
    return new GraphError(message, "authFailed", 403, undefined, { ses: name });
  if (name === "TimeoutError" || name === "AbortError" || name === "ECONNRESET")
    return new GraphUncertainError(message);
  if (status >= 500) return new GraphError(message, "retryable", status, undefined, { ses: name });
  return new GraphError(message, "permanent", status || 400, undefined, { ses: name });
}

function sesMessage(name: string, message: string): string {
  if (name === "MessageRejected" && /not verified/i.test(message)) {
    // "Email address is not verified. The following identities failed the check in region X: a@b.com"
    const failed = /failed the check in region [^:]+:\s*(.+)$/i.exec(message)?.[1]?.trim();
    return failed
      ? `Amazon SES refused it: ${failed} isn't verified. While SES is in its sandbox it only sends to verified addresses; otherwise the sending domain still needs its DNS check.`
      : "Amazon SES refused it: the sending address or domain isn't verified yet (or SES is still in its sandbox).";
  }
  if (name === "AccountSuspendedException") return "Amazon SES has paused sending on this AWS account.";
  if (name === "SendingPausedException") return "Sending is paused on the SES configuration set.";
  return message;
}

export type ComposeInput = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string | null;
  references?: string[];
  headers?: Record<string, string>;
  attachments?: { bytes: Uint8Array; mimeType: string; fileName: string }[];
  /** Our own Message-ID (SES replaces it on send, but local dev and tests keep it). */
  messageId?: string;
};

/** The raw MIME of an outgoing email. */
export async function composeRawEmail(input: ComposeInput): Promise<Uint8Array> {
  const composer = new MailComposer({
    from: input.from,
    to: input.to,
    cc: input.cc?.length ? input.cc : undefined,
    bcc: input.bcc?.length ? input.bcc : undefined,
    replyTo: input.replyTo ?? undefined,
    subject: input.subject,
    html: input.html,
    text: input.text,
    inReplyTo: input.inReplyTo ? `<${input.inReplyTo}>` : undefined,
    references: input.references?.length ? input.references.map((r) => `<${r}>`) : undefined,
    headers: input.headers,
    messageId: input.messageId ? `<${input.messageId}>` : undefined,
    attachments: input.attachments?.map((a) => ({
      filename: a.fileName,
      content: Buffer.from(a.bytes),
      contentType: a.mimeType,
    })),
  });
  const buf = await new Promise<Buffer>((resolve, reject) =>
    composer.compile().build((err, message) => (err ? reject(err) : resolve(message))),
  );
  return new Uint8Array(buf);
}
