/*
 * Message templates, as Relay understands them: not tied to any channel.
 *
 * A template is a short message with details filled in when it is sent ("Hi {{customer_name}}, your
 * appointment is on {{date}}"). Channels that need approval (WhatsApp) review each one; channels that
 * don't (Instagram, Messenger) can use it straight away. Adapters translate this shape to their own.
 *
 * Pure code: safe in the browser, the API and the worker. Import from "@relay/core/templates".
 */

/** Why a business sends it. Adapters map these to their own categories. */
export type TemplatePurpose = "updates" | "marketing" | "login";

/** Named the way businesses know them from WhatsApp, with a plain-words hint. */
export const templatePurposes: Record<TemplatePurpose, { label: string; hint: string }> = {
  updates: {
    label: "Utility",
    hint: "Updates the customer expects: appointments, bookings, orders, payments.",
  },
  marketing: {
    label: "Marketing",
    hint: "Offers, news, new services and invitations to come back.",
  },
  login: {
    label: "Authentication",
    hint: "One-time codes to confirm it's really them. The wording is fixed by the channel.",
  },
};

/** The channel moved a template to another purpose by itself, or says it will. */
export type PurposeNotice = {
  kind: "moved" | "planned";
  from: TemplatePurpose;
  to: TemplatePurpose;
  at: Date | null;
  /** Somebody who manages templates has read it. */
  seen: boolean;
};

/** A planned move that didn't come: the channel changed its mind (a review can stop it). */
const PLAN_ENDS_AFTER_MS = 48 * 60 * 60_000;

export function purposeNotice(
  t: {
    purpose: string;
    purposeFrom: string | null;
    purposeChangedAt: Date | null;
    purposeNext: string | null;
    purposeNextAt: Date | null;
    purposeSeenAt: Date | null;
  },
  now = new Date(),
): PurposeNotice | null {
  const purpose = t.purpose as TemplatePurpose;
  const seen = !!t.purposeSeenAt;
  const due = t.purposeNextAt;
  if (
    t.purposeNext &&
    t.purposeNext !== purpose &&
    (!due || now.getTime() < due.getTime() + PLAN_ENDS_AFTER_MS)
  )
    return { kind: "planned", from: purpose, to: t.purposeNext as TemplatePurpose, at: due, seen };
  if (t.purposeFrom && t.purposeFrom !== purpose)
    return {
      kind: "moved",
      from: t.purposeFrom as TemplatePurpose,
      to: purpose,
      at: t.purposeChangedAt,
      seen,
    };
  return null;
}

/**
 * Authentication (one-time code) templates: channels fix the wording, so a business only chooses
 * these settings. The message text is built from them by authContent().
 */
export type AuthSettings = {
  /** Adds "For your security, do not share this code." */
  securityNote: boolean;
  /** Adds "This code expires in N minutes." (1 to 90), or null for no expiry line. */
  expiresInMinutes: number | null;
  /** The copy-code button's label. */
  buttonText: string;
};

export type TemplateHeader =
  | { kind: "text"; text: string }
  /** A picture, video or file shown above the message. The file is stored as a Relay attachment. */
  | { kind: "image" | "video" | "document"; attachmentId: string | null };

export type TemplateButton =
  /** A tap sends this text back as the customer's reply. */
  | { kind: "reply"; text: string }
  /**
   * Opens a web page. As in Meta's format, the address may end with {{1}}, filled in when sending
   * ("https://shop.com/orders/{{1}}"). Relay keeps that value as link_1 (link_2 for a second link).
   */
  | { kind: "link"; text: string; url: string }
  | { kind: "call"; text: string; phone: string }
  /** Copies a one-time code (authentication templates). */
  | { kind: "copy"; text: string };

export type TemplateContent = {
  header: TemplateHeader | null;
  /** The message, with details written as {{name}}. */
  body: string;
  footer: string | null;
  buttons: TemplateButton[];
  /** Present on authentication templates; the rest of the content is derived from it. */
  auth?: AuthSettings;
};

