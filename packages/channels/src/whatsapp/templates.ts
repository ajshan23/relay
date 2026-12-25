import {
  authContent,
  linkDetails,
  type TemplateButton,
  type TemplateContent,
  type TemplateDefinition,
  type TemplatePurpose,
  type TemplateStatus,
} from "@relay/core/templates";
import { GraphError, GraphUncertainError } from "../meta/errors";
import type { GraphClient } from "../meta/graph";
import type { OutboundMessage } from "../types";

/*
 * WhatsApp message templates. Relay's channel-agnostic template is translated to Meta's components
 * here and nowhere else. Templates belong to the WhatsApp Business Account (WABA), so every number
 * of one WABA shares them. Uses named parameters ({{customer_name}}), with an example for each.
 */

const categories: Record<TemplatePurpose, string> = {
  updates: "UTILITY",
  marketing: "MARKETING",
  login: "AUTHENTICATION",
};
const purposes: Record<string, TemplatePurpose> = {
  UTILITY: "updates",
  MARKETING: "marketing",
  AUTHENTICATION: "login",
};

/** What Meta counts a template as, in Relay's words. Null when it didn't say, or a category we don't know. */
export function whatsappPurpose(category: string | null | undefined): TemplatePurpose | null {
  return purposes[(category ?? "").toUpperCase()] ?? null;
}

/** Meta's template states, in Relay's words. */
export function whatsappTemplateStatus(status: string | undefined): TemplateStatus {
  switch ((status ?? "").toUpperCase()) {
    case "APPROVED":
      return "ready";
    case "REJECTED":
      return "needs_changes";
    case "PAUSED":
    case "FLAGGED":
      return "paused";
    case "DISABLED":
    case "DELETED":
    case "PENDING_DELETION":
    case "ARCHIVED":
      return "disabled";
    default:
      return "in_review"; // PENDING, IN_APPEAL, LIMIT_EXCEEDED…
  }
}

/** Meta's rejection codes, as advice a business owner can act on. */
const reasons: Record<string, string> = {
  INVALID_FORMAT: "Something in the message format isn't accepted. Check the details and buttons.",
  INCORRECT_CATEGORY: 'WhatsApp thinks the purpose is different. Try choosing "Marketing".',
  ABUSIVE_CONTENT: "WhatsApp flagged the wording. Rephrase it in a neutral, helpful tone.",
  PROMOTIONAL: 'It reads like a promotion. Choose "Marketing" or remove the offer.',
  TAG_CONTENT_MISMATCH: "The wording doesn't match the purpose you chose.",
  SCAM: "WhatsApp flagged it as possibly misleading. Make the sender and reason clear.",
  NONE: "",
};

export function whatsappReason(reason: string | null | undefined, extra?: string | null): string | null {
  if (!reason && !extra) return null;
  const known = reason ? reasons[reason.toUpperCase()] : undefined;
  if (known === "") return extra || null;
  return known ?? extra ?? reason?.toLowerCase().replace(/_/g, " ") ?? null;
}

const named = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const namesIn = (text: string) => [
  ...new Set([...text.matchAll(named)].map((m) => (m[1] ?? "").toLowerCase())),
];
/** Meta wants {{name}} with no spaces and lowercase names. */
const tidy = (text: string) => text.replace(named, (_w, n: string) => `{{${n.toLowerCase()}}}`);

function buttonComponent(b: TemplateButton, linkName: string | undefined, example: (name: string) => string) {
  if (b.kind === "reply") return { type: "QUICK_REPLY", text: b.text };
  if (b.kind === "link") {
    if (!linkName) return { type: "URL", text: b.text, url: b.url };
    // A link ending with {{1}}: the reviewer sees the whole address with the example filled in.
    const url = b.url.replace(/\{\{\s*1\s*\}\}\s*$/, "{{1}}");
    return { type: "URL", text: b.text, url, example: [url.replace("{{1}}", example(linkName))] };
  }
  if (b.kind === "copy") return { type: "OTP", otp_type: "COPY_CODE", text: b.text };
  return { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone.replace(/[^\d+]/g, "") };
}

/**
 * Relay template → the body of POST /{waba}/message_templates.
 * `headerHandle` is the uploaded example for a picture, video or file header.
 */
