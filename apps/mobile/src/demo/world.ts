import type { ContactFieldDef } from "@relay/core/contacts";
import type {
  Attachment,
  CallEntry,
  ChannelSummary,
  ConversationDetail,
  Message,
  Person,
  PlannedMessage,
} from "@relay/core/inbox-types";
import type { Place } from "@relay/core/places";
import type { PushSettings } from "@relay/core/push";
import type { Agent, Gap, Lesson } from "../lib/agent";
import type { Kept } from "../lib/call-words";
import type { Category, Item } from "../lib/catalog";
import type { Tag } from "../lib/contacts";
import type { QuickReply } from "../lib/quick-replies";
import type { Template } from "../lib/templates";
import type { TodayBooking } from "../lib/today";

/*
 * The sample business: a made-up dental clinic with made-up customers, for looking around without an account or a
 * connection. server.ts answers the app from it. Everything is counted back from now, so it always looks like today.
 */

/** A file that comes with the app (files.ts). */
export type AssetName =
  | "xray"
  | "chipped"
  | "clinic"
  | "whitening"
  | "brush"
  | "guard"
  | "kids"
  | "invoice"
  | "voice"
  | "call";

/** What a customer says next, by itself, after an answer. `en`: what it means, when it isn't English. */
export type Line = { text: string; language?: string; en?: string };

export type DemoContact = {
  id: string;
  branchId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  username: string | null;
  profileName: string | null;
  tagIds: string[];
  attributes: Record<string, unknown>;
  createdAt: string;
  notes: { id: string; body: string; createdAt: string; authorName: string; authorUserId: string }[];
  /** Said no to broadcasts. */
  optedOut: string | null;
};

export type DemoChat = {
  id: string;
  branchId: string;
  channelId: string;
  contactId: string | null;
  group: ConversationDetail["group"];
  visitor: ConversationDetail["visitor"];
  /** For a chat without a contact's name. */
  title: string | null;
  status: "open" | "closed";
  closedAt: string | null;
  assigneeId: string | null;
  /** Mira is answering. */
  ai: boolean;
  handoff: { at: string; reason: string } | null;
  snoozedUntil: string | null;
  readAt: string | null;
  /** Somebody mentioned this person in a note. */
  mentioned: boolean;
  messages: Message[];
  planned: PlannedMessage[];
  next: Line[];
  /** What Mira would answer. */
  draft: string | null;
};

export type DemoCall = CallEntry & { branchId: string; kept_: Kept | null };

export type World = {
  me: { id: string; name: string; email: string };
  team: Person[];
  business: string;
  branches: { id: string; name: string; place: Place | null }[];
  channels: ChannelSummary[];
  tags: Tag[];
  fields: ContactFieldDef[];
  contacts: DemoContact[];
  chats: DemoChat[];
  /** Which language a message is in, and what it means. */
  meanings: Map<string, { language: string; en: string }>;
  files: Map<string, AssetName>;
  calls: DemoCall[];
  bookings: (TodayBooking & { branchId: string })[];
  agents: (Agent & { branchId: string })[];
  known: number;
  gaps: (Gap & { branchId: string })[];
  lessons: (Lesson & { branchId: string })[];
  categories: Category[];
  items: (Item & { categoryId: string; photo: AssetName | null })[];
  quickReplies: QuickReply[];
  templates: Template[];
  push: PushSettings | null;
};

export const ME = "u_asha";
export const KOCHI = "b_kochi";
export const CALICUT = "b_calicut";
export const MIRA = "ag_kochi";

const DAY = 24 * 60;