/** The fixed wording of an authentication template, as the customer sees it. */
export function authContent(auth: AuthSettings): TemplateContent {
  return {
    header: null,
    body: `{{code}} is your verification code.${auth.securityNote ? " For your security, do not share this code." : ""}`,
    footer: auth.expiresInMinutes ? `This code expires in ${auth.expiresInMinutes} minutes.` : null,
    buttons: [{ kind: "copy", text: auth.buttonText || "Copy code" }],
    auth,
  };
}

/** A detail filled in when sending, with an example the reviewer sees. */
export type TemplateVariable = { name: string; example: string };

/** What a channel needs to publish a template. */
export type TemplateDefinition = {
  /** Channel-safe name: lowercase letters, digits and underscores. */
  slug: string;
  language: string;
  purpose: TemplatePurpose;
  content: TemplateContent;
  variables: TemplateVariable[];
};

/** Where a template stands on one channel. */
export type TemplateStatus = "draft" | "in_review" | "ready" | "needs_changes" | "paused" | "disabled";

/** What a channel's templates can hold. Read by the editor and the API instead of checking the channel. */
export type TemplateLimits = {
  requiresApproval: boolean;
  /** Shown while a template is in review, e.g. "up to 2 hours". */
  reviewEstimate: string | null;
  purposes: TemplatePurpose[];
  headerKinds: TemplateHeader["kind"][];
  buttonKinds: TemplateButton["kind"][];
  maxButtons: number;
  maxBodyLength: number;
  maxHeaderTextLength: number;
  maxFooterLength: number;
  maxButtonTextLength: number;
  /** Most link and call buttons, when the channel limits each kind. */
  maxLinkButtons?: number;
  maxCallButtons?: number;
  /** Quick replies must sit next to each other, not between other buttons. */
  repliesTogether?: boolean;
  /** Most details a text header can hold, and whether it must be free of formatting marks. */
  maxHeaderDetails?: number;
  plainHeader?: boolean;
  /** A plain-words note about editing published templates, or null when edits are free. */
  editNote: string | null;
};

/** Common details offered in the editor's "Add detail" menu, with a sensible example. */
export const commonDetails: { name: string; label: string; example: string }[] = [
  { name: "customer_name", label: "Customer name", example: "Sara" },
  { name: "date", label: "Date", example: "Saturday 16 November" },
  { name: "time", label: "Time", example: "10:30" },
  { name: "business_name", label: "Business name", example: "Lumen Clinics" },
  { name: "branch", label: "Branch", example: "Marina" },
  { name: "amount", label: "Amount", example: "AED 350" },
  { name: "order_number", label: "Order number", example: "#10482" },
  { name: "link", label: "Link", example: "https://example.com/b/8f2k" },
];