export function buildWhatsAppTemplate(t: TemplateDefinition, headerHandle?: string | null) {
  // Authentication: Meta writes the text; we send only the settings.
  const auth = t.content.auth;
  if (t.purpose === "login" && auth) {
    return {
      name: t.slug,
      language: t.language,
      category: "AUTHENTICATION",
      components: [
        { type: "BODY", add_security_recommendation: auth.securityNote },
        ...(auth.expiresInMinutes
          ? [{ type: "FOOTER", code_expiration_minutes: auth.expiresInMinutes }]
          : []),
        {
          type: "BUTTONS",
          buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: auth.buttonText || "Copy code" }],
        },
      ],
    };
  }
  const example = (n: string) => t.variables.find((v) => v.name === n)?.example ?? n;
  const components: Record<string, unknown>[] = [];
  const h = t.content.header;
  // Numbered details ({{1}}, {{2}}) are Meta's positional format: its examples are plain lists in
  // number order. Named details ({{customer_name}}) carry their names.
  const all = [...(h?.kind === "text" ? namesIn(h.text) : []), ...namesIn(t.content.body)];
  const positional = all.length > 0 && all.every((n) => /^\d+$/.test(n));
  const inOrder = (names: string[]) => [...names].sort((a, b) => Number(a) - Number(b));
  if (h?.kind === "text") {
    const vars = namesIn(h.text);
    components.push({
      type: "HEADER",
      format: "TEXT",
      text: tidy(h.text),
      ...(vars.length
        ? positional
          ? { example: { header_text: inOrder(vars).map(example) } }
          : {
              example: {
                header_text_named_params: vars.map((n) => ({ param_name: n, example: example(n) })),
              },
            }
        : {}),
    });
  } else if (h) {
    components.push({
      type: "HEADER",
      format: h.kind.toUpperCase(),
      ...(headerHandle ? { example: { header_handle: [headerHandle] } } : {}),
    });
  }
  const bodyVars = namesIn(t.content.body);
  components.push({
    type: "BODY",
    text: tidy(t.content.body),
    ...(bodyVars.length
      ? positional
        ? { example: { body_text: [inOrder(bodyVars).map(example)] } }
        : {
            example: {
              body_text_named_params: bodyVars.map((n) => ({ param_name: n, example: example(n) })),
            },
          }
      : {}),
  });
  if (t.content.footer?.trim()) components.push({ type: "FOOTER", text: t.content.footer.trim() });
  if (t.content.buttons.length) {
    const links = new Map(linkDetails(t.content).map((l) => [l.index, l.name]));
    components.push({
      type: "BUTTONS",
      buttons: t.content.buttons.map((b, i) => buttonComponent(b, links.get(i), example)),
    });
  }
  return {
    name: t.slug,
    language: t.language,
    category: categories[t.purpose],
    parameter_format: positional ? "positional" : "named",
    components,
  };
}

type MetaComponent = {
  type?: string;
  format?: string;
  text?: string;
  buttons?: { type?: string; text?: string; url?: string; phone_number?: string; example?: string[] }[];
  example?: {
    body_text_named_params?: { param_name: string; example: string }[];
    /** Numbered details: one list of examples, in number order. */
    body_text?: string[][];
  };
};

