import type { Usage } from "./types";

/*
 * Which model a choice means, and what it costs. Model names come from the environment so switching
 * provider or model is configuration, not code.
 */

export type ModelChoice = "fast" | "smart";
/** Which family answers chats: OpenAI's GPT or Anthropic's Claude. Embeddings always stay on OpenAI. */
export type ModelEngine = "gpt" | "claude";

export const defaultChatModel = "gpt-5.4-mini";
export const defaultClaudeModel = "claude-haiku-5-5";
export const embeddingModel = "text-embedding-3-small";

export function modelFor(
  choice: ModelChoice,
  env: Record<string, string | undefined> = process.env,
  engine: ModelEngine = "gpt",
): string {
  if (engine === "claude") return env.AI_CLAUDE_MODEL || defaultClaudeModel;
  if (choice === "smart") return env.AI_MODEL_SMART || env.AI_MODEL_FAST || defaultChatModel;
  return env.AI_MODEL_FAST || defaultChatModel;
}

/**
 * The models that read a business's website or files, in the order to try them: Claude when there's a
 * key for it, then the fast one, so one provider being down or its key expiring doesn't stop anyone.
 */
export function learnModels(env: Record<string, string | undefined> = process.env): string[] {
  const claude = env.ANTHROPIC_API_KEY || env.CLOUD_APIKEY ? modelFor("fast", env, "claude") : null;
  return [...new Set([env.AI_LEARN_MODEL, claude, modelFor("fast", env)].filter((m): m is string => !!m))];
}

/** US dollars per million tokens. Check against the provider's pricing page when adding one. */
type Price = { input: number; cachedInput: number; output: number };
const prices: Record<string, Price> = {
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, cachedInput: 0.02, output: 1.25 },
  "text-embedding-3-small": { input: 0.02, cachedInput: 0.02, output: 0 },
  // Prompts up to 100K tokens (Mira's are far below). Cache writes are counted at the input price.
  "claude-haiku-5-5": { input: 0.1, cachedInput: 0.01, output: 0.5 },
};

/** Cost in millionths of a dollar. Unknown models cost 0 (and are visible in usage by name). */
export function costMicros(model: string, usage: Usage): number {
  const p = prices[model] ?? prices[model.replace(/-\d{4}-\d{2}-\d{2}$/, "")];
  if (!p) return 0;
  const fresh = Math.max(0, usage.inputTokens - usage.cachedTokens);
  return Math.round(fresh * p.input + usage.cachedTokens * p.cachedInput + usage.outputTokens * p.output);
}

/** Credits a business gets each month when no allowance is set for it. */
export const defaultMonthlyCredits = 1000;

/** One credit per customer turn answered, however many model calls it took. Tests in the browser are free. */
export function creditsFor(kind: "reply" | "embed" | "try", callIndexInTurn: number): number {
  return kind === "reply" && callIndexInTurn === 0 ? 1 : 0;
}

// ------------------------------------------------------------------ voice notes

/** Whether the agent listens to voice notes, and how carefully. "best" costs twice as much. */
export type VoiceNotesChoice = "off" | "accurate" | "best";

export function transcribeModelFor(
  choice: Exclude<VoiceNotesChoice, "off">,
  env: Record<string, string | undefined> = process.env,
): string {
  if (choice === "best") return env.AI_TRANSCRIBE_MODEL_BEST || "gpt-4o-transcribe";
  if (env.AI_TRANSCRIBE_MODEL) return env.AI_TRANSCRIBE_MODEL;
  // Cloudflare's Whisper when it's set up (free daily allowance, then far cheaper); otherwise OpenAI.
  return env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN ? cloudflareWhisper : "gpt-4o-mini-transcribe";
}

/** Whisper Large V3 Turbo on Cloudflare Workers AI. Models starting "@cf/" go to Cloudflare. */
export const cloudflareWhisper = "@cf/openai/whisper-large-v3-turbo";

/** US dollars per minute of audio (Cloudflare's after its free daily allowance). */
const transcribePerMinute: Record<string, number> = {
  [cloudflareWhisper]: 0.0005,
  "gpt-4o-mini-transcribe": 0.003,
  "gpt-4o-transcribe": 0.006,
  "whisper-1": 0.006,
};

export function transcribeCostMicros(model: string, seconds: number): number {
  const p = transcribePerMinute[model] ?? transcribePerMinute[model.replace(/-\d{4}-\d{2}-\d{2}$/, "")];
  return p ? Math.round((Math.max(0, seconds) / 60) * p * 1_000_000) : 0;
}