const variablePattern = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** Details used in a piece of text, in order of first use. */
export function variablesIn(text: string): string[] {
  const seen: string[] = [];
  for (const m of text.matchAll(variablePattern)) {
    const name = (m[1] ?? "").toLowerCase();
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/** The details in the message text itself: the header and body. */
export function messageVariables(content: TemplateContent): string[] {
  const header = content.header?.kind === "text" ? variablesIn(content.header.text) : [];
  return [...new Set([...header, ...variablesIn(content.body)])];
}

/** A link that ends with Meta's {{1}} ("https://shop.com/orders/{{1}}"): its end is filled in when sending. */
export function isDynamicLink(url: string): boolean {
  return /\{\{\s*1\s*\}\}\s*$/.test(url);
}

/**
 * Link buttons ending with {{1}}, and the detail each one's end is kept under in Relay: link_1 for
 * the first such button, link_2 for the second. Meta numbers every link's detail {{1}}, so these names
 * keep them apart from each other and from the body's own {{1}}.
 */
export function linkDetails(content: TemplateContent): { index: number; name: string }[] {
  const out: { index: number; name: string }[] = [];
  content.buttons.forEach((b, index) => {
    if (b.kind === "link" && isDynamicLink(b.url)) out.push({ index, name: `link_${out.length + 1}` });
  });
  return out;
}

/** Every detail a template needs: the header, the body, then the ends of dynamic links (link_1…). */
export function templateVariables(content: TemplateContent): string[] {
  return [...new Set([...messageVariables(content), ...linkDetails(content).map((l) => l.name)])];
}

/**
 * What the channel needs to send a template with dynamic links: each such button's position and the
 * value that ends its address. `linkOnly` are those details' names, which aren't body values.
 */
export function linkButtonValues(content: TemplateContent, values: Record<string, string>) {
  const links = linkDetails(content);
  return {
    linkButtons: links.map((l) => ({ index: l.index, value: values[l.name] ?? "" })),
    linkOnly: links.map((l) => l.name),
  };
}

/** "Appointment reminder!" → "appointment_reminder". */
export function slugify(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return slug || "template";
}

/**
 * Two names with the same key read as the same name, so a business can't have both in one language:
 * "Trial ended", "trial_ended" and "Trial ended!" are one name. Letters of every script count.
 */
export function templateNameKey(name: string) {
  const plain = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return plain.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim() || plain.trim();
}

/** The text with details filled in. Missing values stay as {{name}} so the gap is visible. */
export function fillVariables(text: string, values: Record<string, string>) {
  return text.replace(variablePattern, (whole, name: string) => {
    const v = values[name.toLowerCase()];
    return v?.trim() ? v : whole;
  });
}

export type TemplateIssue = {
  field: "name" | "header" | "body" | "footer" | "buttons" | "variables";
  /**
   * The exact control to fix: "name", "header", "body", "footer", "buttons", "button.0.text",
   * "button.0.url", "button.0.phone", "example.customer_name", "auth.expires", "auth.button".
   */
  key: string;
  message: string;
};

/** "customer_name" → "Customer name"; "link_1" → "End of link 1". */
export function detailLabel(name: string) {
  const link = /^link_(\d+)$/.exec(name);
  if (link) return `End of link ${link[1]}`;
  if (/^\d+$/.test(name)) return `Detail {{${name}}}`;
  return name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** What's wrong with how details are typed in a text ("{{customer name}}", "{{date}"), or null. */
function brokenDetail(text: string): string | null {
  for (const m of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const inner = (m[1] ?? "").trim();
    if (!inner) return "There's an empty detail: {{}}. Give it a name, like {{customer_name}}, or remove it.";
    if (!/^[a-zA-Z0-9_]+$/.test(inner)) {
      const fixed = inner
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      return `${m[0]} won't work. Use letters, numbers and _ only, like {{${fixed || "customer_name"}}}.`;
    }
  }
  const rest = text.replace(/\{\{[^{}]*\}\}/g, "");
  if (/\{\{|\}\}/.test(rest))
    return "A detail isn't closed properly. Write it with two brackets on each side, like {{customer_name}}.";
  return null;
}

/** Problems that would stop a channel accepting the template, in plain words. Empty when it's fine. */
export function checkTemplate(
  t: { name: string; content: TemplateContent; variables: TemplateVariable[] },
  limits: TemplateLimits,
): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const add = (field: TemplateIssue["field"], message: string, key: string = field) =>
    issues.push({ field, key, message });
  const over = (text: string, max: number) =>
    `It's ${text.length - max} over the limit of ${max} characters.`;
  const { content } = t;
  if (!t.name.trim()) add("name", "Give the template a name.");

  // Authentication templates: the wording is fixed, only the settings can be wrong.
  if (content.auth) {
    const a = content.auth;
    if (a.expiresInMinutes !== null && (a.expiresInMinutes < 1 || a.expiresInMinutes > 90))
      add("footer", "Codes can expire after 1 to 90 minutes.", "auth.expires");
    if (!a.buttonText.trim()) add("buttons", "Give the copy button a label.", "auth.button");
    if (a.buttonText.length > limits.maxButtonTextLength)
      add(
        "buttons",
        `The label is too long. ${over(a.buttonText, limits.maxButtonTextLength)}`,
        "auth.button",
      );
    return issues;
  }

  // Header.
  const header = content.header;
  if (header) {
    if (!limits.headerKinds.includes(header.kind))
      add("header", "This channel doesn't support that kind of header.");
    if (header.kind === "text") {
      const broken = brokenDetail(header.text);
      if (!header.text.trim()) add("header", "Write the header text, or choose None.");
      if (header.text.length > limits.maxHeaderTextLength)
        add("header", `The header is too long. ${over(header.text, limits.maxHeaderTextLength)}`);
      if (broken) add("header", broken);
      const most = limits.maxHeaderDetails;
      if (most !== undefined && variablesIn(header.text).length > most)
        add("header", `The header can hold only ${most === 1 ? "one detail" : `${most} details`}.`);
      if (limits.plainHeader && /[*~`]|(^|\s)_\S/.test(header.text.replace(variablePattern, "")))
        add("header", "The header can't have formatting. Remove marks like * _ ~ and `.");
    } else if (!header.attachmentId) {
      const what = { image: "picture", video: "video", document: "document" }[header.kind];
      add("header", `Add the ${what} for the header, or choose None.`);
    }
  }

  // Message.
  const body = content.body.trim();
  if (!body) add("body", "Write the message.");
  if (body.length > limits.maxBodyLength)
    add("body", `The message is too long. ${over(body, limits.maxBodyLength)}`);
  if (/^\{\{[^{}]+\}\}/.test(body))
    add("body", "The message can't start with a detail. Put a word before it, like “Hi”.");
  if (/\{\{[^{}]+\}\}[.!?]?$/.test(body))
    add("body", "The message can't end with a detail. Add a few words after the last one.");
  if (/\}\}\s*\{\{/.test(body)) add("body", "Put some words between two details.");
  const broken = brokenDetail(body);
  if (broken) add("body", broken);

  // The wording rules look at the message's own details; link details are checked with the buttons.
  const vars = messageVariables(content);
  if (body && vars.length > 0) {
    const words = body.replace(variablePattern, "").trim().split(/\s+/).filter(Boolean).length;
    if (words < vars.length * 2 + 1)
      add("body", "Add a few more words around the details; messages that are mostly details get rejected.");
  }
  // Numbered details ({{1}}) and named ones ({{name}}) can't be mixed, and numbers go 1, 2, 3.
  const numbers = vars.filter((n) => /^\d+$/.test(n));
  if (numbers.length && numbers.length < vars.length)
    add("body", "Use either numbered details ({{1}}) or named ones ({{name}}), not both.");
  else if (
    numbers.length &&
    numbers
      .map(Number)
      .sort((a, b) => a - b)
      .some((n, i) => n !== i + 1)
  )
    add("body", "Number the details 1, 2, 3 and so on, without gaps.");

  // Footer.
  if (content.footer && content.footer.length > limits.maxFooterLength)
    add("footer", `The footer is too long. ${over(content.footer, limits.maxFooterLength)}`);
  if (content.footer && /\{\{|\}\}/.test(content.footer)) add("footer", "The footer can't contain details.");

  // Buttons: what's wrong with one is said at that button.
  const { buttons } = content;
  if (buttons.length > limits.maxButtons) add("buttons", `Use at most ${limits.maxButtons} buttons.`);
  const links = buttons.filter((b) => b.kind === "link").length;
  const calls = buttons.filter((b) => b.kind === "call").length;
  if (limits.maxLinkButtons !== undefined && links > limits.maxLinkButtons)
    add("buttons", `Use at most ${limits.maxLinkButtons} link buttons.`);
  if (limits.maxCallButtons !== undefined && calls > limits.maxCallButtons)
    add(
      "buttons",
      `Use at most ${limits.maxCallButtons} call button${limits.maxCallButtons === 1 ? "" : "s"}.`,
    );
  const switches = buttons.filter(
    (b, i) => i > 0 && (b.kind === "reply") !== (buttons[i - 1]?.kind === "reply"),
  );
  if (limits.repliesTogether && switches.length > 1)
    add("buttons", "Keep the quick replies together, before or after the other buttons.");
  buttons.forEach((b, i) => {
    const at = `button.${i}`;
    if (!limits.buttonKinds.includes(b.kind))
      add("buttons", "This channel doesn't support this kind of button. Remove it.", `${at}.text`);
    if (!b.text.trim()) add("buttons", "Give the button a label.", `${at}.text`);
    if (b.text.length > limits.maxButtonTextLength)
      add("buttons", `The label is too long. ${over(b.text, limits.maxButtonTextLength)}`, `${at}.text`);
    if (/\{\{|\}\}/.test(b.text)) add("buttons", "Button labels can't contain details.", `${at}.text`);
    if (b.kind === "link") {
      const url = b.url.trim();
      const cut = url.search(/\{\{/);
      const base = cut === -1 ? url : url.slice(0, cut);
      if (!url || /^https?:\/\/$/.test(url))
        add("buttons", "Add the web address the button opens.", `${at}.url`);
      else if (!/^https?:\/\/[^\s/]+\.[^\s]+$/.test(base) || /\s/.test(url))
        add(
          "buttons",
          "That isn't a full web address. It should look like https://yourshop.com.",
          `${at}.url`,
        );
      // Meta's format: one {{1}}, at the very end.
      if (cut !== -1 && !(isDynamicLink(url) && cut === url.search(/\{\{\s*1\s*\}\}$/)))
        add(
          "buttons",
          "To change the link per message, end it with {{1}}, like https://shop.com/orders/{{1}}.",
          `${at}.url`,
        );
      if (url.length > 2000) add("buttons", `The address is too long. ${over(url, 2000)}`, `${at}.url`);
    }
    if (b.kind === "call") {
      const phone = b.phone.trim();
      if (!phone) add("buttons", "Add the phone number the button calls.", `${at}.phone`);
      else if (!/^\+?[0-9 ()-]{7,20}$/.test(phone) || /^0(?!0)/.test(phone))
        add("buttons", "Use the full number with its country code, like +971 4 123 4567.", `${at}.phone`);
    }
  });

  // Examples come last: they're last on the form, and appear as details are added.
  for (const name of templateVariables(content)) {
    const v = t.variables.find((x) => x.name === name);
    if (!v?.example.trim()) add("variables", `Add an example for “${detailLabel(name)}”.`, `example.${name}`);
  }
  return issues;
}

/**
 * The stored content of a template message: the filled-in text for the chat, and the values the
 * channel needs. Used by the inbox and by automations. `values` must already hold every variable.
 */
export function templateMessageContent(
  template: { id: string; name: string; slug: string; language: string; content: unknown },
  values: Record<string, string>,
): Record<string, unknown> {
  const tc = template.content as TemplateContent;
  return {
    type: "template",
    templateId: template.id,
    templateName: template.name,
    name: template.slug,
    language: template.language,
    values,
    header:
      tc.header?.kind === "text"
        ? { kind: "text", text: fillVariables(tc.header.text, values) }
        : (tc.header ?? null),
    body: fillVariables(tc.body, values),
    footer: tc.footer,
    buttons: tc.buttons,
    auth: !!tc.auth,
    ...linkButtonFields(tc, values),
  };
}

/** Stored on a template message whose link buttons end with a detail: what the channel needs to send it. */
export function linkButtonFields(tc: TemplateContent, values: Record<string, string>) {
  const { linkButtons, linkOnly } = linkButtonValues(tc, values);
  return linkButtons.length ? { linkButtons, linkOnly } : {};
}
