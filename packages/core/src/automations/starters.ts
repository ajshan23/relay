import {
  type AutomationDefinition,
  type AutomationEdge,
  type AutomationNode,
  emptyDefinition,
} from "./definition";

/*
 * Ready-made automations offered when creating one. Each is a complete, valid definition the business
 * then edits (texts, options, hours). Keep them short: they're examples to adapt, not finished bots.
 *
 * With `business` (what Relay already knows about it) the ad lead and feedback ones come out filled in
 * with no example words left, so they can be switched on as they are.
 */

export type StarterBusiness = {
  name: string;
  sells: "service" | "product" | "menu_item" | null;
  /** What it sells, the most important first. */
  offers: string[];
  /** The live AI agent that carries on the chat, if there is one. */
  agentId: string | null;
};

export type Starter = {
  id: string;
  name: string;
  description: string;
  build: (opts: { timezone: string; business?: StarterBusiness | null }) => AutomationDefinition;
};

const n = (id: string, type: string, config: Record<string, unknown>): AutomationNode => ({
  id,
  type,
  version: 1,
  config,
});
let edgeSeq = 0;
const e = (source: string, sourceHandle: string, target: string): AutomationEdge => ({
  id: `e${++edgeSeq}`,
  source,
  sourceHandle,
  target,
});
const ask = (
  text: string,
  saveAs: string,
  options: string[] | null,
  extra: Partial<{ timeoutMinutes: number; format: string; retryText: string }> = {},
) => ({
  text,
  answer: options
    ? { type: "buttons", options: options.map((title, i) => ({ id: `a${i + 1}`, title })) }
    : { type: "text", format: extra.format ?? "any" },
  saveAs,
  retries: 2,
  retryText: extra.retryText ?? (options ? "Please pick one of the options." : "Sorry, I didn't get that."),
  timeoutMinutes: extra.timeoutMinutes ?? 1440,
});

/** Words from outside (a business's name, a service) as plain text: they never become a {{variable}}. */
const plain = (s: string) => s.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();

/**
 * What a business sells as options to tap. WhatsApp shows up to 3 options as buttons (20 characters each)
 * and more as a list (24), so a name that's too long loses its extra part ("Teeth whitening (1 hour)")
 * or is left out: half a word on a button looks broken.
 */
