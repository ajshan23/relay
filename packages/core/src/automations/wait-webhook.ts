import { z } from "zod";
import { apiCallLimits, pickName, readAnswerPart } from "./api-call";
import type { UtilityValue } from "./utilities";
import { variablesUsed } from "./variables";

/*
 * "Wait for a webhook": the run pauses until the business's own system answers, or the time is up. Which
 * customer an answer is for is known in one of two ways: the customer's own link ({{callback.<name>}},
 * given to that system in an earlier "Call an API" step), or a value in the answer that equals one of
 * this run's. Shared by the editor, the API (receiving) and the worker; signing links is in
 * ../webhook-answer, which needs Node.
 */

export const waitWebhookSchema = z
  .object({
    by: z.enum(["link", "match"]).default("link"),
    /** Where in the data the value is that says who it's for ("match" only). */
    matchPath: z.string().trim().max(300).default(""),
    /** What it has to equal, with {{values}} ("match" only). */
    matchValue: z.string().trim().max(1000).default(""),
    timeoutMinutes: z.number().int().min(5).max(43_200).default(1440),
    /** Its name: {{callback.<name>}}, the end of the fixed address, and {{values.<name>.…}}. */
    saveAs: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, "Name it with lowercase letters, digits and _ (start with a letter)"),
    pick: z
      .array(z.object({ name: pickName, path: z.string().trim().min(1, "Say where the value is").max(300) }))
      .max(apiCallLimits.picks, `At most ${apiCallLimits.picks} values`)
      .default([]),
  })
  .superRefine((c, ctx) => {
    if (c.by !== "match") return;
    if (!c.matchPath)
      ctx.addIssue({
        code: "custom",
        path: ["matchPath"],
        message: "Choose which value in the data says who it's for.",
      });
    // The same text for everybody would wake every customer who is waiting.
    if (!variablesUsed(c.matchValue).length)
      ctx.addIssue({
        code: "custom",
        path: ["matchValue"],
        message: "Choose the saved value it has to equal, one that's different for every customer.",
      });
  });
export type WaitWebhookConfig = z.infer<typeof waitWebhookSchema>;

/** The payload of a webhook.answered event: only the parts a step keeps, by their path. */
export type WebhookAnsweredPayload = {
  requestId: string;
  at: string;
  parts: Record<string, string | number | null>;
};

/** The parts of what arrived that these steps keep. */
export function answerParts(
  steps: Pick<WaitWebhookConfig, "pick">[],
  data: unknown,
): WebhookAnsweredPayload["parts"] {
  const paths = new Set(steps.flatMap((s) => s.pick.map((p) => p.path)));
  return Object.fromEntries([...paths].map((p) => [p, readAnswerPart(data, p)]));
}

/** What the step saves: each part by name, and `text` (what {{values.<name>}} alone reads). */
export function waitWebhookValue(
  pick: WaitWebhookConfig["pick"],
  parts: WebhookAnsweredPayload["parts"],
): UtilityValue {
  const named = Object.fromEntries(pick.map((p) => [p.name, parts[p.path] ?? null]));
  const first = pick[0] ? named[pick[0].name] : null;
  return { ...named, text: first === null || first === undefined ? "" : String(first) };
}

/**
 * Both sides of a match as text: spaces around it don't count, nor how a phone number with a plus is
 * written (+971 50 123 4567 is 971501234567, the way a contact's phone is kept). Empty: nothing to match.
 */
export function matchText(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value).trim();
  return /^\+[\d\s().-]{7,}$/.test(s) ? s.replace(/\D/g, "") : s;
}
