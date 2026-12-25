import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { templateLibrary } from "@relay/core/template-library";
import {
  authContent,
  checkTemplate,
  linkButtonFields,
  slugify,
  type TemplateDefinition,
  templateMessageContent,
  templateVariables,
} from "@relay/core/templates";
import { createGraphClient } from "../src/meta/graph";
import { whatsappCapabilities } from "../src/whatsapp/capabilities";
import { subscribeApp } from "../src/whatsapp/onboarding";
import { parseWhatsAppWebhook } from "../src/whatsapp/parse";
import { buildWhatsAppSendBody } from "../src/whatsapp/send";
import {
  buildWhatsAppTemplate,
  parseWhatsAppTemplate,
  updateWhatsAppTemplate,
} from "../src/whatsapp/templates";
import { WABA } from "./fixtures";

const reminder: TemplateDefinition = {
  slug: "appointment_reminder",
  language: "en",
  purpose: "updates",
  content: {
    header: { kind: "text", text: "Appointment reminder" },
    body: "Hi {{customer_name}}, your visit is on {{ date }} at our clinic. Reply to confirm.",
    footer: "Reply STOP to stop reminders",
    buttons: [
      { kind: "reply", text: "Confirm" },
      { kind: "link", text: "Directions", url: "https://maps.example.com" },
      { kind: "call", text: "Call us", phone: "+971 4 123 4567" },
    ],
  },
  variables: [
    { name: "customer_name", example: "Sara" },
    { name: "date", example: "Saturday" },
  ],
};

describe("WhatsApp templates", () => {
  it("builds Meta's create body with named parameters and examples", () => {
    const body = buildWhatsAppTemplate(reminder) as {
      category: string;
      parameter_format: string;
      components: Record<string, unknown>[];
    };
    assert.equal(body.category, "UTILITY");
    assert.equal(body.parameter_format, "named");
    const [header, main, footer, buttons] = body.components;
    assert.deepEqual(header, { type: "HEADER", format: "TEXT", text: "Appointment reminder" });
    assert.equal(
      main?.text,
      "Hi {{customer_name}}, your visit is on {{date}} at our clinic. Reply to confirm.",
    );
    assert.deepEqual(
      (main?.example as { body_text_named_params: unknown[] } | undefined)?.body_text_named_params,
      [
        { param_name: "customer_name", example: "Sara" },
        { param_name: "date", example: "Saturday" },
      ],
    );
    assert.equal(footer?.text, "Reply STOP to stop reminders");
    assert.deepEqual(buttons?.buttons, [
      { type: "QUICK_REPLY", text: "Confirm" },
      { type: "URL", text: "Directions", url: "https://maps.example.com" },
      { type: "PHONE_NUMBER", text: "Call us", phone_number: "+97141234567" },
    ]);
  });

  it("uses an uploaded handle for a picture header", () => {
    const body = buildWhatsAppTemplate(
      { ...reminder, content: { ...reminder.content, header: { kind: "image", attachmentId: "att_1" } } },
      "4::aGVsbG8=",
    ) as { components: Record<string, unknown>[] };
    assert.deepEqual(body.components[0], {
      type: "HEADER",
      format: "IMAGE",
      example: { header_handle: ["4::aGVsbG8="] },
    });
  });

  it("reads a template made in WhatsApp Manager back into Relay's shape", () => {
    const parsed = parseWhatsAppTemplate({
      id: "991",
      name: "hello_world",
      language: "en_US",
      status: "APPROVED",
      category: "UTILITY",
      components: [
        { type: "HEADER", format: "TEXT", text: "Hello World" },
        { type: "BODY", text: "Welcome and congratulations!!" },
        { type: "FOOTER", text: "WhatsApp Business Platform sample message" },
      ],
    });
    assert.equal(parsed.status, "ready");
    assert.equal(parsed.definition.slug, "hello_world");
    assert.equal(parsed.definition.purpose, "updates");
    assert.deepEqual(parsed.definition.content.header, { kind: "text", text: "Hello World" });
  });

  it("turns the review webhook into a channel-agnostic event with a plain reason", () => {
    const events = parseWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: WABA,
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "REJECTED",
                message_template_id: 1234567,
                message_template_name: "spring_sale",
                message_template_language: "en",
                reason: "INCORRECT_CATEGORY",
              },
            },
          ],
        },
      ],
    });
    assert.equal(events.length, 1);
    const e = events[0] as { kind: string; templateExternalId: string; status: string; reason: string };
    assert.equal(e.kind, "template.status_changed");
    assert.equal(e.templateExternalId, "1234567");
    assert.equal(e.status, "needs_changes");
    assert.match(e.reason, /Marketing/);
  });

  it("sends a template with named values and a picture header", () => {
    const body = buildWhatsAppSendBody(
      { kind: "direct", phone: "15550001111", userId: null },
      {
        type: "template",
        name: "appointment_reminder",
        language: "en",
        values: { customer_name: "Sara", date: "Saturday" },
        headerMedia: { kind: "image", providerMediaId: "media.1" },
      },
      "msg_1",
    );
    assert.equal(body.type, "template");
    assert.deepEqual(body.template, {
      name: "appointment_reminder",
      language: { code: "en" },
      components: [
        { type: "header", parameters: [{ type: "image", image: { id: "media.1" } }] },
        {
          type: "body",
          parameters: [
            { type: "text", parameter_name: "customer_name", text: "Sara" },
            { type: "text", parameter_name: "date", text: "Saturday" },
          ],
        },
      ],
    });
  });
});