export function offerOptions(offers: string[], other = "Something else"): string[] {
  const seen = new Set([other.toLowerCase()]);
  const names = offers.flatMap((o) => {
    const whole = plain(o);
    const short = whole.length <= 20 ? whole : plain(whole.split(/\s*[([:,–—|]\s*|\s+-\s+/)[0] ?? "");
    const key = short.toLowerCase();
    if (short.length < 2 || short.length > 24 || seen.has(key)) return [];
    seen.add(key);
    return [short];
  });
  if (names.length >= 3) return [...names.slice(0, 5), other];
  const buttons = names.filter((x) => x.length <= 20);
  return buttons.length ? [...buttons, other] : [];
}

/** People from an ad: what they want, from the business's own list, then its AI agent or team takes over. */
function filledAdLead(b: StarterBusiness): AutomationDefinition {
  const def = emptyDefinition({ type: "ad_click" });
  const options = offerOptions(b.offers);
  const hello = `Hi {{contact.first_name|there}}! Thanks for your message to ${plain(b.name)}. What are you interested in?`;
  const interest = ask(hello, "interest", options.length ? options : null, {
    ...(options.length ? { retryText: "Tap one of the options, or just ask your question." } : {}),
  });
  const next = b.agentId ? "agent" : "when";
  def.nodes = [
    // One try is enough: whoever takes over reads what they wrote.
    n("interest", "ask_question", { ...interest, retries: 1 }),
    ...(b.agentId
      ? [n("agent", "hand_to_ai", { agentId: b.agentId, greeting: "" })]
      : [
          n(
            "when",
            "ask_question",
            ask("When is a good time for a quick call?", "call_time", ["Morning", "Afternoon", "Evening"]),
          ),
          n("thanks", "send_message", {
            text: "Perfect, we'll call you in the {{answers.call_time}}.",
            media: null,
          }),
          n("human", "handoff", {
            userId: null,
            note: "Ad lead: wants {{answers.interest|something else, see the chat}}. Good time to call: {{answers.call_time|not said}}.",
          }),
        ]),
    n("end", "end", {}),
  ];
  def.edges = [
    e("trigger", "next", "interest"),
    ...(options.length
      ? options.map((_, i) => e("interest", `opt:a${i + 1}`, next))
      : [e("interest", "next", next)]),
    e("interest", "invalid", next),
    e("interest", "no_reply", "end"),
    ...(b.agentId
      ? []
      : [
          ...["opt:a1", "opt:a2", "opt:a3"].map((h) => e("when", h, "thanks")),
          e("when", "invalid", "human"),
          e("when", "no_reply", "human"),
          e("thanks", "next", "human"),
        ]),
  ];
  return def;
}

const after = { service: "your visit to", product: "your order from", menu_item: "your meal at" };

/** How it went; an unhappy customer goes to a person at once. */
function filledFeedback(b: StarterBusiness): AutomationDefinition {
  const def = emptyDefinition({ type: "run_from_chat" });
  def.rules = { ...def.rules, skipIfAssigned: false, stopOnAgentReply: false };
  def.nodes = [
    n(
      "rate",
      "ask_question",
      ask(
        `Hi {{contact.first_name|there}}! How was ${after[b.sells ?? "service"]} ${plain(b.name)}?`,
        "rating",
        ["😊 Great", "😐 Okay", "🙁 Not good"],
      ),
    ),
    n("late", "add_note", {
      text: "Couldn't ask how it went: WhatsApp only allows this within 24 hours of the customer's last message.",
    }),
    n("good", "add_note", { text: "Feedback: {{answers.rating}}." }),
    n("thanks", "send_message", { text: "Thank you, that made our day! 🙏", media: null }),
    n(
      "why",
      "ask_question",
      ask("Sorry it wasn't better. What could we have done differently?", "improve", null),
    ),
    n("sorry", "send_message", { text: "Thank you for telling us. Our team will read this.", media: null }),
    n("human", "handoff", {
      userId: null,
      note: "Feedback: {{answers.rating}}. {{answers.improve|They didn't say why.}}",
    }),
    n("end", "end", {}),
  ];
  def.edges = [
    e("trigger", "next", "rate"),
    e("rate", "opt:a1", "good"),
    e("rate", "opt:a2", "why"),
    e("rate", "opt:a3", "why"),
    e("rate", "invalid", "end"),
    e("rate", "no_reply", "end"),
    e("rate", "failed", "late"),
    e("late", "next", "end"),
    e("good", "next", "thanks"),
    e("thanks", "next", "end"),
    e("why", "next", "sorry"),
    e("why", "invalid", "human"),
    e("why", "no_reply", "human"),
    e("sorry", "next", "human"),
  ];
  return def;
}

export const starters: Starter[] = [
  {
    id: "welcome_menu",
    name: "Welcome menu",
    description: "Greets people who say hi and offers a menu: prices, booking or a person.",
    build: () => {
      const def = emptyDefinition({
        type: "message_received",
        mode: "keyword",
        keywords: ["hi", "hello", "menu"],
        match: "exact",
      });
      def.nodes = [
        n(
          "menu",
          "ask_question",
          ask("Hi {{contact.first_name|there}}! 👋 How can we help?", "choice", [
            "See prices",
            "Book a visit",
            "Talk to someone",
          ]),
        ),
        n("prices", "send_message", { text: "Here are our prices: …", media: null }),
        n("book", "send_message", { text: "You can book here: …", media: null }),
        n("human", "handoff", { userId: null, note: "Asked for a person from the welcome menu." }),
        n("end", "end", {}),
      ];
      def.edges = [
        e("trigger", "next", "menu"),
        e("menu", "opt:a1", "prices"),
        e("menu", "opt:a2", "book"),
        e("menu", "opt:a3", "human"),
        e("menu", "invalid", "human"),
        e("menu", "no_reply", "end"),
      ];
      return def;
    },
  },
  {
    id: "ad_lead",
    name: "Ad lead qualifier",
    description: "People who message from a click-to-WhatsApp ad: what they want and when to call.",
    build: ({ business }) => {
      if (business) return filledAdLead(business);
      const def = emptyDefinition({ type: "ad_click" });
      def.nodes = [
        n(
          "interest",
          "ask_question",
          ask("Thanks for your interest! What are you looking for?", "interest", [
            "Product A",
            "Product B",
            "Something else",
          ]),
        ),
        n(
          "when",
          "ask_question",
          ask("When is a good time for a quick call?", "call_time", ["Morning", "Afternoon", "Evening"]),
        ),
        n("note", "add_note", {
          text: "Ad lead: wants {{answers.interest}}, call in the {{answers.call_time}}.",
        }),
        n("thanks", "send_message", {
          text: "Perfect, we'll call you in the {{answers.call_time}}. 🙌",
          media: null,
        }),
        n("human", "handoff", { userId: null, note: "" }),
        n("end", "end", {}),
      ];
      def.edges = [
        e("trigger", "next", "interest"),
        ...["opt:a1", "opt:a2", "opt:a3"].map((h) => e("interest", h, "when")),
        e("interest", "invalid", "human"),
        e("interest", "no_reply", "end"),
        ...["opt:a1", "opt:a2", "opt:a3"].map((h) => e("when", h, "note")),
        e("when", "invalid", "note"),
        e("when", "no_reply", "note"),
        e("note", "next", "thanks"),
        e("thanks", "next", "human"),
      ];
      return def;
    },
  },
  {
    id: "after_hours",
    name: "After-hours reply",
    description: "Outside business hours, tells people when you'll be back.",
    build: ({ timezone }) => {
      const def = emptyDefinition({ type: "message_received", mode: "any" });
      def.rules = { ...def.rules, reentry: "cooldown", cooldownHours: 12 };
      def.nodes = [
        n("open", "condition", {
          match: "all",
          rules: [{ kind: "business_hours", days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00", timezone }],
        }),
        n("closed", "send_message", {
          text: "Thanks for your message! We're closed right now and will reply from 9:00 on the next working day.",
          media: null,
        }),
        n("end", "end", {}),
      ];
      def.edges = [e("trigger", "next", "open"), e("open", "yes", "end"), e("open", "no", "closed")];
      return def;
    },
  },
  {
    id: "feedback",
    name: "Feedback ask",
    description: "Run it from a chat after helping someone: a rating, and what to improve.",
    build: ({ business }) => {
      if (business) return filledFeedback(business);
      const def = emptyDefinition({ type: "run_from_chat" });
      def.rules = { ...def.rules, skipIfAssigned: false, stopOnAgentReply: false };
      def.nodes = [
        n(
          "rate",
          "ask_question",
          ask("How did we do today?", "rating", ["😊 Great", "😐 Okay", "🙁 Not good"], {
            timeoutMinutes: 720,
          }),
        ),
        n("thanks", "send_message", { text: "Thank you, that made our day! 🙏", media: null }),
        n(
          "why",
          "ask_question",
          ask("Sorry to hear that. What could we do better?", "improve", null, { timeoutMinutes: 720 }),
        ),
        n("note", "add_note", { text: "Feedback: {{answers.rating}}. {{answers.improve}}" }),
        n("end", "end", {}),
      ];
      def.edges = [
        e("trigger", "next", "rate"),
        e("rate", "opt:a1", "thanks"),
        e("rate", "opt:a2", "why"),
        e("rate", "opt:a3", "why"),
        e("rate", "invalid", "end"),
        e("rate", "no_reply", "end"),
        e("why", "next", "note"),
        e("why", "invalid", "note"),
        e("why", "no_reply", "note"),
        e("thanks", "next", "end"),
      ];
      return def;
    },
  },
];