/** Credits for one voice note: 1 per started minute when accurate, 2 when more accurate. */
export function transcribeCredits(choice: Exclude<VoiceNotesChoice, "off">, seconds: number): number {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes * (choice === "best" ? 2 : 1);
}

export const voiceNoteLimits = {
  /** Longer notes aren't listened to (the agent asks for a short one or to type it). */
  maxSeconds: 180,
  /** How long a turn waits for a voice note that is still being downloaded. */
  waitMs: 20_000,
};

/** Cloudflare Workers AI bills neurons: $0.011 per 1,000 after the free daily allowance (11 micro-dollars each). */
export function cloudflareCostMicros(neurons: number): number {
  return Math.round(Math.max(0, neurons) * 11);
}

// ------------------------------------------------------------------ photos

/** Whether the agent looks at customers' photos, and how carefully. "best" costs twice as much. */
export type PhotosChoice = "off" | "accurate" | "best";

/** Llama 4 Scout on Cloudflare Workers AI: reads product photos and screenshots, ~40 neurons a photo. */
export const cloudflareVision = "@cf/meta/llama-4-scout-17b-16e-instruct";

/** The model for a photo and how closely it looks (OpenAI's image detail). */
export function visionModelFor(
  choice: Exclude<PhotosChoice, "off">,
  env: Record<string, string | undefined> = process.env,
): { model: string; detail: "low" | "high" } {
  if (choice === "best") return { model: env.AI_VISION_MODEL_BEST || "gpt-5.4-mini", detail: "high" };
  if (env.AI_VISION_MODEL) return { model: env.AI_VISION_MODEL, detail: "low" };
  return env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN
    ? { model: cloudflareVision, detail: "low" }
    : { model: "gpt-5.4-mini", detail: "low" };
}

/** Credits for one photo: 1 when accurate, 2 when more accurate. */
export function photoCredits(choice: Exclude<PhotosChoice, "off">): number {
  return choice === "best" ? 2 : 1;
}

export const photoLimits = {
  /** Photos looked at per answer; more in one go are left (the agent says it saw the first ones). */
  perTurn: 3,
  /** Bigger files aren't looked at. */
  maxBytes: 10 * 1024 * 1024,
  /** How long a turn waits for a photo that is still being downloaded. */
  waitMs: 20_000,
};

// ------------------------------------------------------------------ voice replies

/** When the agent answers with a voice note instead of text. */
export type VoiceRepliesChoice = "off" | "voice_notes" | "always";

/** Cartesia Sonic: about 1 credit per character; ~$0.05 per 1,000 on the Pro plan ($5 for 100K). */
export const speechPerCharacterUsd = 0.00005;

export function speechCostMicros(characters: number): number {
  return Math.round(Math.max(0, characters) * speechPerCharacterUsd * 1_000_000);
}

export const voiceReplyLimits = {
  /** Longer replies stay as text (a 40-second voice note is harder to follow than a message). */
  maxCharacters: 600,
  /** Credits for one voice reply, on top of the reply itself (it costs ~$0.005 to speak). */
  credits: 2,
};

/**
 * The language to speak a reply in, from its script, or null when it shouldn't be spoken (no letters,
 * or a script the voice model doesn't cover). Mixed scripts go by the most-used one.
 */
export function speechLanguage(text: string): "en" | "ar" | "hi" | "ml" | null {
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const scores: [ReturnType<typeof speechLanguage>, number][] = [
    ["ar", count(/[؀-ۿ]/g)],
    ["hi", count(/[ऀ-ॿ]/g)],
    ["ml", count(/[ഀ-ൿ]/g)],
    ["en", count(/[A-Za-z]/g)],
  ];
  const other = count(/[ঀ-೿฀-鿿가-힯]/g);
  const [lang, n] = scores.sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  if (!n || other > n) return null;
  return lang;
}

/**
 * The reply as it should be said: WhatsApp formatting, emojis and bullet marks removed. Links and
 * long numbers can't be followed by ear, so `alsoAsText` says to send the text as well.
 */
export function speechText(reply: string): { say: string; alsoAsText: boolean } {
  const alsoAsText = /https?:\/\/|www\.|\d[\d\s,.-]{5,}\d|@/.test(reply);
  const say = reply
    .replace(/https?:\/\/\S+/g, "the link below")
    .replace(/[*_~`]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    // An emoji ending a sentence ("in stock 😊 It's…") becomes a full stop; any other is dropped.
    .replace(/([^\s.!?])\s*\p{Extended_Pictographic}️?(?=\s+\p{Lu})/gu, "$1.")
    .replace(/\p{Extended_Pictographic}️?/gu, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return { say, alsoAsText };
}