/** A template from Meta (made in WhatsApp Manager, or listed back) → Relay's shape. */
export function parseWhatsAppTemplate(t: {
  id?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  rejected_reason?: string;
  components?: MetaComponent[];
}): {
  externalId: string;
  definition: TemplateDefinition;
  status: TemplateStatus;
  reason: string | null;
} {
  const parts = t.components ?? [];
  if ((t.category ?? "").toUpperCase() === "AUTHENTICATION") {
    const bodyText = parts.find((c) => c.type === "BODY")?.text ?? "";
    const footerText = parts.find((c) => c.type === "FOOTER")?.text ?? "";
    const minutes = Number(/(\d+)\s*minute/i.exec(footerText)?.[1] ?? 0);
    const button = parts.find((c) => c.type === "BUTTONS")?.buttons?.[0];
    const content = authContent({
      securityNote: /do not share/i.test(bodyText),
      expiresInMinutes: minutes || null,
      buttonText: button?.text ?? "Copy code",
    });
    return {
      externalId: t.id ?? "",
      definition: {
        slug: t.name ?? "",
        language: t.language ?? "en",
        purpose: "login",
        content,
        variables: [{ name: "code", example: "123456" }],
      },
      status: whatsappTemplateStatus(t.status),
      reason: whatsappReason(t.rejected_reason),
    };
  }
  const header = parts.find((c) => c.type === "HEADER");
  const body = parts.find((c) => c.type === "BODY");
  const footer = parts.find((c) => c.type === "FOOTER");
  const buttons = parts.find((c) => c.type === "BUTTONS")?.buttons ?? [];
  // Older templates use numbered parameters ({{1}}); keep them working as details named "1", "2".
  const bodyText = body?.text ?? "";
  // A link ending with {{1}} keeps Meta's address; its example (what the reviewer's address ends with)
  // becomes the example of link_1 (link_2 for a second dynamic link).
  const linkExamples: { name: string; example: string }[] = [];
  const linkUrl = (url: string, example: string | undefined) => {
    if (!/\{\{\s*1\s*\}\}\s*$/.test(url)) return url;
    const prefix = url.replace(/\{\{\s*1\s*\}\}\s*$/, "");
    linkExamples.push({
      name: `link_${linkExamples.length + 1}`,
      example: example?.startsWith(prefix) ? example.slice(prefix.length) : "",
    });
    return `${prefix}{{1}}`;
  };
  const content: TemplateContent = {
    header: !header
      ? null
      : header.format === "TEXT"
        ? { kind: "text", text: header.text ?? "" }
        : {
            kind: (header.format ?? "IMAGE").toLowerCase() as "image" | "video" | "document",
            attachmentId: null,
          },
    body: bodyText,
    footer: footer?.text ?? null,
    buttons: buttons.map(
      (b): TemplateButton =>
        b.type === "URL"
          ? { kind: "link", text: b.text ?? "", url: linkUrl(b.url ?? "", b.example?.[0]) }
          : b.type === "PHONE_NUMBER"
            ? { kind: "call", text: b.text ?? "", phone: b.phone_number ?? "" }
            : { kind: "reply", text: b.text ?? "" },
    ),
  };
  const examples = body?.example?.body_text_named_params ?? [];
  const numbered = body?.example?.body_text?.[0] ?? [];
  const variables = [
    ...namesIn(bodyText).map((name) => ({
      name,
      example:
        examples.find((e) => e.param_name === name)?.example ??
        (/^\d+$/.test(name) ? numbered[Number(name) - 1] : undefined) ??
        "",
    })),
    ...linkExamples,
  ];
  return {
    externalId: t.id ?? "",
    definition: {
      slug: t.name ?? "",
      language: t.language ?? "en",
      purpose: purposes[(t.category ?? "").toUpperCase()] ?? "updates",
      content,
      variables,
    },
    status: whatsappTemplateStatus(t.status),
    reason: whatsappReason(t.rejected_reason),
  };
}

/** The `template` object of a send call, with each detail's value. */
export function buildWhatsAppTemplateMessage(m: Extract<OutboundMessage, { type: "template" }>) {
  // Authentication: the code goes in the body and again in the copy-code button.
  if (m.auth) {
    const code = m.values.code ?? Object.values(m.values)[0] ?? "";
    return {
      name: m.name,
      language: { code: m.language },
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
      ],
    };
  }
  const components: Record<string, unknown>[] = [];
  if (m.headerMedia) {
    const { kind, providerMediaId, fileName } = m.headerMedia;
    components.push({
      type: "header",
      parameters: [
        {
          type: kind,
          [kind]: { id: providerMediaId, ...(kind === "document" && fileName ? { filename: fileName } : {}) },
        },
      ],
    });
  }
  // Details used only at the end of a link go in the link's button, not the body.
  const linkOnly = new Set(m.linkOnly ?? []);
  const params = Object.entries(m.values)
    .filter(([name]) => !linkOnly.has(name))
    .map(([name, value]) => ({
      type: "text",
      // Numbered parameters (old templates) are positional; named ones carry their name.
      ...(/^\d+$/.test(name) ? {} : { parameter_name: name }),
      text: value,
    }));
  if (params.length) components.push({ type: "body", parameters: params });
  for (const l of m.linkButtons ?? [])
    components.push({
      type: "button",
      sub_type: "url",
      index: String(l.index),
      parameters: [{ type: "text", text: l.value }],
    });
  for (const q of m.quickReplyPayloads ?? [])
    components.push({
      type: "button",
      sub_type: "quick_reply",
      index: String(q.index),
      parameters: [{ type: "payload", payload: q.payload.slice(0, 256) }],
    });
  return { name: m.name, language: { code: m.language }, ...(components.length ? { components } : {}) };
}