export function makeWorld(now: number): World {
  /** So many minutes ago. */
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  /** Today at this hour, on this phone's clock. */
  const at = (hour: number, minute = 0, day = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + day);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };

  const team: Person[] = [
    { id: ME, name: "Asha Menon", image: null },
    { id: "u_nikhil", name: "Nikhil Das", image: null },
    { id: "u_meera", name: "Meera Pillai", image: null },
  ];
  const meanings: World["meanings"] = new Map();
  const files: World["files"] = new Map();

  /* ------------------------------------------------------------------------------------ messages */

  let count = 0;
  type More = Partial<Message> & { language?: string; en?: string };
  const message = (
    direction: Message["direction"],
    sender: Message["sender"],
    min: number,
    what: string | Record<string, unknown>,
    { language, en, ...more }: More = {},
  ): Message => {
    const content = typeof what === "string" ? { type: "text", text: what } : what;
    const id = `m${++count}`;
    if (language) meanings.set(id, { language, en: en ?? "" });
    const out = direction === "outbound";
    return {
      id,
      direction,
      senderType: sender.kind,
      sender,
      type: String(content.type),
      content,
      status: out ? "read" : "received",
      error: null,
      sentAt: ago(min),
      deliveredAt: out ? ago(min) : null,
      readAt: out ? ago(min) : null,
      attachments: [],
      reactions: [],
      replyTo: null,
      receipts: null,
      ...more,
    };
  };
  const them = (
    min: number,
    what: string | Record<string, unknown>,
    more?: More,
    name: string | null = null,
  ) => message("inbound", { kind: "contact", id: null, name }, min, what, more);
  const by = (who: number, min: number, what: string | Record<string, unknown>, more?: More) =>
    message(
      "outbound",
      { kind: "user", id: team[who]?.id ?? null, name: team[who]?.name ?? null },
      min,
      what,
      more,
    );
  const us = (min: number, what: string | Record<string, unknown>, more?: More) => by(0, min, what, more);
  const mira = (min: number, what: string | Record<string, unknown>, more?: More) =>
    message("outbound", { kind: "ai_agent", id: MIRA, name: "Mira" }, min, what, more);
  const note = (who: number | "mira", min: number, text: string, handoff?: { reason: string }) =>
    (who === "mira" ? mira : (m: number, w: Record<string, unknown>) => by(who, m, w))(min, {
      type: "note",
      text,
      ...(handoff ? { handoff } : {}),
    });

  const file = (
    asset: AssetName,
    kind: string,
    mimeType: string,
    fileName: string,
    sizeBytes: number,
    size?: [width: number, height: number],
  ): Attachment => {
    const id = `f${files.size + 1}`;
    files.set(id, asset);
    return {
      id,
      kind,
      mimeType,
      fileName,
      sizeBytes,
      status: "stored",
      url: `/api/attachments/${id}`,
      hasPreview: kind === "image",
      width: size?.[0] ?? null,
      height: size?.[1] ?? null,
    };
  };
  const photo = (asset: AssetName, caption: string | null, size: [number, number]) => ({
    content: { type: "image", caption } as Record<string, unknown>,
    more: { attachments: [file(asset, "image", "image/jpeg", `${asset}.jpg`, 18_000, size)] },
  });
  const answers = (m: Message): Message["replyTo"] => ({
    id: m.id,
    type: m.type,
    text: String(m.content.text ?? m.content.caption ?? ""),
    direction: m.direction,
    senderName: m.sender.name,
  });

  /* ------------------------------------------------------------------------------------ business */

  const channel = (
    id: string,
    branchId: string,
    type: string,
    displayName: string,
    displayPhone: string | null,
    externalId: string,
  ): ChannelSummary => ({
    id,
    branchId,
    type,
    displayName,
    displayPhone,
    externalId,
    status: "active",
    settings: type === "whatsapp" ? { calling: true } : {},
    canCall: type === "whatsapp",
    canShowRead: type === "whatsapp",
  });
  const WA = "ch_wa";
  const WA2 = "ch_wa2";
  const IG = "ch_ig";
  const MAIL = "ch_mail";
  const WEB = "ch_web";
  const channels = [
    channel(WA, KOCHI, "whatsapp", "Lumen Dental", "+91 98000 11000", "1001"),
    channel(IG, KOCHI, "instagram", "lumen.dental", null, "1002"),
    channel(MAIL, KOCHI, "email", "hello@lumendental.example", null, "hello@lumendental.example"),
    channel(WEB, KOCHI, "webchat", "Website", null, "1004"),
    channel(WA2, CALICUT, "whatsapp", "Lumen Dental Calicut", "+91 98000 22000", "1005"),
  ];

  const tags: Tag[] = [
    { id: "t_vip", name: "VIP", colour: "amber" },
    { id: "t_new", name: "New patient", colour: "green" },
    { id: "t_ins", name: "Insurance", colour: "blue" },
    { id: "t_kids", name: "Family", colour: "pink" },
  ];
  const fields: ContactFieldDef[] = [
    {
      id: "fd1",
      key: "dentist",
      label: "Dentist",
      type: "select",
      options: [
        { value: "anil", label: "Dr Anil", colour: "violet" },
        { value: "rekha", label: "Dr Rekha", colour: "teal" },
      ],
      position: 0,
    },
    { id: "fd2", key: "allergies", label: "Allergies", type: "text", options: [], position: 1 },
  ];

  const contacts: DemoContact[] = [];
  const person = (
    id: string,
    name: string | null,
    o: Partial<DemoContact> & { days?: number; note?: string } = {},
  ) => {
    const { days = 40, note: words, ...rest } = o;
    const n = contacts.length + 1;
    contacts.push({
      id,
      branchId: KOCHI,
      name,
      phone: `9198000${String(n).padStart(5, "0")}`,
      email: null,
      username: null,
      profileName: name,
      tagIds: [],
      attributes: {},
      createdAt: ago(days * DAY),
      notes: words
        ? [
            {
              id: `n${n}`,
              body: words,
              createdAt: ago((days / 2) * DAY),
              authorName: "Meera Pillai",
              authorUserId: "u_meera",
            },
          ]
        : [],
      optedOut: null,
      ...rest,
    });
    return id;
  };

  const chats: DemoChat[] = [];
  const chat = (id: string, o: Partial<DemoChat> & { read?: number | null; messages: Message[] }) => {
    const { read = 0, ...rest } = o;
    chats.push({
      id,
      branchId: KOCHI,
      channelId: WA,
      contactId: null,
      group: null,
      visitor: null,
      title: null,
      status: "open",
      closedAt: null,
      assigneeId: null,
      ai: false,
      handoff: null,
      snoozedUntil: null,
      // Everything seen, unless it says until when.
      readAt: read === null ? null : ago(read),
      mentioned: false,
      planned: [],
      next: [],
      draft: null,
      ...rest,
    });
  };

  /* --------------------------------------------------------------------------- chats in Kochi */

  const put = us(89, "I've put you down for a cleaning tomorrow at 6 with Dr Anil.");
  const xray = photo("xray", "This is the X-ray from last year", [900, 620]);
  chat("c_priya", {
    contactId: person("p_priya", "Priya Menon", {
      email: "priya@example.com",
      tagIds: ["t_vip", "t_ins"],
      attributes: { dentist: "anil", allergies: "Penicillin" },
      note: "Likes evening times. Scared of the drill, so explain every step.",
      days: 410,
    }),
    read: 60,
    messages: [
      them(3 * DAY + 40, "Hello, do you take Star Health insurance?"),
      mira(3 * DAY + 39, "Hi Priya! Yes, we take Star Health. Please bring your card when you come."),
      them(3 * DAY + 35, "👍"),
      them(95, "Hi, is tomorrow at 5 free for a cleaning?"),
      them(94, "Actually, could we make it 6?"),
      us(90, "Yes, 6 is *free* 🎉", { reactions: [{ emoji: "❤️", by: "Priya Menon" }] }),
      put,
      them(86, "Perfect, see https://lumendental.example/parking for parking?"),
      us(84, "Exactly. Park behind the building, it's free after 5."),
      them(12, xray.content, xray.more),
      them(
        10,
        {
          type: "audio",
          voice: true,
          transcript:
            "Hi, this is Priya. My tooth has started to hurt again since last night. Is there any chance to come in today after five?",
          transcriptSeconds: 9,
        },
        { attachments: [file("voice", "audio", "audio/mp4", "voice.m4a", 54_575)] },
      ),
      them(9, "Or should I just wait until tomorrow?", { replyTo: answers(put) }),
    ],
    next: [
      { text: "That's great, thank you so much! 🙏" },
      { text: "How long will it take? I have to pick up my daughter at 7." },
      { text: "Perfect. See you then 😊" },
    ],
    draft:
      "I'm sorry to hear that, Priya. Dr Anil can see you today at 5:30, so you don't have to wait until tomorrow. Shall I keep that time for you?",
  });

  chat("c_arjun", {
    contactId: person("p_arjun", "Arjun Pillai", { tagIds: ["t_new"], days: 2 }),
    read: null,
    messages: [
      them(19, "നമസ്കാരം, പല്ല് വെളുപ്പിക്കാൻ എത്ര രൂപയാകും?", {
        language: "Malayalam",
        en: "Hello, how much does teeth whitening cost?",
      }),
      them(18, "നാളെ വൈകിട്ട് 5 മണിക്ക് വരാമോ?", {
        language: "Malayalam",
        en: "Can I come tomorrow at 5 in the evening?",
      }),
      them(17, "avide parking undo?", { language: "Malayalam", en: "Is there parking there?" }),
    ],
    next: [
      { text: "ശരി, നന്ദി! നാളെ കാണാം.", language: "Malayalam", en: "Okay, thank you! See you tomorrow." },
      { text: "ok chetta 👍", language: "Malayalam", en: "Okay, brother 👍" },
    ],
    draft: "നമസ്കാരം അർജുൻ! പല്ല് വെളുപ്പിക്കാൻ ₹8,000 ആണ്. നാളെ വൈകിട്ട് 5 മണിക്ക് സമയമുണ്ട്, പാർക്കിംഗും ഉണ്ട്. ഉറപ്പിക്കട്ടെ?",
  });

  chat("c_fatima", {
    contactId: person("p_fatima", "Fatima Rasheed", { attributes: { dentist: "rekha" }, days: 90 }),
    read: 40,
    handoff: { at: ago(31), reason: "Pain after a treatment" },
    messages: [
      them(36, "Hi, I had a root canal with you yesterday"),
      them(35, "Now it hurts a lot when I bite. Is that normal?"),
      mira(
        32,
        "I'm sorry to hear that, Fatima. A little pain is normal for a day or two, but I want a dentist to look at this. I've asked the team to write to you right away.",
      ),
      note(
        "mira",
        31,
        "Mira handed this chat over: Pain after a treatment.\nRoot canal yesterday with Dr Rekha, upper left. It hurts when biting. Fatima wants to know if that's normal.",
        { reason: "Pain after a treatment" },
      ),
    ],
    next: [{ text: "Yes please, 4:30 is good" }, { text: "Thank you, doctor 🙏" }],
    draft:
      "Hi Fatima, this is Lumen Dental. Dr Rekha has read your message and would like to see you today at 4:30, to be sure all is well. Does that work?",
  });

  chat("c_rahul", {
    contactId: person("p_rahul", "Rahul Nair", { tagIds: ["t_new"], days: 1 }),
    read: 1,
    ai: true,
    messages: [
      them(9, "Do you do whitening?", {
        content: {
          type: "text",
          text: "Do you do whitening?",
          context: { adReferral: { source_type: "ad", headline: "A brighter smile in one hour" } },
        },
      }),
      mira(8, "Hi Rahul! Yes, we do. It takes about an hour and costs ₹8,000. Would you like a time?"),
      them(6, "What is free on Saturday?"),
      mira(5, "On Saturday I have 10:30, 12:00 and 16:30 with Dr Anil. Which one suits you?"),
    ],
    next: [{ text: "Great, thanks a lot!" }],
  });

  chat("c_leena", {
    channelId: IG,
    contactId: person("p_leena", "Leena Thomas", {
      phone: null,
      username: "leena.thomas",
      tagIds: ["t_kids"],
      days: 20,
    }),
    assigneeId: ME,
    read: 60,
    messages: [
      them(75, "Hi! Saw your story 😍 Is the kids' check-up offer still on?"),
      us(70, "Hi Leena! Yes, until the end of the month. How old is your little one?"),
      them(52, "She is 6. She is a bit scared of dentists though 🙈"),
    ],
    next: [
      { text: "Aww that's so nice, thank you! Saturday morning would be best." },
      { text: "See you then! 💜" },
    ],
    draft:
      "That's very normal at 6! Dr Rekha is great with children, and the first visit is just a look and a sticker. Would Saturday morning suit you?",
  });

  const invoice = file("invoice", "document", "application/pdf", "Invoice LD-1042.pdf", 47_235);
  chat("c_sam", {
    channelId: MAIL,
    contactId: person("p_sam", "Sam Varghese", { phone: null, email: "sam@varghese.example", days: 200 }),
    read: 200,
    messages: [
      them(2 * DAY, {
        type: "email",
        subject: "Invoice for December",
        text: "Hello,\n\nCould you send me the invoice for my root canal in December? I need it for my insurance.\n\nKind regards,\nSam Varghese",
      }),
      by(
        2,
        2 * DAY - 90,
        {
          type: "email",
          subject: "Re: Invoice for December",
          text: "Dear Sam,\n\nHere is your invoice. Have a good day!\n\nMeera, Lumen Dental",
        },
        { attachments: [invoice] },
      ),
      them(150, {
        type: "email",
        subject: "Re: Invoice for December",
        text: "Hi Meera,\n\nThank you. My insurance also asks for your GST number on it. Could you add that, please?\n\nSam",
      }),
    ],
    draft:
      "Hi Sam,\n\nOf course. I've added our GST number and will send you the new invoice within the hour.\n\nKind regards,\nAsha, Lumen Dental",
  });

  const callLine = (
    min: number,
    callId: string,
    o: { status: string; out?: boolean; sec?: number; by?: number; kept?: boolean },
  ) => {
    const content = {
      type: "call",
      callId,
      status: o.status,
      direction: o.out ? "outbound" : "inbound",
      durationSec: o.sec ?? null,
      transcriptReady: !!o.kept,
      ...(o.by === undefined ? {} : { [o.out ? "placedBy" : "answeredBy"]: { name: team[o.by]?.name } }),
    };
    return o.out ? us(min, content) : them(min, content);
  };
  const missedCall = callLine(47, "call_1", { status: "missed" });
  const goodCall = callLine(DAY + 130, "call_2", { status: "ended", sec: 18, by: 2, kept: true });
  chat("c_omar", {
    contactId: person("p_omar", "Omar Sheikh", { days: 60 }),
    read: 60,
    messages: [
      goodCall,
      them(DAY + 120, "Thanks Meera, Thursday at 11 then"),
      by(2, DAY + 118, "See you on Thursday, Omar!"),
      missedCall,
    ],
    next: [
      { text: "Hi, yes I called. Can I come half an hour later on Thursday?" },
      { text: "Perfect, thank you" },
    ],
    draft: "Hi Omar, sorry we missed your call! How can we help?",
  });

  const chipped = photo("chipped", "My son's tooth broke while playing football 😟", [800, 800]);
  chat("c_vishnu", {
    contactId: person("p_vishnu", "Vishnu Prasad", { tagIds: ["t_kids"], days: 5 }),
    assigneeId: "u_nikhil",
    read: 130,
    mentioned: true,
    messages: [
      them(125, chipped.content, chipped.more),
      by(1, 121, "Oh no! Does he have pain? Keep the piece in a little milk if you have it."),
      them(118, "Not much pain. We have the piece in milk"),
      by(1, 116, {
        type: "location",
        name: "Lumen Dental",
        address: "MG Road, Kochi",
        latitude: 9.9716,
        longitude: 76.2846,
      }),
      by(1, 115, "Very good! Come straight to us, we'll keep a chair free."),
      note(1, 114, `@[Asha Menon](${ME}) can you ask Dr Anil if he can see them at 12?`),
      them(108, "On our way 🙏", { reactions: [{ emoji: "👍", by: null, mine: true }] }),
      by(1, 20, "How is he feeling now?", { status: "delivered", readAt: null }),
    ],
    next: [{ text: "Much better! He is already back outside 😅 Thank you all." }],
  });

  const shown = [
    { title: "Whitening", priceText: "₹8,000" },
    { title: "Whitening kit for home", priceText: "₹2,400" },
  ];
  chat("c_sneha", {
    contactId: person("p_sneha", "Sneha Paul", {
      tagIds: ["t_vip"],
      attributes: { dentist: "anil" },
      days: 300,
    }),
    read: 0,
    messages: [
      them(190, "Hey, which whitening options do you have?"),
      mira(189, {
        type: "interactive",
        kind: "carousel",
        body: "Hi Sneha! We have two:",
        items: shown,
        cards: [
          { body: "*Whitening*\n₹8,000\nOne hour at the clinic" },
          { body: "*Whitening kit for home*\n₹2,400\n14 days" },
        ],
      }),
      them(185, "The one at the clinic please"),
      mira(184, {
        type: "interactive",
        kind: "buttons",
        body: "Good choice! When would you like to come?",
        options: [{ title: "Tomorrow 11:00" }, { title: "Tomorrow 15:00" }, { title: "Another day" }],
      }),
      them(183, { type: "button", text: "Tomorrow 11:00" }),
      mira(
        182,
        "You're booked: tomorrow at 11:00, whitening with Dr Anil. I'll remind you in the morning. ✨",
        {
          starred: true,
        },
      ),
      them(181, "🥰"),
      mira(180, "See you tomorrow, Sneha!"),
    ],
    planned: [
      {
        id: "pl_1",
        sendAt: at(8, 30, 1),
        onlyIfSilent: false,
        status: "planned",
        reason: null,
        template: false,
        preview: {
          type: "text",
          text: "Good morning Sneha! See you at 11. Please don't drink coffee before.",
          direction: "outbound",
          senderName: "Asha Menon",
        },
        by: { id: ME, name: "Asha Menon" },
      },
    ],
    next: [{ text: "Can I bring a friend along?" }],
  });

  const members: [string, string][] = [
    ["Dr Anil", "919800090001"],
    ["Dr Rekha", "919800090002"],
    ["Bright Lab", "919800090003"],
  ];
  chat("c_group", {
    title: "Lumen team & lab",
    group: {
      id: "g_1",
      subject: "Lumen team & lab",
      description: null,
      status: "active",
      participantCount: members.length,
      joinApprovalMode: null,
      participants: members.map(([name, phone], i) => ({
        identityId: `gi${i}`,
        name,
        phone,
        status: "active",
        joinedAt: ago(100 * DAY),
        leftAt: null,
      })),
    },
    read: 300,
    messages: [
      them(420, "The crown for Mr Joseph is ready", {}, "Bright Lab"),
      them(415, "Great, can you bring it before 3?", {}, "Dr Rekha"),
      us(410, "I'll be at the desk until 4 👍"),
      them(240, "On the way now 🛵", {}, "Bright Lab"),
    ],
    next: [{ text: "Received, thank you" }],
  });

  chat("c_web", {
    channelId: WEB,
    title: "Visitor 4F2A",
    visitor: { online: true, page: { url: "https://lumendental.example/prices", title: "Prices" } },
    read: null,
    messages: [them(4, "Hi, is the first check-up free?")],
    next: [{ text: "Oh nice. And do I need to book first?" }, { text: "Ok, I will call you. Bye!" }],
    draft:
      "Hi! Yes, the first check-up is free for new patients. Would you like me to find you a time this week?",
  });

  chat("c_joseph", {
    contactId: person("p_joseph", "Joseph Mathew", { attributes: { dentist: "rekha" }, days: 700 }),
    read: 0,
    messages: [
      them(5 * DAY, "When should I come for the second visit?"),
      by(2, 5 * DAY - 20, "In about a week, Joseph. We'll write to you when your crown is ready."),
      them(5 * DAY - 25, "Ok 👍"),
      by(2, 4 * DAY, "Have a nice weekend!"),
    ],
    next: [{ text: "Yes, that time is good for me. Thank you!" }],
  });

  // Long enough to scroll back through.
  const long: Message[] = [];
  const talk: [boolean, string][] = [
    [true, "Good morning!"],
    [false, "Good morning Divya, how is the new retainer?"],
    [true, "A bit tight in the evening"],
    [false, "That gets better after a few days. Wear it every night."],
    [true, "Ok, will do"],
    [false, "Any pain at all?"],
    [true, "No, all good"],
    [false, "Lovely. See you at the next check."],
  ];
  for (let i = 0; i < 120; i++) {
    const [theirs, words] = talk[i % talk.length] ?? [true, ""];
    // Eight messages a visit, a visit every four days.
    const min = (Math.floor((119 - i) / 8) * 4 + 2) * DAY + (8 - (i % 8)) * 6;
    long.push(theirs ? them(min, words) : by(i % 16 < 8 ? 2 : 0, min, words));
  }
  const front = photo("clinic", "We moved! This is our new door, next to the bakery.", [1000, 700]);
  chat("c_divya", {
    contactId: person("p_divya", "Divya Krishnan", {
      email: "divya@example.com",
      tagIds: ["t_vip"],
      days: 120,
    }),
    read: 0,
    messages: [
      ...long,
      us(300, front.content, front.more),
      them(290, "Looks great! Here is the bakery's menu, you must try the cake: https://bakery.example/menu"),
      us(288, "Ha, we already did 🍰"),
    ],
    next: [{ text: "🤣🤣" }, { text: "By the way, my retainer is broken. Can I come by?" }],
  });

  chat("c_thomas", {
    contactId: person("p_thomas", "Thomas Kurian", { days: 30 }),
    read: 0,
    assigneeId: ME,
    snoozedUntil: at(9, 0, 1),
    messages: [them(300, "Let me talk to my wife, I'll tell you tomorrow"), us(298, "Of course, no hurry!")],
  });

  chat("c_nisha", {
    contactId: person("p_nisha", "Nisha Joseph", { days: 15 }),
    status: "closed",
    closedAt: ago(25),
    assigneeId: ME,
    read: 0,
    messages: [
      them(65, "Did I leave my umbrella at your place?"),
      us(60, "Yes, a yellow one! It's at the desk ☂️"),
      them(55, "You're the best, I'll come by later"),
    ],
  });
  chat("c_karthik", {
    contactId: person("p_karthik", "Karthik Raja", { tagIds: ["t_new"], days: 3 }),
    status: "closed",
    closedAt: ago(70),
    read: 0,
    messages: [
      them(92, "What are your opening hours?"),
      mira(91, "We're open Monday to Saturday, 9:00 to 18:00. Would you like a time?"),
      them(85, "No that's all, thanks"),
      mira(84, "You're welcome, Karthik! Have a nice day."),
    ],
  });

  /* ------------------------------------------------------------------------- chats in Calicut */

  chat("c_aisha", {
    branchId: CALICUT,
    channelId: WA2,
    contactId: person("p_aisha", "Aisha Kareem", { branchId: CALICUT, days: 12 }),
    read: null,
    messages: [
      them(28, "क्या आज शाम को डॉक्टर से मिल सकते हैं?", {
        language: "Hindi",
        en: "Can we see the doctor this evening?",
      }),
    ],
    next: [{ text: "ठीक है, धन्यवाद!", language: "Hindi", en: "All right, thank you!" }],
    draft: "नमस्ते आयशा! हाँ, आज शाम 6 बजे समय है। क्या यह ठीक रहेगा?",
  });
  chat("c_manu", {
    branchId: CALICUT,
    channelId: WA2,
    contactId: person("p_manu", "Manu George", { branchId: CALICUT, days: 50 }),
    read: 0,
    messages: [
      them(210, "Is the Calicut clinic open on Sunday?"),
      us(200, "Hi Manu! On Sunday we're closed, but Monday at 9 is free.", {
        status: "failed",
        deliveredAt: null,
        readAt: null,
        error: { reason: "undeliverable", message: "WhatsApp couldn't deliver this message." },
      }),
    ],
    next: [{ text: "Monday at 9 works 👍" }],
  });

  for (const [id, name, more] of [
    ["p_ravi", "Ravi Varma", { days: 500 }],
    ["p_anita", "Anita Jose", { tagIds: ["t_ins"], email: "anita@example.com" }],
    ["p_bilal", "Bilal Ahmed", { optedOut: ago(9 * DAY) }],
    ["p_chitra", "Chitra Suresh", { tagIds: ["t_kids"] }],
    ["p_deepak", "Deepak Mohan", {}],
    ["p_george", "George Abraham", { tagIds: ["t_vip"] }],
    ["p_hema", "Hema Lakshmi", {}],
    ["p_jacob", "Jacob Philip", {}],
    ["p_lakshmi", "Lakshmi Nambiar", { tagIds: ["t_new"], days: 4 }],
    ["p_none", null, { profileName: null, days: 6 }],
    ["p_suresh", "Suresh Babu", { branchId: CALICUT }],
    ["p_zara", "Zara Hussain", { branchId: CALICUT, tagIds: ["t_new"] }],
  ] as [string, string | null, Parameters<typeof person>[2]][])
    person(id, name, more);

  /* --------------------------------------------------------------------------------------- calls */

  const talked: Kept = {
    recordingRequested: true,
    recording: { attachmentId: file("call", "audio", "audio/mp4", "call.m4a", 103_004).id, status: "stored" },
    transcript: {
      durationSec: 18,
      lines: [
        { speaker: "business", start: 0, text: "Lumen Dental, good morning. This is Meera." },
        {
          speaker: "customer",
          start: 4,
          text: "Hello, this is Omar. I wanted to ask if you have time for a check-up this week.",
        },
        { speaker: "business", start: 10, text: "Yes, Thursday at eleven is free. Shall I put you down?" },
        { speaker: "customer", start: 15, text: "Thursday at eleven is perfect. Thank you." },
      ],
    },
    summary: {
      text: "Omar wants a check-up this week. Meera offered Thursday at 11:00 and Omar said yes.",
      nextSteps: ["Book Omar for Thursday at 11:00"],
    },
  };
  const nothing: Kept = { recordingRequested: false, recording: null, transcript: null, summary: null };
  const callEntry = (
    id: string,
    chatId: string,
    title: string,
    min: number,
    o: Partial<CallEntry>,
    kept: Kept | null = null,
  ): DemoCall => ({
    id,
    messageId: null,
    branchId: KOCHI,
    direction: "inbound",
    status: "ended",
    at: ago(min),
    durationSec: null,
    by: null,
    kept: !!kept,
    canOpen: true,
    chat: { id: chatId, title, channelType: "whatsapp", channelName: "Lumen Dental" },
    ...o,
    kept_: kept ?? nothing,
  });
  const meera = { id: "u_meera", name: "Meera Pillai" };
  const calls = [
    callEntry("call_1", "c_omar", "Omar Sheikh", 47, { status: "missed", messageId: missedCall.id }),
    callEntry("call_3", "c_divya", "Divya Krishnan", 260, {
      direction: "outbound",
      durationSec: 72,
      by: { id: ME, name: "Asha Menon" },
    }),
    callEntry(
      "call_2",
      "c_omar",
      "Omar Sheikh",
      DAY + 130,
      { durationSec: 18, by: meera, messageId: goodCall.id },
      talked,
    ),
    callEntry("call_4", "c_rahul", "Rahul Nair", DAY + 400, {
      durationSec: 48,
      by: { id: null, name: "Mira" },
    }),
    callEntry("call_5", "c_joseph", "Joseph Mathew", 2 * DAY + 90, {
      direction: "outbound",
      status: "missed",
    }),
    callEntry("call_6", "c_sneha", "Sneha Paul", 3 * DAY + 20, { status: "rejected" }),
  ];

  /* ------------------------------------------------------------------------------------ bookings */

  const bookings = (
    [
      ["Omar Sheikh", "Check-up", 9, 30, "c_omar", "team"],
      ["Divya Krishnan", "Retainer check", 10, 30, "c_divya", "team"],
      ["George Abraham", "Cleaning", 12, 0, null, "ai"],
      ["Leena Thomas", "Kids' check-up", 15, 0, "c_leena", "ai"],
      ["Fatima Rasheed", "Follow-up", 16, 30, "c_fatima", "team"],
      ["Priya Menon", "Consultation", 17, 30, "c_priya", "ai"],
      ["Chitra Suresh", "Filling", 18, 15, null, "ai"],
    ] as [string, string, number, number, string | null, "ai" | "team"][]
  ).map(([contactName, title, h, m, conversationId, bookedBy], i) => {
    const startsAt = at(h, m);
    const past = Date.parse(startsAt) < now;
    return {
      id: `bk_${i}`,
      branchId: KOCHI,
      title,
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 45 * 60_000).toISOString(),
      status: past ? (i === 2 ? "no_show" : "arrived") : i % 2 ? "confirmed" : "booked",
      bookedBy,
      contactName,
      conversationId,
    } satisfies World["bookings"][number];
  });

  /* ---------------------------------------------------------------------------------- everything */

  const agent = (id: string, branchId: string, status: Agent["status"]) => ({
    id,
    branchId,
    name: "Mira",
    role: "Receptionist",
    status,
    answerUnclaimed: true,
    afterHours: false,
  });
  const template = (
    id: string,
    name: string,
    body: string,
    buttons: string[],
    status: "ready" | "in_review" = "ready",
    purpose: Template["purpose"] = "updates",
  ): Template => ({
    id,
    name,
    slug: name.toLowerCase().replace(/\W+/g, "_"),
    language: "en",
    purpose,
    content: {
      header: null,
      body,
      footer: "Lumen Dental, Kochi",
      buttons: buttons.map((text) => ({ kind: "reply", text })),
    },
    variables: [...body.matchAll(/\{\{(\w+)\}\}/g)].map(([, n = ""]) => ({ name: n, example: "" })),
    channels: [
      { channelId: WA, status },
      { channelId: WA2, status },
    ],
  });

  return {
    me: { id: ME, name: "Asha Menon", email: "asha@lumendental.example" },
    team,
    business: "Lumen Dental",
    branches: [
      {
        id: KOCHI,
        name: "Kochi",
        place: { name: "Lumen Dental", address: "MG Road, Kochi", latitude: 9.9716, longitude: 76.2846 },
      },
      { id: CALICUT, name: "Calicut", place: null },
    ],
    channels,
    tags,
    fields,
    contacts,
    chats,
    meanings,
    files,
    calls,
    bookings,
    agents: [agent(MIRA, KOCHI, "live"), agent("ag_calicut", CALICUT, "paused")],
    known: 42,
    gaps: [
      {
        id: "gp_1",
        branchId: KOCHI,
        question: "Do you take Niva Bupa insurance?",
        conversationId: "c_priya",
        createdAt: ago(130),
      },
      {
        id: "gp_2",
        branchId: KOCHI,
        question: "Can I pay in three parts?",
        conversationId: "c_rahul",
        createdAt: ago(DAY),
      },
      {
        id: "gp_3",
        branchId: KOCHI,
        question: "Is there a lift in the building?",
        conversationId: "c_omar",
        createdAt: ago(2 * DAY),
      },
    ],
    lessons: [
      {
        id: "ls_1",
        branchId: KOCHI,
        question: "Is parking free?",
        answer: "Yes, behind the building. It's free after 5 in the evening.",
        chats: 7,
        flags: [],
        agentAnswer: null,
      },
      {
        id: "ls_2",
        branchId: KOCHI,
        question: "How much is a cleaning?",
        answer: "A cleaning is ₹1,200 and takes about 40 minutes.",
        chats: 12,
        flags: ["differs"],
        agentAnswer: "A cleaning is ₹1,000.",
      },
    ],
    categories: [
      { id: "ct_treat", name: "Treatments", parentId: null },
      { id: "ct_shop", name: "For home", parentId: null },
    ],
    items: (
      [
        ["it_1", "ct_treat", "Whitening", "₹8,000", "whitening", ["One hour at the clinic", "Dr Anil"]],
        ["it_2", "ct_treat", "Cleaning", "₹1,200", "clinic", ["40 minutes"]],
        ["it_3", "ct_treat", "Kids' check-up", "₹500", "kids", ["Up to 12 years", "With a sticker"]],
        ["it_4", "ct_treat", "Root canal", "from ₹6,500", null, ["Two visits"]],
        ["it_5", "ct_shop", "Whitening kit for home", "₹2,400", "whitening", ["14 days"]],
        ["it_6", "ct_shop", "Electric toothbrush", "₹3,200", "brush", ["Two heads", "USB charger"]],
        ["it_7", "ct_shop", "Night guard", "₹4,500", "guard", ["Made for your teeth"]],
      ] as [string, string, string, string, AssetName | null, string[]][]
    ).map(([id, categoryId, title, priceText, asset, details]) => ({
      id,
      categoryId,
      title,
      priceText,
      photo: asset,
      primaryMediaId: asset && `md_${id}`,
      details,
    })),
    quickReplies: [
      {
        id: "qr_1",
        shortcut: "hours",
        title: "Opening hours",
        body: "We're open Monday to Saturday, 9:00 to 18:00.",
        branchId: null,
      },
      {
        id: "qr_2",
        shortcut: "way",
        title: "How to find us",
        body: "We're on MG Road, next to the bakery. Park behind the building.",
        branchId: KOCHI,
      },
      {
        id: "qr_3",
        shortcut: "pay",
        title: "Ways to pay",
        body: "You can pay with UPI, card or cash.",
        branchId: null,
      },
      {
        id: "qr_4",
        shortcut: "thanks",
        title: "Thank you",
        body: "Thank you for your trust! If you have a minute, we'd love a review. 🙏",
        branchId: null,
      },
    ],
    templates: [
      template(
        "tp_1",
        "Your next visit",
        "Hi {{customer_name}}, it's time for your next visit at {{business_name}}. Does {{appointment_time}} suit you?",
        ["Yes", "Another time"],
      ),
      template(
        "tp_2",
        "We missed you",
        "Hi {{customer_name}}, we tried to reach you. Write to us here whenever it suits you.",
        [],
      ),
      template("tp_3", "Ready to pick up", "Hi {{customer_name}}, your {{item}} is ready at {{branch}}.", [
        "Thanks",
      ]),
      template(
        "tp_4",
        "January offer",
        "Hi {{customer_name}}, whitening is 20% off this month.",
        ["Tell me more"],
        "in_review",
        "marketing",
      ),
    ],
    push: null,
  };
}