describe("Template rules", () => {
  const limits = whatsappCapabilities.templates;
  if (!limits) throw new Error("WhatsApp must support templates");

  it("accepts every ready-made library template", () => {
    for (const t of templateLibrary) {
      assert.deepEqual(
        checkTemplate({ name: t.name, content: t.content, variables: t.variables }, limits),
        [],
        t.key,
      );
    }
  });

  /** The problems as "where: what". */
  const problems = (
    content: Partial<TemplateDefinition["content"]>,
    variables: Record<string, string> = {},
  ) =>
    checkTemplate(
      {
        name: "x",
        content: { header: null, body: "Hello there, see you soon.", footer: null, buttons: [], ...content },
        variables: Object.entries(variables).map(([name, example]) => ({ name, example })),
      },
      limits,
    ).map((i) => `${i.key}: ${i.message}`);

  it("points each problem at the exact control to fix", () => {
    const found = problems({
      header: { kind: "image", attachmentId: null },
      body: "Hi {{customer_name}}, your order {{order_number}} is ready to collect now.",
      buttons: [
        { kind: "link", text: "Open", url: "https://" },
        { kind: "link", text: "", url: "shop" },
        { kind: "call", text: "Call us", phone: "0501234567" },
      ],
    });
    assert.deepEqual(
      found.map((f) => f.split(":")[0]),
      [
        "header",
        "button.0.url",
        "button.1.text",
        "button.1.url",
        "button.2.phone",
        "example.customer_name",
        "example.order_number",
      ],
    );
    assert.match(found[0] ?? "", /Add the picture/);
    assert.match(found[1] ?? "", /Add the web address/);
    assert.match(found[5] ?? "", /“Customer name”/);
  });

  it("catches details typed wrongly, and shows how to write them", () => {
    assert.match(
      problems({ body: "Hi {{Customer Name}}, see you soon." }).join(),
      /like \{\{customer_name\}\}/,
    );
    assert.match(problems({ body: "Hi {{date}, see you soon." }).join(), /isn't closed/);
    assert.match(problems({ body: "Hi {{ }}, see you soon." }).join(), /empty detail/);
    assert.match(problems({ body: "Hi there, see you on {{date}}." }, { date: "x" }).join(), /can't end/);
  });

  it("knows Meta's limits on headers and buttons", () => {
    const text = (t: string) => problems({ header: { kind: "text", text: t } }, { a: "x", b: "x" }).join();
    assert.match(text("{{a}} and {{b}} news"), /only one detail/);
    assert.match(text("*Big* news"), /formatting/);
    assert.equal(text("News_for you, 100%!"), "");
    const link = (n: number) => ({ kind: "link" as const, text: `L${n}`, url: "https://x.com" });
    const reply = { kind: "reply" as const, text: "Yes" };
    const call = { kind: "call" as const, text: "Call", phone: "+971 4 123 4567" };
    assert.match(problems({ buttons: [link(1), link(2), link(3)] }).join(), /at most 2 link buttons/);
    assert.match(problems({ buttons: [call, call] }).join(), /at most 1 call button\./);
    assert.match(problems({ buttons: [reply, link(1), reply] }).join(), /quick replies together/);
    assert.deepEqual(problems({ buttons: [link(1), call, reply] }), []);
    assert.match(problems({ footer: "Bye {{name}}" }).join(), /footer can't contain/);
  });

  it("explains common mistakes in plain words", () => {
    const issues = checkTemplate(
      {
        name: "x",
        content: {
          header: null,
          body: "{{name}} {{date}}",
          footer: null,
          buttons: [{ kind: "link", text: "Go", url: "example" }],
        },
        variables: [{ name: "name", example: "" }],
      },
      limits,
    ).map((i) => i.message);
    assert.ok(issues.some((m) => m.includes("can't start with a detail")));
    assert.ok(issues.some((m) => m.includes("between two details")));
    assert.ok(issues.some((m) => m.includes("example for “Name”")));
    assert.ok(issues.some((m) => m.includes("full web address")));
  });

  it("won't mix numbered and named details, or skip a number", () => {
    const issues = (body: string, names: string[]) =>
      checkTemplate(
        {
          name: "x",
          content: { header: null, body, footer: null, buttons: [] },
          variables: names.map((name) => ({ name, example: "x" })),
        },
        limits,
      ).map((i) => i.message);
    assert.ok(
      issues("Hello {{1}}, your order for {{name}} is ready to collect now.", ["1", "name"]).some((m) =>
        m.includes("not both"),
      ),
    );
    assert.ok(
      issues("Hello {{1}}, your order {{3}} is ready to collect now please.", ["1", "3"]).some((m) =>
        m.includes("without gaps"),
      ),
    );
    assert.deepEqual(issues("Hello {{2}}, your order {{1}} is ready to collect now please.", ["1", "2"]), []);
  });

  it("makes channel-safe names", () => {
    assert.equal(slugify("Appointment reminder!"), "appointment_reminder");
    assert.equal(slugify("Café — offre spéciale"), "cafe_offre_speciale");
  });
});

describe("Authentication templates", () => {
  const def: TemplateDefinition = {
    slug: "login_code",
    language: "en",
    purpose: "login",
    content: authContent({ securityNote: true, expiresInMinutes: 10, buttonText: "Copy code" }),
    variables: [{ name: "code", example: "482913" }],
  };

  it("publishes only the settings; Meta writes the text", () => {
    assert.deepEqual(buildWhatsAppTemplate(def), {
      name: "login_code",
      language: "en",
      category: "AUTHENTICATION",
      components: [
        { type: "BODY", add_security_recommendation: true },
        { type: "FOOTER", code_expiration_minutes: 10 },
        { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy code" }] },
      ],
    });
  });

  it("sends the code in the body and the copy button", () => {
    const body = buildWhatsAppSendBody(
      { kind: "direct", phone: "15550001111", userId: null },
      { type: "template", name: "login_code", language: "en", values: { code: "482913" }, auth: true },
      "msg_1",
    );
    assert.deepEqual(body.template, {
      name: "login_code",
      language: { code: "en" },
      components: [
        { type: "body", parameters: [{ type: "text", text: "482913" }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "482913" }] },
      ],
    });
  });

  it("reads an authentication template from Meta back into settings", () => {
    const parsed = parseWhatsAppTemplate({
      id: "77",
      name: "login_code",
      language: "en",
      status: "APPROVED",
      category: "AUTHENTICATION",
      components: [
        { type: "BODY", text: "{{1}} is your verification code. For your security, do not share this code." },
        { type: "FOOTER", text: "This code expires in 10 minutes." },
        { type: "BUTTONS", buttons: [{ type: "URL", text: "Copy code" }] },
      ],
    });
    assert.deepEqual(parsed.definition.content.auth, {
      securityNote: true,
      expiresInMinutes: 10,
      buttonText: "Copy code",
    });
    assert.equal(parsed.definition.purpose, "login");
  });
});

describe("Numbered details ({{1}})", () => {
  const def: TemplateDefinition = {
    slug: "ff_wallet_low_balance",
    language: "en",
    purpose: "updates",
    content: {
      header: { kind: "text", text: "Alert for {{1}}" },
      body: "Low balance alert for {{1}}: your wallet has {{2}} credits left, below your limit of {{3}} credits. Recharge now.",
      footer: null,
      buttons: [],
    },
    variables: [
      { name: "1", example: "Acme Retail" },
      { name: "2", example: "820.50" },
      { name: "3", example: "1,000.00" },
    ],
  };

  it("submits them in Meta's positional format, examples in number order", () => {
    const body = buildWhatsAppTemplate(def) as unknown as {
      parameter_format: string;
      components: { type: string; example?: unknown }[];
    };
    assert.equal(body.parameter_format, "positional");
    assert.deepEqual(body.components.find((c) => c.type === "HEADER")?.example, {
      header_text: ["Acme Retail"],
    });
    assert.deepEqual(body.components.find((c) => c.type === "BODY")?.example, {
      body_text: [["Acme Retail", "820.50", "1,000.00"]],
    });
  });

  it("keeps named details named", () => {
    const body = buildWhatsAppTemplate({
      ...def,
      content: { ...def.content, header: null, body: "Hi {{name}}, your order is ready to collect today." },
      variables: [{ name: "name", example: "Asha" }],
    }) as unknown as { parameter_format: string; components: { type: string; example?: unknown }[] };
    assert.equal(body.parameter_format, "named");
    assert.deepEqual(body.components.find((c) => c.type === "BODY")?.example, {
      body_text_named_params: [{ param_name: "name", example: "Asha" }],
    });
  });

  it("reads numbered examples back from Meta", () => {
    const parsed = parseWhatsAppTemplate({
      id: "88",
      name: "ff_wallet_low_balance",
      language: "en",
      status: "APPROVED",
      category: "UTILITY",
      components: [
        {
          type: "BODY",
          text: "Hi {{1}}, you have {{2}} credits left.",
          example: { body_text: [["Acme", "820"]] },
        },
      ],
    });
    assert.deepEqual(parsed.definition.variables, [
      { name: "1", example: "Acme" },
      { name: "2", example: "820" },
    ]);
  });
});

describe("Dynamic links (Meta's {{1}} at the end of a link)", () => {
  const chat: TemplateDefinition = {
    slug: "chat_follow_up",
    language: "en",
    purpose: "updates",
    content: {
      header: null,
      body: "Hi {{customer_name}}, your agent replied to your question. Open the chat to read it.",
      footer: null,
      buttons: [
        { kind: "reply", text: "Thanks" },
        { kind: "link", text: "Open chat", url: "https://app.dev.flowflex.ai/chat?id={{1}}" },
      ],
    },
    variables: [
      { name: "customer_name", example: "Sara" },
      { name: "link_1", example: "c_8f2k" },
    ],
  };
  const limits = whatsappCapabilities.templates;
  if (!limits) throw new Error("WhatsApp must support templates");

  it("keeps the link's value as link_1, a detail the sender fills in, and accepts the template", () => {
    assert.deepEqual(templateVariables(chat.content), ["customer_name", "link_1"]);
    assert.deepEqual(
      checkTemplate({ name: "Chat", content: chat.content, variables: chat.variables }, limits),
      [],
    );
  });

  it("submits the link as written, with the whole example address", () => {
    const body = buildWhatsAppTemplate(chat) as { components: { type: string; buttons?: unknown[] }[] };
    const buttons = body.components.find((c) => c.type === "BUTTONS")?.buttons;
    assert.deepEqual(buttons?.[1], {
      type: "URL",
      text: "Open chat",
      url: "https://app.dev.flowflex.ai/chat?id={{1}}",
      example: ["https://app.dev.flowflex.ai/chat?id=c_8f2k"],
    });
  });

  it("sends the value in the link's button, not in the body", () => {
    const content = templateMessageContent(
      { id: "tpl_1", name: "Chat", slug: chat.slug, language: "en", content: chat.content },
      { customer_name: "Sara", link_1: "c_77" },
    );
    assert.deepEqual(content.linkButtons, [{ index: 1, value: "c_77" }]);
    const body = buildWhatsAppSendBody(
      { kind: "direct", phone: "15550001111", userId: null },
      {
        type: "template",
        name: chat.slug,
        language: "en",
        values: { customer_name: "Sara", link_1: "c_77" },
        linkButtons: content.linkButtons as { index: number; value: string }[],
        linkOnly: content.linkOnly as string[],
      },
      "msg_1",
    );
    assert.deepEqual((body.template as { components: unknown[] }).components, [
      { type: "body", parameters: [{ type: "text", parameter_name: "customer_name", text: "Sara" }] },
      { type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "c_77" }] },
    ]);
  });

  it("works next to a numbered body, and numbers two dynamic links link_1 and link_2", () => {
    const two = {
      ...chat.content,
      body: "Hi {{1}}, your order {{2}} has shipped. Track it or see the invoice below.",
      buttons: [
        { kind: "link" as const, text: "Track", url: "https://x.com/track/{{1}}" },
        { kind: "link" as const, text: "Invoice", url: "https://x.com/invoice/{{ 1 }}" },
      ],
    };
    assert.deepEqual(templateVariables(two), ["1", "2", "link_1", "link_2"]);
    assert.deepEqual(linkButtonFields(two, { "1": "Sara", "2": "A9", link_1: "t9", link_2: "i9" }), {
      linkButtons: [
        { index: 0, value: "t9" },
        { index: 1, value: "i9" },
      ],
      linkOnly: ["link_1", "link_2"],
    });
    assert.deepEqual(linkButtonFields(reminder.content, {}), {}, "fixed links need nothing");
  });

  it("explains anything other than one {{1}} at the very end", () => {
    const check = (url: string) =>
      checkTemplate(
        {
          name: "x",
          content: { ...chat.content, buttons: [{ kind: "link", text: "Open", url }] },
          variables: [
            { name: "customer_name", example: "Sara" },
            { name: "link_1", example: "1" },
          ],
        },
        limits,
      ).map((i) => i.message);
    const hint = /end it with \{\{1\}\}/;
    assert.match(check("https://x.com/{{1}}/view").join(" "), hint);
    assert.match(check("https://x.com/{{chat_id}}").join(" "), hint);
    assert.match(check("https://x.com/{{1}}{{2}}").join(" "), hint);
    assert.deepEqual(check("https://x.com/chat?id={{1}}"), []);
    assert.deepEqual(check("https://x.com/fixed"), []);
  });

  it("reads Meta's {{1}} link back as written, with its example under link_1", () => {
    const parsed = parseWhatsAppTemplate({
      id: "9",
      name: "chat_follow_up",
      language: "en",
      status: "APPROVED",
      category: "UTILITY",
      components: [
        { type: "BODY", text: "Hi {{1}}, your agent replied.", example: { body_text: [["Sara"]] } },
        {
          type: "BUTTONS",
          buttons: [
            {
              type: "URL",
              text: "Open chat",
              url: "https://app.dev.flowflex.ai/chat?id={{1}}",
              example: ["https://app.dev.flowflex.ai/chat?id=c_8f2k"],
            },
          ],
        },
      ],
    });
    assert.deepEqual(parsed.definition.content.buttons[0], {
      kind: "link",
      text: "Open chat",
      url: "https://app.dev.flowflex.ai/chat?id={{1}}",
    });
    assert.deepEqual(parsed.definition.variables, [
      { name: "1", example: "Sara" },
      { name: "link_1", example: "c_8f2k" },
    ]);
  });
});

describe("Subscribing to a business account", () => {
  it("asks for category changes too, and does without them rather than fail to connect", async () => {
    const connect = async (refuse: boolean, status = 400) => {
      const lists: string[][] = [];
      const graph = createGraphClient({
        baseUrl: "https://graph.test",
        version: "v23.0",
        fetch: (async (_url: string, init: RequestInit) => {
          const list = JSON.parse(String(init.body)).subscribed_fields as string[];
          lists.push(list);
          return refuse && list.includes("template_category_update")
            ? Response.json({ error: { message: "Invalid parameter", code: 100 } }, { status })
            : Response.json({ success: true });
        }) as typeof fetch,
      });
      return { fields: await subscribeApp(graph, "waba", "token", false), lists };
    };
    const all = await connect(false);
    assert.equal(all.lists.length, 1);
    assert.ok(all.fields.includes("template_category_update"));
    const less = await connect(true);
    assert.equal(less.lists.length, 2);
    assert.ok(!less.fields.includes("template_category_update") && less.fields.includes("messages"));
  });
});

describe("Editing a WhatsApp template", () => {
  /** A Meta that has the template in this state, and keeps what is posted to it. */
  const meta = (state: { status: string; category: string; components?: unknown[] }) => {
    const posted: Record<string, unknown>[] = [];
    const graph = createGraphClient({
      baseUrl: "https://graph.test",
      version: "v23.0",
      fetch: (async (_url: string, init: RequestInit) => {
        if (init.method === "GET") return Response.json({ id: "9", ...state });
        posted.push(JSON.parse(String(init.body)));
        return Response.json({ success: true });
      }) as typeof fetch,
    });
    return { posted, edit: (t: TemplateDefinition) => updateWhatsAppTemplate(graph, "token", "9", t) };
  };

  it("sends the category and parameter format with the new text: Meta refuses an edit without them", async () => {
    const m = meta({ status: "APPROVED", category: "UTILITY" });
    assert.deepEqual(await m.edit(reminder), { status: "in_review", purpose: "updates" });
    const { components, ...rest } = m.posted[0] ?? {};
    assert.deepEqual(rest, { category: "UTILITY", parameter_format: "named" });
    assert.deepEqual(components, buildWhatsAppTemplate(reminder).components);
  });

  it("changes the purpose of a rejected template; an approved one keeps the category Meta gave it", async () => {
    const rejected = meta({ status: "REJECTED", category: "UTILITY" });
    await rejected.edit({ ...reminder, purpose: "marketing" });
    assert.equal(rejected.posted[0]?.category, "MARKETING");

    // Sent as utility, approved as marketing: the edit goes through as marketing.
    for (const status of ["APPROVED", "PAUSED"]) {
      const moved = meta({ status, category: "MARKETING" });
      assert.deepEqual(await moved.edit(reminder), { status: "in_review", purpose: "marketing" });
      assert.equal(moved.posted[0]?.category, "MARKETING");
    }
    // Code templates have wording of their own.
    const code = meta({ status: "APPROVED", category: "AUTHENTICATION" });
    await assert.rejects(code.edit(reminder), /to or from Authentication/);
    assert.equal(code.posted.length, 0);
  });

  it("a retry after Meta took the edit but answered late finds it in review, and sends nothing", async () => {
    const { components } = buildWhatsAppTemplate(reminder);
    const pending = meta({ status: "PENDING", category: "UTILITY", components });
    assert.deepEqual(await pending.edit(reminder), { status: "in_review", purpose: "updates" });
    const approved = meta({ status: "APPROVED", category: "UTILITY", components });
    assert.deepEqual(await approved.edit(reminder), { status: "ready", purpose: "updates" });
    assert.equal(pending.posted.length + approved.posted.length, 0);
  });

  it("says to wait while a different version is still in review", async () => {
    const { components } = buildWhatsAppTemplate({
      ...reminder,
      content: { ...reminder.content, body: "Another text for {{customer_name}} on {{date}}." },
    });
    const m = meta({ status: "PENDING", category: "UTILITY", components });
    await assert.rejects(m.edit(reminder), /still reviewing/);
    assert.equal(m.posted.length, 0);
  });
});
