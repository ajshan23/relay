import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  /** Optional direct (non-pooled) Postgres URL so automation workers wake within milliseconds (LISTEN). */
  KAIROS_LISTEN_URL: z.string().url().optional(),
  API_PORT: z.coerce.number().default(3201),
  /** Live updates (/api/events) run in their own process: apps/api/src/realtime.ts. */
  REALTIME_PORT: z.coerce.number().default(3203),
  /** Address the API, realtime and worker health servers listen on. On a server, 127.0.0.1 so only nginx reaches them. */
  HOST: z.string().default("0.0.0.0"),
  WEB_URL: z.string().url().default("http://localhost:3200"),
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  // Google sign-in is offered only when both are set (empty counts as unset).
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Development and tests only: point the Google Calendar client at a fake server.
  GOOGLE_OAUTH_BASE_URL: z.string().url().optional(),
  GOOGLE_API_BASE_URL: z.string().url().optional(),
  // Email goes out through Resend when the key is set; without it, emails are printed to the API log.
  RESEND_API_KEY: z.string().optional(),
  // Must be on a domain verified in Resend. onboarding@resend.dev only delivers to the Resend account's own email.
  EMAIL_FROM: z.string().default("Relay <onboarding@resend.dev>"),
  EMAIL_REPLY_TO: z.string().optional(),
  /**
   * Notifications on the phone app go out through Expo's push service, which hands them to Apple and Google.
   * The token is only needed once "enhanced security for push" is on in the Expo account. The address is for
   * tests with a stand-in.
   */
  EXPO_ACCESS_TOKEN: z.string().optional(),
  EXPO_PUSH_URL: z.string().url().default("https://exp.host/--/api/v2/push"),
  // Meta (WhatsApp, Instagram, Messenger). The app secret signs every webhook; the verify token is
  // the string entered in the Meta app's webhook settings.
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_VERIFY_TOKEN: z.string().optional(),
  /** Embedded Signup: the Facebook Login for Business configuration id ("WhatsApp Embedded Signup"). */
  META_CONFIG_ID: z.string().optional(),
  // Pinned Graph API version. Override the base URL only to point tests at a fake Graph server.
  META_GRAPH_VERSION: z.string().default("v27.0"),
  META_GRAPH_URL: z.string().url().default("https://graph.facebook.com"),
  // How long to wait for Meta before treating a send as uncertain (never resent blindly).
  META_GRAPH_TIMEOUT_MS: z.coerce.number().default(15_000),
  /**
   * The email channel, on Amazon SES. Without the keys nothing reaches AWS (sends are printed, received
   * emails come only from the dev route). EMAIL_INBOUND_DOMAIN: where each email channel gets its own
   * address (MX → SES). SES_CONFIGURATION_SET: its events (delivery, bounce, open) go to our SNS topic.
   * SES_SNS_TOPIC_ARNS: comma-separated topics the webhook accepts (empty: any topic that signs correctly).
   * SES_SQS_QUEUE_URL: an SQS queue subscribed to the same topics; the worker reads it so news SNS couldn't
   * deliver over HTTPS (the API was down) still arrives. Unset: the webhook alone.
   */
  AWS_SES_REGION: z.string().default("ap-south-1"),
  AWS_SES_ACCESS_KEY_ID: z.string().optional(),
  AWS_SES_SECRET_ACCESS_KEY: z.string().optional(),
  SES_CONFIGURATION_SET: z.string().optional(),
  SES_SNS_TOPIC_ARNS: z.string().optional(),
  SES_SQS_QUEUE_URL: z.string().url().optional(),
  EMAIL_INBOUND_DOMAIN: z.string().default("in.operium.pro"),
  // 32 bytes, base64 (openssl rand -base64 32). Encrypts channel access tokens in the database.
  CHANNEL_SECRET_KEY: z.string().optional(),
  /** The AI agent's model provider. Without it the agent can't answer (chats go to the team). */
  OPENAI_API_KEY: z.string().optional(),
  /** Model names for the agent's "Fast" and "Smart" choices (default gpt-5.4-mini). */
  AI_MODEL_FAST: z.string().optional(),
  AI_MODEL_SMART: z.string().optional(),
  /**
   * Claude, when an agent's "AI model" is set to Claude (chat replies only; embeddings stay on
   * OpenAI). CLOUD_APIKEY is the same key under its first name. AI_CLAUDE_MODEL: default claude-haiku-5-5.
   */
  ANTHROPIC_API_KEY: z.string().optional(),
  CLOUD_APIKEY: z.string().optional(),
  AI_CLAUDE_MODEL: z.string().optional(),
  /**
   * Cloudflare Workers AI, for voice notes on "Accurate" (Whisper Large V3 Turbo; ~200 free minutes a
   * day). Without both, Accurate uses OpenAI. Token: My Profile → API Tokens → "Workers AI" template.
   */
  CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
  CLOUDFLARE_AI_TOKEN: z.string().optional(),
  AI_TRANSCRIBE_MODEL: z.string().optional(),
  AI_TRANSCRIBE_MODEL_BEST: z.string().optional(),
  /** Photos: Accurate uses Cloudflare Llama 4 Scout when the Cloudflare keys are set, else these. */
  AI_VISION_MODEL: z.string().optional(),
  /** Voice replies through Cartesia: the key, and optionally the voice (default: Relay's chosen voice) and model. */
  CARTESIA_KEY: z.string().optional(),
  CARTESIA_VOICE_ID: z.string().optional(),
  CARTESIA_MODEL: z.string().optional(),
  /**
   * The AI agent answering WhatsApp calls: the worker is the call's audio end. VOICE_PUBLIC_IP: the
   * server's public address when it sits behind 1:1 NAT (EC2); VOICE_PORT_RANGE: the UDP ports opened
   * for it, "40000-40100".
   */
  VOICE_PUBLIC_IP: z.string().optional(),
  /** The Realtime model the AI agent talks with on calls (default gpt-realtime-2.1-mini; or gpt-realtime-2.1). */
  VOICE_MODEL: z.string().optional(),
  /** People who run Relay itself (comma-separated emails): they see /admin and set businesses' plans. */
  PLATFORM_ADMIN_EMAILS: z.string().optional(),
  VOICE_PORT_RANGE: z
    .string()
    .regex(/^\d+-\d+$/, "VOICE_PORT_RANGE looks like 40000-40100")
    .optional(),
  // Development and tests only: lets an agent's tools call servers on this machine (127.0.0.1).
  AGENT_TOOLS_ALLOW_PRIVATE: z.enum(["0", "1"]).default("0"),
  AI_VISION_MODEL_BEST: z.string().optional(),
  // Files on local disk, when S3 isn't set up (tests, offline work). See storage.ts.
  MEDIA_DIR: z.string().default(".data/media"),
  /** Files go to S3 when a bucket is set (see storage.ts); "local" forces the disk. */
  STORAGE_DRIVER: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["s3", "local"]).optional()),
  S3_BUCKET: z.string().optional(),
  // Falls back to AWS_REGION, then ap-south-1.
  S3_REGION: z.string().optional(),
  AWS_REGION: z.string().optional(),
  /**
   * An S3-compatible service instead of AWS itself (Neon storage, Cloudflare R2, MinIO), e.g.
   * "https://<project>.storage.neon.tech". AWS_ENDPOINT_URL_S3 is read too, as the AWS tools do.
   */
  S3_ENDPOINT: z.string().url().optional(),
  AWS_ENDPOINT_URL_S3: z.string().url().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Validated server environment. Throws at startup if a variable is missing or malformed. */
export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Invalid environment: ${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** The email channel's Amazon SES settings, as @relay/channels takes them. */
export function sesConfig(config: Env = env()) {
  return {
    region: config.AWS_SES_REGION,
    accessKeyId: config.AWS_SES_ACCESS_KEY_ID || null,
    secretAccessKey: config.AWS_SES_SECRET_ACCESS_KEY || null,
    configurationSet: config.SES_CONFIGURATION_SET || null,
    inboundDomain: config.EMAIL_INBOUND_DOMAIN.toLowerCase(),
  };
}