type Waba = { wabaId: string; accessToken: string };

export async function submitWhatsAppTemplate(
  graph: GraphClient,
  waba: Waba,
  t: TemplateDefinition,
  headerFile?: { bytes: Uint8Array; mimeType: string; fileName: string } | null,
) {
  const handle = headerFile ? await graph.resumableUpload(waba.accessToken, headerFile) : null;
  const body = buildWhatsAppTemplate(t, handle);
  try {
    const res = await graph.request<{ id?: string; status?: string; category?: string }>(
      "POST",
      `${waba.wabaId}/message_templates`,
      waba.accessToken,
      body,
      { timeoutMs: 60_000 },
    );
    if (!res.id) throw new Error("WhatsApp accepted the template but returned no id");
    return {
      externalId: res.id,
      status: whatsappTemplateStatus(res.status),
      purpose: whatsappPurpose(res.category),
    };
  } catch (err) {
    // The answer got lost (Meta can be slow to create templates), or a retry found the name taken
    // because the first try did get through: find it on the business account instead of failing.
    const lost = err instanceof GraphUncertainError;
    const exists = err instanceof GraphError && err.details?.error_subcode === TEMPLATE_EXISTS;
    if (!lost && !exists) throw err;
    for (let attempt = 0; attempt < 3; attempt++) {
      const found = await findWhatsAppTemplate(graph, waba, body.name, body.language);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 3_000));
    }
    throw err;
  }
}

/** Meta's error subcode for "a template with this name and language already exists". */
const TEMPLATE_EXISTS = 2388024;

/** A template on the business account by name and language, with its review state. */
export async function findWhatsAppTemplate(graph: GraphClient, waba: Waba, name: string, language: string) {
  const q = new URLSearchParams({ name, fields: "id,name,language,status,category", limit: "50" });
  const res = await graph.request<{
    data?: { id: string; name: string; language: string; status?: string; category?: string }[];
  }>("GET", `${waba.wabaId}/message_templates?${q}`, waba.accessToken);
  const hit = (res.data ?? []).find((x) => x.name === name && x.language === language);
  return hit
    ? {
        externalId: hit.id,
        status: whatsappTemplateStatus(hit.status),
        purpose: whatsappPurpose(hit.category),
      }
    : null;
}

/**
 * Whether Meta's copy already reads like this one (examples aside). Null when that can't be told: a
 * picture, video or file header may be a new file, and Meta writes authentication text itself.
 */
function sameComponents(theirs: MetaComponent[] | undefined, t: TemplateDefinition): boolean | null {
  const media = t.content.header && t.content.header.kind !== "text";
  if (!theirs || media || t.purpose === "login") return null;
  const plain = (parts: MetaComponent[]) =>
    JSON.stringify(
      ["HEADER", "BODY", "FOOTER", "BUTTONS"].map((type) => {
        const c = parts.find((x) => x.type === type);
        if (!c) return null;
        const buttons = (c.buttons ?? []).map((b) => [
          b.type,
          b.text,
          b.url ?? "",
          (b.phone_number ?? "").replace(/\D/g, ""),
        ]);
        return [(c.text ?? "").replace(/\r\n/g, "\n").trim(), buttons];
      }),
    );
  return plain(theirs) === plain(buildWhatsAppTemplate(t).components as MetaComponent[]);
}

