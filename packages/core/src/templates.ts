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
   * Opens a web page. The address may end with one detail, filled in when sending
   * ("https://shop.com/orders/{{order_number}}"): WhatsApp only allows it at the very end.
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

/** The detail a link button's address ends with ("…/chat?id={{chat_id}}" → "chat_id"), or null. */
export function linkVariable(url: string): string | null {
  const m = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\s*$/.exec(url);
  return m ? (m[1] ?? "").toLowerCase() : null;
}

/** Every detail a template needs: the header, the body, then the ends of link buttons' addresses. */
export function templateVariables(content: TemplateContent): string[] {
  const links = content.buttons.flatMap((b) => (b.kind === "link" ? (linkVariable(b.url) ?? []) : []));
  return [...new Set([...messageVariables(content), ...links])];
}

/**
 * What the channel needs, beyond the body's values, to send a template whose link buttons end with a
 * detail: each such button's position and the value that ends its address. `linkOnly` are details
 * used only in a link, which the channel must not get as body values.
 */
export function linkButtonValues(content: TemplateContent, values: Record<string, string>) {
  const inMessage = new Set(messageVariables(content));
  const linkButtons: { index: number; value: string }[] = [];
  const linkOnly = new Set<string>();
  content.buttons.forEach((b, index) => {
    const name = b.kind === "link" ? linkVariable(b.url) : null;
    if (!name) return;
    linkButtons.push({ index, value: values[name] ?? "" });
    if (!inMessage.has(name)) linkOnly.add(name);
  });
  return { linkButtons, linkOnly: [...linkOnly] };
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

/** The text with details filled in. Missing values stay as {{name}} so the gap is visible. */
export function fillVariables(text: string, values: Record<string, string>) {
  return text.replace(variablePattern, (whole, name: string) => {
    const v = values[name.toLowerCase()];
    return v?.trim() ? v : whole;
  });
}

export type TemplateIssue = {
  field: "name" | "header" | "body" | "footer" | "buttons" | "variables";
  message: string;
};

/** Problems that would stop a channel accepting the template, in plain words. Empty when it's fine. */
export function checkTemplate(
  t: { name: string; content: TemplateContent; variables: TemplateVariable[] },
  limits: TemplateLimits,
): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const { content } = t;
  if (!t.name.trim()) issues.push({ field: "name", message: "Give the template a name." });

  // Authentication templates: the wording is fixed, only the settings can be wrong.
  if (content.auth) {
    const a = content.auth;
    if (a.expiresInMinutes !== null && (a.expiresInMinutes < 1 || a.expiresInMinutes > 90))
      issues.push({ field: "footer", message: "Codes can expire after 1 to 90 minutes." });
    if (!a.buttonText.trim()) issues.push({ field: "buttons", message: "Give the copy button a label." });
    if (a.buttonText.length > limits.maxButtonTextLength)
      issues.push({
        field: "buttons",
        message: `Keep the button label under ${limits.maxButtonTextLength} characters.`,
      });
    return issues;
  }

  const body = content.body.trim();
  if (!body) issues.push({ field: "body", message: "Write the message." });
  if (body.length > limits.maxBodyLength)
    issues.push({ field: "body", message: `Keep the message under ${limits.maxBodyLength} characters.` });
  if (/^\{\{[^}]+\}\}/.test(body) || /\{\{[^}]+\}\}[.!?]?$/.test(body))
    issues.push({ field: "body", message: "A detail can't be the very first or last thing in the message." });
  if (/\}\}\s*\{\{/.test(body))
    issues.push({ field: "body", message: "Put some words between two details." });
  if (/\{\{(?![a-zA-Z0-9_ ]+\}\})/.test(body) || /\{\{\s*\}\}/.test(body))
    issues.push({ field: "body", message: "A detail looks broken. Use the Add detail menu to insert it." });

  // The wording rules look at the message's own details; link details are checked with the buttons.
  const vars = messageVariables(content);
  if (body && vars.length > 0) {
    const words = body.replace(variablePattern, "").trim().split(/\s+/).filter(Boolean).length;
    if (words < vars.length * 2 + 1)
      issues.push({
        field: "body",
        message:
          "Add a few more words around the details; reviewers reject messages that are mostly details.",
      });
  }
  // Numbered details ({{1}}) and named ones ({{name}}) can't be mixed, and numbers go 1, 2, 3.
  const numbers = vars.filter((n) => /^\d+$/.test(n));
  if (numbers.length && numbers.length < vars.length)
    issues.push({
      field: "body",
      message: "Use either numbered details ({{1}}) or named ones ({{name}}), not both.",
    });
  else if (
    numbers.length &&
    numbers
      .map(Number)
      .sort((a, b) => a - b)
      .some((n, i) => n !== i + 1)
  )
    issues.push({ field: "body", message: "Number the details 1, 2, 3 and so on, without gaps." });
  for (const name of templateVariables(content)) {
    const v = t.variables.find((x) => x.name === name);
    if (!v?.example.trim())
      issues.push({ field: "variables", message: `Add an example for "${name.replace(/_/g, " ")}".` });
  }

  if (content.header) {
    if (!limits.headerKinds.includes(content.header.kind))
      issues.push({ field: "header", message: "This channel doesn't support that kind of header." });
    if (content.header.kind === "text") {
      if (!content.header.text.trim())
        issues.push({ field: "header", message: "Write the header, or remove it." });
      if (content.header.text.length > limits.maxHeaderTextLength)
        issues.push({
          field: "header",
          message: `Keep the header under ${limits.maxHeaderTextLength} characters.`,
        });
    } else if (!content.header.attachmentId) {
      issues.push({
        field: "header",
        message: `Add the ${content.header.kind} for the header, or remove it.`,
      });
    }
  }
  if (content.footer && content.footer.length > limits.maxFooterLength)
    issues.push({ field: "footer", message: `Keep the footer under ${limits.maxFooterLength} characters.` });
  if (content.footer && variablesIn(content.footer).length)
    issues.push({ field: "footer", message: "The footer can't contain details." });

  if (content.buttons.length > limits.maxButtons)
    issues.push({ field: "buttons", message: `Use at most ${limits.maxButtons} buttons.` });
  for (const b of content.buttons) {
    if (!limits.buttonKinds.includes(b.kind))
      issues.push({ field: "buttons", message: "This channel doesn't support that kind of button." });
    if (!b.text.trim()) issues.push({ field: "buttons", message: "Every button needs a label." });
    if (b.text.length > limits.maxButtonTextLength)
      issues.push({
        field: "buttons",
        message: `Keep button labels under ${limits.maxButtonTextLength} characters.`,
      });
    if (b.kind === "link") {
      const at = b.url.search(/\{\{/);
      const base = at === -1 ? b.url : b.url.slice(0, at);
      if (!/^https?:\/\/\S+\.\S+/.test(base.trim() || b.url))
        issues.push({ field: "buttons", message: "Link buttons need a full web address (https://…)." });
      const details = variablesIn(b.url);
      if (details.length > 1)
        issues.push({ field: "buttons", message: "A link can end with one detail, not more." });
      else if (details.length === 1 && !linkVariable(b.url))
        issues.push({
          field: "buttons",
          message:
            "Put the detail at the very end of the link, like https://shop.com/orders/{{order_number}}.",
        });
      else if (details.length === 1 && /^\d+$/.test(details[0] ?? ""))
        issues.push({
          field: "buttons",
          message: "Give the link's detail a name, like {{order_number}}, not a number.",
        });
    }
    if (b.kind === "call" && !/^\+?[0-9 ()-]{7,20}$/.test(b.phone))
      issues.push({ field: "buttons", message: "Call buttons need a phone number with country code." });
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