/**
 * Editing sends the new version for review. The name never changes. WhatsApp only takes edits of
 * approved, rejected and paused templates, so its state is read first. An approved one keeps the category
 * WhatsApp gave it, which can be another than was asked for (utility approved as marketing): the edit
 * carries that one, and it's returned so Relay shows the same. The edit must carry the category and parameter_format along with the components: without
 * them WhatsApp answers "The status for this message template can't be changed" (subcode 2388039).
 * Meta can take the edit and answer late, so a retry first looks whether the text is already there.
 */
export async function updateWhatsAppTemplate(
  graph: GraphClient,
  accessToken: string,
  templateId: string,
  t: TemplateDefinition,
  headerFile?: { bytes: Uint8Array; mimeType: string; fileName: string } | null,
): Promise<{ status: TemplateStatus; purpose: TemplatePurpose | null }> {
  const now = await graph.request<{ status?: string; category?: string; components?: MetaComponent[] }>(
    "GET",
    `${templateId}?fields=status,category,components`,
    accessToken,
  );
  const theirs = whatsappPurpose(now.category);
  const settled = now.status === "APPROVED" || now.status === "PAUSED";
  if (settled && theirs && theirs !== t.purpose && (theirs === "login" || t.purpose === "login"))
    throw new Error(
      "WhatsApp doesn't let an approved template change to or from Authentication. Duplicate the template and send the copy.",
    );
  const version: TemplateDefinition = settled && theirs ? { ...t, purpose: theirs } : t;
  const recategorized = !!theirs && theirs !== version.purpose;
  // Already there: an earlier try got through, or nothing changed (an approved one has few edits a month).
  const open = now.status === "PENDING" || now.status === "APPROVED";
  if (open && !recategorized && sameComponents(now.components, version))
    return { status: whatsappTemplateStatus(now.status), purpose: version.purpose };
  if (now.status === "PENDING")
    throw new Error("WhatsApp is still reviewing the last version. Wait for its answer, then change it.");
  const handle = headerFile ? await graph.resumableUpload(accessToken, headerFile) : null;
  // The name and language are fixed; everything else goes (authentication has no parameter_format).
  const { name: _name, language: _language, ...edit } = buildWhatsAppTemplate(version, handle);
  await graph.request("POST", templateId, accessToken, edit, { timeoutMs: 60_000 });
  return { status: "in_review", purpose: version.purpose };
}

/** How a template stands at Meta right now, and whether the text there is this one (null: can't tell). */
export async function checkWhatsAppTemplate(
  graph: GraphClient,
  accessToken: string,
  templateId: string,
  t: TemplateDefinition,
): Promise<{
  status: TemplateStatus;
  reason: string | null;
  same: boolean | null;
  purpose: TemplatePurpose | null;
}> {
  const now = await graph.request<{
    status?: string;
    category?: string;
    rejected_reason?: string;
    components?: MetaComponent[];
  }>("GET", `${templateId}?fields=status,category,rejected_reason,components`, accessToken);
  return {
    status: whatsappTemplateStatus(now.status),
    reason: whatsappReason(now.rejected_reason),
    same: sameComponents(now.components, t),
    purpose: whatsappPurpose(now.category),
  };
}

export async function deleteWhatsAppTemplate(
  graph: GraphClient,
  waba: Waba,
  templateId: string,
  slug: string,
) {
  const q = new URLSearchParams({ name: slug, hsm_id: templateId });
  await graph.request("DELETE", `${waba.wabaId}/message_templates?${q}`, waba.accessToken);
}

export async function listWhatsAppTemplates(graph: GraphClient, waba: Waba) {
  const out: ReturnType<typeof parseWhatsAppTemplate>[] = [];
  let path = `${waba.wabaId}/message_templates?fields=id,name,language,status,category,rejected_reason,components&limit=100`;
  for (let page = 0; page < 20 && path; page++) {
    const res = await graph.request<{
      data?: Parameters<typeof parseWhatsAppTemplate>[0][];
      paging?: { next?: string; cursors?: { after?: string } };
    }>("GET", path, waba.accessToken);
    out.push(...(res.data ?? []).map(parseWhatsAppTemplate));
    const after = res.paging?.next ? res.paging.cursors?.after : undefined;
    path = after
      ? `${waba.wabaId}/message_templates?fields=id,name,language,status,category,rejected_reason,components&limit=100&after=${after}`
      : "";
  }
  return out;
}
