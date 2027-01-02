import { ALWAYS_OPEN, messagePreview } from "@relay/core/inbox";
import type {
  AiState,
  Attachment,
  ConversationDetail,
  ConversationRow,
  Counts,
  Message,
  MessageStatus,
  PlannedMessage,
  Upload,
} from "@relay/core/inbox-types";
import { languageName } from "@relay/core/languages";
import { permissionGroups } from "@relay/core/permissions";
import { type Pin, readMapLink } from "@relay/core/places";
import { defaultPushSettings, type PushSettings } from "@relay/core/push";
import { templateMessageContent } from "@relay/core/templates";
import type { Digest, Today, TodayChat } from "../lib/today";
import { type AssetName, type DemoChat, type DemoContact, ME, makeWorld, type World } from "./world";

/*
 * Answers the app in place of Relay, from the sample business in world.ts. It's all in this phone's memory: nothing
 * is sent to anybody, and starting the app again brings everything back as it was. The paths and shapes are the
 * API's (apps/api); what a sample doesn't need is simply agreed to.
 */

export type DemoAnswer = { status: number; body: unknown };
export type DemoFile = { asset: AssetName } | { uri: string };
export type Demo = {
  answer: (method: string, path: string, body?: unknown) => DemoAnswer;
  /** Live updates, as the event stream has them. */
  listen: (hear: (type: string, data: string) => void) => () => void;
  /** A photo, recording or document from this phone. */
  upload: (
    file: { uri: string; name: string; mimeType: string; size: number | null },
    voice?: boolean,
  ) => Upload;
  /** What's behind an address like /api/attachments/f1. */
  file: (path: string) => DemoFile | null;
  /** Customers write by themselves now and then. */
  begin: () => void;
  stop: () => void;
};

type Later = (run: () => void, ms: number) => () => void;
const onClock: Later = (run, ms) => {
  const t = setTimeout(run, ms);
  return () => clearTimeout(t);
};

class No extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const found = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new No(404, "not_found", "That isn't there any more.");
  return x;
};

/** Anything the app sends. */
type Body = {
  text?: string;
  uploadId?: string;
  uploadIds?: string[];
  voice?: boolean;
  replyToMessageId?: string;
  templateId?: string;
  values?: Record<string, string>;
  location?: Pin;
  forwarded?: boolean;
  [key: string]: unknown;
};
type Call = { p: string[]; q: URLSearchParams; body: Body };

const DAY = 86_400_000;
const PAGE = 50;
const MIRA = { kind: "ai_agent", id: "ag_kochi", name: "Mira" };
const MB = 1024 * 1024;

const capabilities = (type: string): ConversationDetail["capabilities"] => ({
  replyWindowHours: type === "whatsapp" || type === "instagram" ? 24 : null,
  maxTextLength: 4096,
  media: {
    image: { maxBytes: 5 * MB, mimeTypes: ["image/jpeg", "image/png"] },
    video: { maxBytes: 16 * MB, mimeTypes: ["video/mp4", "video/3gpp"] },
    audio: { maxBytes: 16 * MB, mimeTypes: ["audio/aac", "audio/mpeg", "audio/mp4", "audio/ogg"] },
    document: { maxBytes: 100 * MB, mimeTypes: [] },
    sticker: { maxBytes: 500 * 1024, mimeTypes: ["image/webp"] },
  },
  outboundTypes: ["text", "image", "video", "audio", "document", "location", "interactive", "template"],
  reactions: type === "whatsapp" || type === "instagram",
  templates: type === "whatsapp",
});

const ANYTHING = [
  "Okay, thank you! 🙏",
  "Good to know. One more question: can I also pay by card?",
  "Perfect, that helps a lot.",
  "👍",
];
const LINK = /https?:\/\/[^\s<>]+/g;

export function createDemo({
  now = () => Date.now(),
  later = onClock,
}: {
  now?: () => number;
  later?: Later;
} = {}): Demo {
  const w: World = makeWorld(now());
  const iso = () => new Date(now()).toISOString();
  const listeners = new Set<(type: string, data: string) => void>();
  const waiting = new Set<() => void>();
  const uploads = new Map<string, Upload>();
  const uris = new Map<string, string>();
  const imports = new Map<
    string,
    { text: string; asked: number; created: number; known: number; total: number }
  >();
  let last = 0;
  const id = (kind: string) => `${kind}_new${++last}`;

  const tell = (type: string, data: object) => {
    for (const l of listeners) l(type, JSON.stringify(data));
  };
  const soon = (ms: number, run: () => void) => {
    const stop = later(() => {
      waiting.delete(stop);
      run();
    }, ms);
    waiting.add(stop);
  };

  /* -------------------------------------------------------------------------------------- facts */

  const chatOf = (x: string | undefined) => found(w.chats.find((c) => c.id === x));
  const contactOf = (c: DemoChat) => w.contacts.find((p) => p.id === c.contactId) ?? null;
  const channelOf = (c: DemoChat) => found(w.channels.find((x) => x.id === c.channelId));
  const person = (x: string | null) => w.team.find((t) => t.id === x) ?? null;
  const titleOf = (c: DemoChat) => {
    const p = contactOf(c);
    return p?.name ?? p?.profileName ?? c.title ?? (p?.phone ? `+${p.phone}` : p?.email) ?? "No name";
  };
  const real = (c: DemoChat) => c.messages.filter((m) => m.type !== "note");
  const newest = (c: DemoChat) => real(c).at(-1);
  const activity = (c: DemoChat) => newest(c)?.sentAt ?? iso();
  // A call counts too: it opens WhatsApp's 24 hours like a message.
  const inbound = (c: DemoChat) => c.messages.findLast((m) => m.direction === "inbound");
  const unread = (c: DemoChat) =>
    c.messages.filter((m) => m.direction === "inbound" && (!c.readAt || m.sentAt > c.readAt)).length;
  const windowEnd = (c: DemoChat): string | null => {
    if (!["whatsapp", "instagram"].includes(channelOf(c).type)) return ALWAYS_OPEN.toISOString();
    const m = inbound(c);
    return m ? new Date(Date.parse(m.sentAt) + DAY).toISOString() : null;
  };
  const isOpen = (c: DemoChat) => {
    const end = windowEnd(c);
    return !!end && Date.parse(end) > now();
  };
  const stateOf = (c: DemoChat): AiState => {
    if (c.group || c.status === "closed") return null;
    if (c.ai) return "ai";
    const m = newest(c);
    if (c.handoff || m?.direction === "inbound") return "needs_you";
    return m?.sender.kind === "ai_agent" ? "done" : null;
  };
  const previewOf = (c: DemoChat) => {
    const m = newest(c);
    return m ? messagePreview(m.type, m.content, m.direction, m.sender.name) : null;
  };
  const snoozed = (c: DemoChat) => !!c.snoozedUntil && Date.parse(c.snoozedUntil) > now();

  const rowOf = (c: DemoChat): ConversationRow => ({
    id: c.id,
    kind: c.group ? "group" : "direct",
    status: c.status,
    title: titleOf(c),
    branchId: c.branchId,
    channelId: c.channelId,
    channelType: channelOf(c).type,
    channelName: channelOf(c).displayName,
    phone: contactOf(c)?.phone ?? null,
    groupStatus: c.group?.status ?? null,
    participantCount: c.group?.participantCount ?? null,
    assignee: person(c.assigneeId),
    preview: previewOf(c),
    activityAt: activity(c),
    windowExpiresAt: windowEnd(c),
    windowOpen: isOpen(c),
    snoozedUntil: snoozed(c) ? c.snoozedUntil : null,
    unreadCount: unread(c),
    aiState: stateOf(c),
    aiAgent: c.ai ? { name: "Mira" } : null,
  });

  const views: Record<string, (c: DemoChat) => boolean> = {
    all: () => true,
    open: (c) => c.status === "open" && !snoozed(c),
    needs_you: (c) => stateOf(c) === "needs_you" && !snoozed(c),
    ai: (c) => stateOf(c) === "ai",
    mine: (c) => c.status === "open" && !snoozed(c) && c.assigneeId === ME,
    unassigned: (c) => c.status === "open" && !snoozed(c) && !c.assigneeId,
    mentions: (c) => c.mentioned,
    snoozed: (c) => c.status === "open" && snoozed(c),
    closed: (c) => c.status === "closed",
  };
  const inView = (branch: string | null, view: string) =>
    w.chats
      .filter((c) => c.branchId === branch && (views[view] ?? views.open)?.(c))
      .sort((a, b) => (activity(a) < activity(b) ? 1 : -1));

  const detailOf = (c: DemoChat): ConversationDetail => {
    const ch = channelOf(c);
    const p = contactOf(c);
    const branch = found(w.branches.find((b) => b.id === c.branchId));
    return {
      conversation: {
        id: c.id,
        kind: c.group ? "group" : "direct",
        status: c.status,
        title: titleOf(c),
        createdAt: c.messages[0]?.sentAt ?? iso(),
        lastMessageAt: newest(c)?.sentAt ?? null,
        lastInboundAt: inbound(c)?.sentAt ?? null,
        windowExpiresAt: windowEnd(c),
        windowOpen: isOpen(c),
        snoozedUntil: snoozed(c) ? c.snoozedUntil : null,
        myLastReadAt: c.readAt,
      },
      channel: {
        id: ch.id,
        type: ch.type,
        name: ch.displayName,
        phone: ch.displayPhone,
        status: ch.status,
        calling: ch.type === "whatsapp" && !c.group,
      },
      capabilities: capabilities(ch.type),
      branch: { id: branch.id, name: branch.name },
      assignee: person(c.assigneeId),
      contact: p && {
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        tagIds: p.tagIds,
        identities: [
          {
            id: `i_${p.id}`,
            channelType: ch.type,
            phone: p.phone,
            username: p.username ?? p.email,
            profileName: p.profileName,
          },
        ],
      },
      group: c.group,
      visitor: c.visitor,
      canWork: true,
      canAssign: true,
      canNote: true,
    };
  };

  /* ---------------------------------------------------------------------------------- messages */

  const updated = (c: DemoChat, m?: Message) =>
    tell("conversation.updated", { conversationId: c.id, messageId: m?.id });

  const attachmentOf = (u: Upload): Attachment => ({
    id: u.id,
    kind: u.kind,
    mimeType: u.mimeType,
    fileName: u.fileName,
    sizeBytes: u.sizeBytes,
    status: "stored",
    url: u.url,
    hasPreview: u.kind === "image",
  });

  function add(
    c: DemoChat,
    m: Partial<Message> & Pick<Message, "direction" | "sender" | "content">,
  ): Message {
    const out = m.direction === "outbound";
    const made: Message = {
      id: id("m"),
      senderType: m.sender.kind,
      type: String(m.content.type),
      status: out ? "sending" : "received",
      error: null,
      sentAt: iso(),
      deliveredAt: null,
      readAt: null,
      attachments: [],
      reactions: [],
      replyTo: null,
      receipts: null,
      ...m,
    };
    c.messages.push(made);
    return made;
  }

  /** Sent, delivered, read: as it goes with a customer who has the chat open. */
  function goesOut(c: DemoChat, m: Message) {
    const tick = (ms: number, status: MessageStatus) =>
      soon(ms, () => {
        m.status = status;
        if (status !== "sent") m.deliveredAt ??= iso();
        if (status === "read") m.readAt = iso();
        tell("message.updated", {
          conversationId: c.id,
          messageId: m.id,
          tick: { status, deliveredAt: m.deliveredAt, readAt: m.readAt },
        });
      });
    tick(500, "sent");
    if (channelOf(c).type === "email") return;
    tick(1_200, "delivered");
    tick(2_600, "read");
  }

  const answering = new Set<string>();
  /** The customer answers a few seconds later. */
  function theyAnswer(c: DemoChat) {
    if (channelOf(c).type === "email" || answering.has(c.id)) return;
    answering.add(c.id);
    soon(5_000, () => {
      answering.delete(c.id);
      const line = c.next.shift() ?? { text: ANYTHING[last % ANYTHING.length] ?? "👍" };
      theyWrite(c, line.text, line.language ? { language: line.language, en: line.en ?? "" } : undefined);
    });
  }
  function theyWrite(c: DemoChat, text: string, meaning?: { language: string; en: string }) {
    const from = c.group?.participants[2] ?? c.group?.participants[0];
    const m = add(c, {
      direction: "inbound",
      sender: { kind: "contact", id: null, name: from?.name ?? null },
      content: { type: "text", text },
    });
    if (meaning) w.meanings.set(m.id, meaning);
    if (c.status === "closed") Object.assign(c, { status: "open", closedAt: null });
    c.snoozedUntil = null;
    c.planned = c.planned.filter((x) => !x.onlyIfSilent);
    updated(c, m);
  }

  /** What the app sends becomes a message in the chat. */
  function send(c: DemoChat, body: Body, email = false): Message {
    if (!email && !body.templateId && !isOpen(c))
      throw new No(409, "window_closed", "The 24 hours are over. Send a template instead.");
    const files = [...(body.uploadIds ?? []), ...(body.uploadId ? [body.uploadId] : [])].map((x) =>
      found(uploads.get(x)),
    );
    const t = body.templateId ? found(w.templates.find((x) => x.id === body.templateId)) : null;
    const [file] = files;
    const subject = c.messages.findLast((m) => m.type === "email")?.content.subject;
    const content: Record<string, unknown> = email
      ? {
          type: "email",
          subject: `Re: ${String(subject ?? "Your message").replace(/^Re: /, "")}`,
          text: body.text ?? "",
        }
      : t
        ? templateMessageContent(t, body.values ?? {})
        : body.location
          ? { type: "location", ...body.location }
          : file
            ? { type: file.kind, caption: body.text || null, ...(body.voice ? { voice: true } : {}) }
            : { type: "text", text: body.text ?? "" };
    const answered = c.messages.find((m) => m.id === body.replyToMessageId);
    const m = add(c, {
      direction: "outbound",
      sender: { kind: "user", id: ME, name: w.me.name },
      content,
      attachments: files.map(attachmentOf),
      forwarded: body.forwarded || undefined,
      replyTo: answered
        ? {
            ...messagePreview(answered.type, answered.content, answered.direction, answered.sender.name),
            id: answered.id,
          }
        : null,
    });
    // A person answered: Mira steps aside, and nobody waits any more.
    Object.assign(c, { ai: false, handoff: null, status: "open", closedAt: null, readAt: m.sentAt });
    goesOut(c, m);
    theyAnswer(c);
    return m;
  }

  function translate(m: Message, to: string): { text: string | null; language: string } {
    const words = String(m.content.text ?? m.content.caption ?? m.content.transcript ?? "");
    const known = w.meanings.get(m.id);
    const target = languageName(to) ?? "English";
    const language = known?.language ?? "English";
    if (language === target) return { text: null, language };
    if (target === "English") return { text: known?.en ?? null, language };
    // Nothing here can really translate: this only shows where it would stand.
    return { text: `[${target}] ${known?.en || words}`, language };
  }

  const plan = (c: DemoChat, p: PlannedMessage, body: Body, email: boolean) => {
    const go = () => {
      if (!c.planned.includes(p)) return;
      if (Date.parse(p.sendAt) > now() + 500) return;
      c.planned = c.planned.filter((x) => x !== p);
      const m = send(c, body, email);
      updated(c, m);
    };
    plans.set(p.id, { go, chat: c });
    // A timer can't wait for weeks; the sample doesn't live that long either.
    soon(Math.min(DAY, Math.max(0, Date.parse(p.sendAt) - now())), go);
  };
  const plans = new Map<string, { go: () => void; chat: DemoChat }>();

  /* ---------------------------------------------------------------------------------- contacts */

  const contactRow = (p: DemoContact) => {
    const chats = w.chats.filter((c) => c.contactId === p.id);
    return {
      id: p.id,
      name: p.name,
      phone: p.phone,
      email: p.email,
      tagIds: p.tagIds,
      attributes: p.attributes,
      createdAt: p.createdAt,
      source: chats.length ? "chat" : "manual",
      lastMessageAt: chats.map(activity).sort().at(-1) ?? null,
      channels: [
        {
          type: p.username ? "instagram" : p.phone ? "whatsapp" : "email",
          phone: p.phone,
          username: p.username ?? (p.phone ? null : p.email),
          profileName: p.profileName,
        },
      ],
    };
  };
  const newContact = (branchId: string, o: Partial<DemoContact>): DemoContact => {
    const p: DemoContact = {
      id: id("p"),
      branchId,
      name: null,
      phone: null,
      email: null,
      username: null,
      profileName: null,
      tagIds: [],
      attributes: {},
      createdAt: iso(),
      notes: [],
      optedOut: null,
      ...o,
    };
    w.contacts.push(p);
    return p;
  };
  const digits = (phone: unknown) => (typeof phone === "string" ? phone.replace(/\D/g, "") || null : null);
  /** Nobody is there twice. */
  const taken = (branchId: string, o: { phone?: string | null; email?: string | null }, but?: string) =>
    w.contacts.find(
      (p) =>
        p.branchId === branchId &&
        p.id !== but &&
        ((!!o.phone && p.phone === o.phone) || (!!o.email && p.email === o.email)),
    );

  /* -------------------------------------------------------------------------------------- today */

  const todayChat = (c: DemoChat): TodayChat => ({
    id: c.id,
    title: titleOf(c),
    channelType: channelOf(c).type,
    channelName: channelOf(c).displayName,
    preview: previewOf(c),
    assignee: person(c.assigneeId),
    agentName: c.ai || c.messages.some((m) => m.sender.kind === "ai_agent") ? "Mira" : null,
    status: c.status,
    lastAt: activity(c),
    waitingSince: c.handoff?.at ?? waitingSince(c),
    handoffReason: c.handoff?.reason ?? null,
    closedAt: c.closedAt,
  });
  /** Since the first thing they said that nobody answered. */
  const waitingSince = (c: DemoChat) => {
    const all = real(c);
    const answered = all.findLastIndex((m) => m.direction === "outbound");
    return all[answered + 1]?.sentAt ?? null;
  };

  const today = (branch: string): Today => {
    const here = inView(branch, "all");
    const waitingNow = here
      .filter((c) => views.needs_you?.(c))
      .map(todayChat)
      .sort((a, b) => ((a.waitingSince ?? "") < (b.waitingSince ?? "") ? -1 : 1));
    const handling = here.filter((c) => c.ai).map(todayChat);
    const handled = here
      .filter((c) => (c.status === "closed" && !!c.closedAt) || stateOf(c) === "done")
      .map(todayChat);
    const bookings = w.bookings.filter((b) => b.branchId === branch);
    const gaps = w.gaps.filter((g) => g.branchId === branch).length;
    return {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
      counts: {
        waiting: waitingNow.length,
        handling: handling.length,
        handled: handled.length,
        mentions: here.filter((c) => c.mentioned).length,
        bookings: bookings.length,
      },
      waiting: waitingNow,
      handling,
      handled,
      bookings,
      broadcasts:
        branch === w.branches[0]?.id
          ? [
              {
                id: "bc_1",
                name: "January check-up offer",
                status: "done",
                total: 240,
                sent: 240,
                read: 187,
                replied: 31,
              },
            ]
          : [],
      mira: {
        chats: gaps ? 9 : 2,
        handedOver: gaps ? 1 : 0,
        aiOnly: gaps ? 6 : 2,
        questions: gaps,
        bookings: bookings.filter((b) => b.bookedBy === "ai").length,
      },
      canSeeReports: true,
    };
  };

  const digest = (week: boolean): Digest => {
    const day = (back: number) => {
      const d = new Date(now() - back * DAY);
      return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
        .map((n) => String(n).padStart(2, "0"))
        .join("-");
    };
    const n = week ? 1 : 0;
    const totals = (x: [number, number]) => ({
      conversations: [34, 176][n] ?? 0,
      aiOnly: [19, 98][n] ?? 0,
      handoffs: [5, 27][n] ?? 0,
      newContacts: [8, 41][n] ?? 0,
      bookings: [7, 33][n] ?? 0,
      closed: [26, 140][n] ?? 0,
      replyMedianSec: x[n] ?? null,
    });
    const before = totals([520, 610]);
    return {
      period: week ? { from: day(6), to: day(0) } : { from: day(1), to: day(1) },
      previousPeriod: week ? { from: day(13), to: day(7) } : { from: day(2), to: day(2) },
      totals: totals([340, 405]),
      previous: {
        ...before,
        conversations: Math.round(before.conversations * 0.85),
        aiOnly: Math.round(before.aiOnly * 0.7),
        bookings: Math.round(before.bookings * 0.8),
        newContacts: before.newContacts + 1,
      },
      reasons: [
        { reason: "Pain after a treatment", count: week ? 9 : 2 },
        { reason: "Wants to talk to a dentist", count: week ? 7 : 2 },
        { reason: "Question about an invoice", count: week ? 4 : 1 },
      ],
      questions: w.gaps.map((g, i) => ({ question: g.question, count: 3 - i })),
      broadcasts: { sent: week ? 240 : 0, replied: week ? 31 : 0 },
    };
  };

  /* ------------------------------------------------------------------------------------- answers */

  const allMessages = () =>
    w.chats
      .flatMap((c) => c.messages.map((m) => ({ c, m })))
      .sort((a, b) => (a.m.sentAt < b.m.sentAt ? 1 : -1));
  const branchIn = (q: URLSearchParams) => q.get("branch") ?? w.branches[0]?.id ?? "";

  const routes: [method: string, path: RegExp, answer: (c: Call) => unknown][] = [
    [
      "GET",
      /^\/me$/,
      () => {
        const permissions = permissionGroups.flatMap((g) => g.permissions.map((p) => p.key));
        return {
          user: { ...w.me, image: null },
          organization: { id: "org_demo", name: w.business, slug: "lumen-dental" },
          owner: true,
          permissions,
          branches: w.branches.map((b) => ({
            ...b,
            timezone: "Asia/Kolkata",
            logoUrl: null,
            role: "Owner",
            permissions,
          })),
        };
      },
    ],
    [
      "PATCH",
      /^\/branches\/([^/]+)$/,
      ({ p, body }) => {
        const b = found(w.branches.find((x) => x.id === p[0]));
        if ("place" in body) b.place = (body.place ?? null) as typeof b.place;
        return {};
      },
    ],
    [
      "POST",
      /^\/places\/read$/,
      ({ body }) => {
        const read = readMapLink(String(body.link ?? ""));
        if (!read?.point)
          throw new No(
            422,
            "no_point",
            "The sample can't open this link. Use the place where you are, or an address.",
          );
        return read;
      },
    ],

    // Chats
    [
      "GET",
      /^\/conversations$/,
      ({ q }) => {
        const words = (q.get("q") ?? "").trim().toLowerCase();
        const number = words.replace(/\D/g, "");
        return {
          conversations: inView(q.get("branch"), q.get("view") ?? "open")
            .map(rowOf)
            .filter(
              (r) =>
                !words ||
                r.title.toLowerCase().includes(words) ||
                (number.length > 2 && !!r.phone?.includes(number)),
            ),
          nextCursor: null,
        };
      },
    ],
    [
      "GET",
      /^\/conversations\/counts$/,
      ({ q }): Counts => {
        const n = (view: string) => inView(q.get("branch"), view).length;
        return {
          open: n("open"),
          needs_you: n("needs_you"),
          ai: n("ai"),
          mine: n("mine"),
          unassigned: n("unassigned"),
          mentions: n("mentions"),
          snoozed: n("snoozed"),
          closed: n("closed"),
          unread: inView(q.get("branch"), "open").filter((c) => unread(c)).length,
        };
      },
    ],
    [
      "POST",
      /^\/conversations\/start$/,
      ({ q, body }) => {
        const branch = branchIn(q);
        const phone = digits(body.phone);
        const email = typeof body.email === "string" ? body.email.toLowerCase() : null;
        const p =
          w.contacts.find((x) => x.id === body.contactId) ??
          taken(branch, { phone, email }) ??
          newContact(branch, { phone, email });
        const channelId = String(body.channelAccountId);
        const there = w.chats.find((c) => c.contactId === p.id && c.channelId === channelId);
        if (there) return { conversationId: there.id };
        const made: DemoChat = {
          id: id("c"),
          branchId: branch,
          channelId,
          contactId: p.id,
          group: null,
          visitor: null,
          title: null,
          status: "open",
          closedAt: null,
          assigneeId: ME,
          ai: false,
          handoff: null,
          snoozedUntil: null,
          readAt: iso(),
          mentioned: false,
          messages: [],
          planned: [],
          next: [{ text: "Hi! Yes, tell me more please." }],
          draft: null,
        };
        w.chats.push(made);
        updated(made);
        return { conversationId: made.id };
      },
    ],
    ["GET", /^\/conversations\/([^/]+)$/, ({ p }) => detailOf(chatOf(p[0]))],
    [
      "PATCH",
      /^\/conversations\/([^/]+)$/,
      ({ p, body }) => {
        const c = chatOf(p[0]);
        if ("assignedUserId" in body) {
          c.assigneeId = (body.assignedUserId as string | null) ?? null;
          if (c.assigneeId) c.ai = false;
        }
        if (body.status === "closed")
          Object.assign(c, { status: "closed", closedAt: iso(), ai: false, handoff: null });
        if (body.status === "open") Object.assign(c, { status: "open", closedAt: null });
        if ("snoozedUntil" in body) c.snoozedUntil = (body.snoozedUntil as string | null) ?? null;
        updated(c);
        return {};
      },
    ],
    [
      "GET",
      /^\/conversations\/([^/]+)\/messages$/,
      ({ p, q }) => {
        const all = chatOf(p[0]).messages;
        const before = all.findIndex((m) => m.id === q.get("before"));
        const end = before < 0 ? all.length : before;
        const messages = all.slice(Math.max(0, end - PAGE), end);
        return { messages, nextBefore: end > PAGE ? (messages[0]?.id ?? null) : null };
      },
    ],
    [
      "GET",
      /^\/conversations\/([^/]+)\/messages\/search$/,
      ({ p, q }) => {
        const words = (q.get("q") ?? "").toLowerCase();
        return {
          matches: chatOf(p[0])
            .messages.map((m) => ({ id: m.id, sentAt: m.sentAt, snippet: wordsIn(m) }))
            .filter((m) => m.snippet.toLowerCase().includes(words))
            .reverse()
            .slice(0, 50),
        };
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/read$/,
      ({ p }) => {
        const c = chatOf(p[0]);
        const previousReadAt = c.readAt;
        Object.assign(c, { readAt: iso(), mentioned: false });
        tell("conversation.read", { conversationId: c.id });
        return { previousReadAt };
      },
    ],
    ["POST", /^\/conversations\/([^/]+)\/typing$/, () => ({})],
    [
      "POST",
      /^\/conversations\/([^/]+)\/messages$/,
      ({ p, body }) => ({ message: { id: send(chatOf(p[0]), body).id } }),
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/emails$/,
      ({ p, body }) => ({ message: { id: send(chatOf(p[0]), body, true).id } }),
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/messages\/([^/]+)\/react$/,
      ({ p, body }) => {
        const m = found(chatOf(p[0]).messages.find((x) => x.id === p[1]));
        const emoji = String(body.emoji ?? "");
        m.reactions = [
          ...m.reactions.filter((r) => !r.mine),
          ...(emoji ? [{ emoji, by: null, mine: true }] : []),
        ];
        return {};
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/messages\/([^/]+)\/retry$/,
      ({ p }) => {
        const c = chatOf(p[0]);
        const m = found(c.messages.find((x) => x.id === p[1]));
        Object.assign(m, { status: "sending", error: null });
        goesOut(c, m);
        theyAnswer(c);
        return {};
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/notes$/,
      ({ p, body }) => {
        const c = chatOf(p[0]);
        const m = add(c, {
          direction: "outbound",
          sender: { kind: "user", id: ME, name: w.me.name },
          content: { type: "note", text: body.text ?? "" },
          status: "sent",
        });
        return { message: { id: m.id } };
      },
    ],
    ["GET", /^\/conversations\/([^/]+)\/assignees$/, () => ({ users: w.team })],
    [
      "POST",
      /^\/conversations\/([^/]+)\/draft$/,
      ({ p }) => {
        const c = chatOf(p[0]);
        return {
          draft: {
            text:
              c.draft ?? `Hi ${titleOf(c).split(" ")[0]}, thank you for your message! How can we help you?`,
            agentName: "Mira",
            note: null,
          },
        };
      },
    ],
    [
      "GET",
      /^\/conversations\/([^/]+)\/planned$/,
      ({ p }) => ({ planned: [...chatOf(p[0]).planned].sort((a, b) => (a.sendAt < b.sendAt ? -1 : 1)) }),
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/planned$/,
      ({ p, body }) => {
        const c = chatOf(p[0]);
        const email = body.email as Body | undefined;
        const words = (email ?? body.reply ?? {}) as Body;
        const t = w.templates.find((x) => x.id === words.templateId);
        const file = uploads.get(words.uploadId ?? words.uploadIds?.[0] ?? "");
        const type = email ? "email" : t ? "template" : (file?.kind ?? "text");
        const made: PlannedMessage = {
          id: id("pl"),
          sendAt: String(body.sendAt),
          onlyIfSilent: !!body.onlyIfSilent,
          status: "planned",
          reason: null,
          template: !!t,
          preview: messagePreview(
            type,
            t
              ? templateMessageContent(t, words.values ?? {})
              : { type, text: words.text, caption: words.text },
            "outbound",
            w.me.name,
          ),
          by: { id: ME, name: w.me.name },
        };
        c.planned.push(made);
        plan(c, made, words, !!email);
        return { id: made.id };
      },
    ],
    [
      "PATCH",
      /^\/conversations\/([^/]+)\/planned\/([^/]+)$/,
      ({ p, body }) => {
        const c = chatOf(p[0]);
        const it = found(c.planned.find((x) => x.id === p[1]));
        it.sendAt = body.now ? iso() : String(body.sendAt);
        const kept = plans.get(it.id);
        if (kept) soon(Math.min(DAY, Math.max(0, Date.parse(it.sendAt) - now())), kept.go);
        else if (body.now) {
          c.planned = c.planned.filter((x) => x !== it);
          updated(c, send(c, { text: it.preview.text ?? "" }));
        }
        return {};
      },
    ],
    [
      "DELETE",
      /^\/conversations\/([^/]+)\/planned\/([^/]+)$/,
      ({ p }) => {
        const c = chatOf(p[0]);
        c.planned = c.planned.filter((x) => x.id !== p[1]);
        return {};
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/send-items$/,
      ({ p, body }) => {
        const c = chatOf(p[0]);
        const items = ((body.itemIds as string[] | undefined) ?? []).map((x) =>
          found(w.items.find((i) => i.id === x)),
        );
        const action = { order: "Order", book: "Book", none: null }[String(body.action)] ?? null;
        const words = (i: (typeof items)[number]) =>
          [`*${i.title}*`, i.priceText, ...i.details].filter(Boolean).join("\n");
        const [one] = items;
        const shown = items.map(({ title, priceText }) => ({ title, priceText }));
        const m = add(c, {
          direction: "outbound",
          sender: { kind: "user", id: ME, name: w.me.name },
          content:
            items.length === 1 && one
              ? {
                  type: "interactive",
                  kind: "buttons",
                  header: one.photo ? { kind: "image", attachmentId: one.primaryMediaId } : null,
                  body: [body.text, words(one)].filter(Boolean).join("\n\n"),
                  options: action ? [{ title: action }] : [{ title: "Tell me more" }],
                  items: shown,
                }
              : {
                  type: "interactive",
                  kind: "carousel",
                  body: body.text ?? "Have a look:",
                  cards: items.map((i) => ({ body: words(i) })),
                  items: shown,
                },
        });
        Object.assign(c, { ai: false, handoff: null, readAt: m.sentAt });
        goesOut(c, m);
        theyAnswer(c);
        return { message: { id: m.id } };
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/translate$/,
      ({ p, body }) => {
        const to = String(body.to);
        const ids = (body.messageIds as string[] | undefined) ?? [];
        return {
          translations: Object.fromEntries(
            chatOf(p[0])
              .messages.filter((m) => ids.includes(m.id))
              .map((m) => {
                const t = translate(m, to);
                m.content = {
                  ...m.content,
                  translations: { ...(m.content.translations as object), [to]: t },
                };
                return [m.id, t];
              }),
          ),
        };
      },
    ],
    [
      "POST",
      /^\/conversations\/([^/]+)\/translate-reply$/,
      ({ p, body }) => {
        const theirs = chatOf(p[0]).messages.findLast((m) => w.meanings.has(m.id));
        const language = (theirs && w.meanings.get(theirs.id)?.language) ?? "English";
        return {
          text: language === "English" ? null : `[${language}] ${body.text ?? ""}`,
          language,
          sameNumbers: true,
        };
      },
    ],
    [
      "GET",
      /^\/automations\/chat\/([^/]+)$/,
      ({ p }) => ({
        current: chatOf(p[0]).ai ? { kind: "ai", name: "Mira", status: "running", test: false } : null,
        canRun: true,
      }),
    ],
    [
      "POST",
      /^\/automations\/chat\/([^/]+)\/stop$/,
      ({ p }) => {
        const c = chatOf(p[0]);
        Object.assign(c, { ai: false, assigneeId: ME });
        updated(c);
        return {};
      },
    ],

    // Finding things again
    [
      "GET",
      /^\/stars$/,
      ({ q }) => ({
        stars: allMessages()
          .filter(({ c, m }) => m.starred && (!q.get("chat") || c.id === q.get("chat")))
          .map(({ c, m }) => ({
            id: m.id,
            sentAt: m.sentAt,
            preview: messagePreview(m.type, m.content, m.direction, m.sender.name),
            chat: {
              id: c.id,
              title: titleOf(c),
              kind: c.group ? "group" : "direct",
              channelType: channelOf(c).type,
            },
          })),
        nextBefore: null,
      }),
    ],
    ["PUT", /^\/stars\/([^/]+)$/, ({ p }) => star(p[0], true)],
    ["DELETE", /^\/stars\/([^/]+)$/, ({ p }) => star(p[0], false)],
    [
      "GET",
      /^\/media$/,
      ({ q }) => {
        const show = q.get("show");
        const here = allMessages().filter(({ c }) =>
          q.get("chat") ? c.id === q.get("chat") : c.contactId === q.get("contact"),
        );
        return {
          items: here.flatMap(({ c, m }) => {
            const base = { messageId: m.id, chatId: c.id, at: m.sentAt, ours: m.direction === "outbound" };
            if (show === "links")
              return [...wordsIn(m).matchAll(LINK)].map(([url]) => ({
                ...base,
                kind: "link",
                id: `${m.id}:${url}`,
                url,
                words: wordsIn(m).replace(url, "").trim() || null,
              }));
            return m.attachments
              .filter((a) => (show === "photos" ? ["image", "video"] : ["document"]).includes(a.kind))
              .map((a) => ({
                ...base,
                kind: a.kind === "image" ? "photo" : a.kind === "video" ? "video" : "file",
                id: a.id,
                url: a.url,
                words: a.fileName,
                mimeType: a.mimeType,
                sizeBytes: a.sizeBytes,
                hasPreview: a.hasPreview,
              }));
          }),
          nextBefore: null,
        };
      },
    ],

    // Calls
    ["GET", /^\/calls\/live$/, () => ({ calls: [] })],
    [
      "GET",
      /^\/calls\/permission$/,
      () => ({
        canCall: false,
        canAsk: false,
        reason: "The sample customers don't have a phone. Calls work with your own number.",
      }),
    ],
    [
      "GET",
      /^\/calls$/,
      ({ q }) => ({
        calls: w.calls
          .filter(
            (c) => c.branchId === q.get("branch") && (q.get("show") !== "missed" || c.status === "missed"),
          )
          .map(({ kept_, branchId, ...c }) => c),
        nextBefore: null,
      }),
    ],
    [
      "GET",
      /^\/calls\/([^/]+)$/,
      ({ p }) => {
        const c = found(w.calls.find((x) => x.id === p[0]));
        return {
          call: {
            id: c.id,
            conversationId: c.chat.id,
            direction: c.direction,
            status: c.status,
            ringingAt: c.at,
            contactName: c.chat.title,
            channelName: c.chat.channelName,
            messageId: c.messageId,
            durationSec: c.durationSec,
            answeredBy: c.by?.id ? c.by : null,
            agentName: c.by && !c.by.id ? c.by.name : null,
          },
        };
      },
    ],
    ["GET", /^\/calls\/([^/]+)\/details$/, ({ p }) => found(w.calls.find((x) => x.id === p[0])).kept_],

    // The first screen
    ["GET", /^\/today$/, ({ q }) => today(branchIn(q))],
    ["GET", /^\/today\/digest$/, ({ q }) => digest(q.get("period") === "week")],

    // Mira
    [
      "GET",
      /^\/agents$/,
      ({ q }) => ({
        agents: w.agents.filter((a) => a.branchId === branchIn(q)),
        knowledge: { ready: w.known, all: w.known },
        credits: { used: 312, allowance: 1_000, left: 688 },
        opening: { hours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, from: "09:00", to: "18:00" })) },
        canManage: true,
      }),
    ],
    [
      "POST",
      /^\/agents\/([^/]+)\/status$/,
      ({ p, body }) => {
        Object.assign(found(w.agents.find((a) => a.id === p[0])), body);
        return {};
      },
    ],
    ["GET", /^\/agents\/gaps$/, ({ q }) => ({ gaps: w.gaps.filter((g) => g.branchId === branchIn(q)) })],
    [
      "GET",
      /^\/agents\/lessons$/,
      ({ q }) => ({ allowed: true, lessons: w.lessons.filter((l) => l.branchId === branchIn(q)) }),
    ],
    [
      "POST",
      /^\/agents\/gaps\/([^/]+)\/(answer|dismiss)$/,
      ({ p }) => {
        w.gaps = w.gaps.filter((g) => g.id !== p[0]);
        if (p[1] === "answer") w.known++;
        return {};
      },
    ],
    [
      "POST",
      /^\/agents\/lessons\/([^/]+)$/,
      ({ p, body }) => {
        w.lessons = w.lessons.filter((l) => l.id !== p[0]);
        if (body.action === "keep") w.known++;
        return {};
      },
    ],
    [
      "POST",
      /^\/agents\/knowledge$/,
      () => {
        w.known++;
        return {};
      },
    ],

    // Products, templates, quick replies
    ["GET", /^\/catalog$/, () => ({ categories: w.categories })],
    [
      "GET",
      /^\/catalog\/search$/,
      ({ q }) => {
        const words = (q.get("q") ?? "").trim().toLowerCase();
        return {
          items: w.items
            .filter((i) => !q.get("categoryId") || i.categoryId === q.get("categoryId"))
            .filter((i) => !words || `${i.title} ${i.details.join(" ")}`.toLowerCase().includes(words))
            .map(({ photo, categoryId, ...i }) => i),
        };
      },
    ],
    ["GET", /^\/templates$/, () => ({ templates: w.templates })],
    ["GET", /^\/channels$/, () => ({ channels: w.channels })],
    [
      "GET",
      /^\/quick-replies$/,
      ({ q }) => ({
        quickReplies: w.quickReplies.filter((r) => !r.branchId || r.branchId === branchIn(q)),
      }),
    ],
    [
      "POST",
      /^\/quick-replies$/,
      ({ body }) => {
        quickFree(String(body.shortcut));
        w.quickReplies.push({ ...(body as unknown as World["quickReplies"][number]), id: id("qr") });
        return {};
      },
    ],
    [
      "PATCH",
      /^\/quick-replies\/([^/]+)$/,
      ({ p, body }) => {
        if (body.shortcut) quickFree(String(body.shortcut), p[0]);
        Object.assign(found(w.quickReplies.find((r) => r.id === p[0])), body);
        return {};
      },
    ],
    [
      "DELETE",
      /^\/quick-replies\/([^/]+)$/,
      ({ p }) => {
        w.quickReplies = w.quickReplies.filter((r) => r.id !== p[0]);
        return {};
      },
    ],

    // Contacts
    [
      "POST",
      /^\/contacts\/query$/,
      ({ q, body }) => {
        const words = String(body.q ?? "")
          .trim()
          .toLowerCase();
        const number = words.replace(/\D/g, "");
        const rules = (body.filter as { rules?: { value?: string[] }[] } | undefined)?.rules ?? [];
        const tag = rules[0]?.value?.[0];
        const sort = body.sort as { field?: string } | undefined;
        const page = Number(body.page ?? 1);
        const size = Number(body.pageSize ?? PAGE);
        const all = w.contacts
          .filter((p) => p.branchId === branchIn(q) && (!tag || p.tagIds.includes(tag)))
          .filter(
            (p) =>
              !words ||
              `${p.name ?? ""} ${p.email ?? ""} ${p.username ?? ""}`.toLowerCase().includes(words) ||
              (number.length > 2 && !!p.phone?.includes(number)),
          )
          .map(contactRow)
          .sort((a, b) =>
            sort?.field === "lastMessageAt"
              ? (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "")
              : // Those without a name come last.
                (a.name ?? "\uffff").localeCompare(b.name ?? "\uffff"),
          );
        return {
          contacts: all.slice((page - 1) * size, page * size),
          total: all.length,
          totalCapped: false,
          hasMore: all.length > page * size,
        };
      },
    ],
    [
      "GET",
      /^\/contacts\/meta$/,
      ({ q }) => ({
        fields: w.fields,
        tags: w.tags,
        channels: w.channels
          .filter((c) => c.branchId === branchIn(q))
          .map((c) => ({ id: c.id, name: c.displayName, type: c.type })),
        canEdit: true,
        canManage: true,
        canDelete: true,
        canImport: true,
      }),
    ],
    [
      "GET",
      /^\/contacts\/known$/,
      ({ q }) => {
        const here = w.contacts.filter((p) => p.branchId === branchIn(q));
        return { phones: here.flatMap((p) => p.phone ?? []), emails: here.flatMap((p) => p.email ?? []) };
      },
    ],
    [
      "POST",
      /^\/tags$/,
      ({ body }) => {
        const tag = { id: id("t"), name: String(body.name), colour: String(body.colour ?? "blue") };
        w.tags.push(tag);
        return { tag };
      },
    ],
    [
      "POST",
      /^\/contacts\/imports$/,
      ({ body }) => {
        const made = id("im");
        imports.set(made, { text: body.text ?? "", asked: 0, created: 0, known: 0, total: 0 });
        return { import: importNow(made) };
      },
    ],
    ["GET", /^\/contacts\/imports\/([^/]+)$/, ({ p }) => ({ import: importNow(p[0] ?? "") })],
    [
      "POST",
      /^\/contacts\/imports\/([^/]+)\/start$/,
      ({ p, q, body }) => {
        bringIn(found(imports.get(p[0] ?? "")), branchIn(q), body.onMatch === "update");
        return { import: importNow(p[0] ?? "") };
      },
    ],
    [
      "GET",
      /^\/contacts\/([^/]+)$/,
      ({ p }) => {
        const one = found(w.contacts.find((x) => x.id === p[0]));
        const { channels, ...contact } = contactRow(one);
        return {
          contact,
          identities: channels.map(({ type, ...c }) => ({ id: `i_${one.id}`, channelType: type, ...c })),
          notes: one.notes,
          lists: [],
          conversations: w.chats
            .filter((c) => c.contactId === one.id)
            .map((c) => ({
              id: c.id,
              status: c.status,
              lastMessageAt: newest(c)?.sentAt ?? null,
              channelName: channelOf(c).displayName,
            })),
          optOuts: one.optedOut
            ? [{ channelAccountId: null, source: "manual", createdAt: one.optedOut }]
            : [],
        };
      },
    ],
    [
      "POST",
      /^\/contacts$/,
      ({ q, body }) => {
        const branch = branchIn(q);
        const change = changeOf(body);
        if (taken(branch, change))
          throw new No(409, "exists", "Somebody with this number or email is there already.");
        return { contact: { id: newContact(branch, change).id } };
      },
    ],
    [
      "PATCH",
      /^\/contacts\/([^/]+)$/,
      ({ p, body }) => {
        const one = found(w.contacts.find((x) => x.id === p[0]));
        const change = changeOf(body);
        if (taken(one.branchId, change, one.id))
          throw new No(409, "exists", "Somebody with this number or email is there already.");
        Object.assign(one, change);
        const optOut = body.optOut as { optedOut?: boolean } | undefined;
        if (optOut) one.optedOut = optOut.optedOut ? iso() : null;
        return { contact: { id: one.id } };
      },
    ],
    [
      "DELETE",
      /^\/contacts\/([^/]+)$/,
      ({ p }) => {
        w.contacts = w.contacts.filter((x) => x.id !== p[0]);
        w.chats = w.chats.filter((c) => c.contactId !== p[0]);
        return {};
      },
    ],
    [
      "POST",
      /^\/contacts\/([^/]+)\/notes$/,
      ({ p, body }) => {
        found(w.contacts.find((x) => x.id === p[0])).notes.unshift({
          id: id("n"),
          body: String(body.body ?? ""),
          createdAt: iso(),
          authorName: w.me.name,
          authorUserId: ME,
        });
        return {};
      },
    ],
    [
      "DELETE",
      /^\/contacts\/([^/]+)\/notes\/([^/]+)$/,
      ({ p }) => {
        const one = found(w.contacts.find((x) => x.id === p[0]));
        one.notes = one.notes.filter((n) => n.id !== p[1]);
        return {};
      },
    ],

    // Files
    [
      "POST",
      /^\/uploads\/copy$/,
      ({ body }) => {
        const from = allMessages()
          .flatMap(({ m }) => m.attachments)
          .find((a) => a.id === body.attachmentId);
        const a = found(from);
        const made = id("f");
        const asset = w.files.get(a.id);
        const uri = uris.get(a.id);
        if (asset) w.files.set(made, asset);
        if (uri) uris.set(made, uri);
        const upload: Upload = {
          id: made,
          kind: a.kind as Upload["kind"],
          mimeType: a.mimeType ?? "",
          fileName: a.fileName ?? "file",
          sizeBytes: a.sizeBytes ?? 0,
          url: `/api/attachments/${made}`,
          voice: a.kind === "audio" || undefined,
        };
        uploads.set(made, upload);
        return { upload };
      },
    ],

    // This phone
    ["GET", /^\/push\/device$/, () => ({ settings: w.push })],
    [
      "PUT",
      /^\/push\/device$/,
      ({ body }) => {
        w.push ??= { ...defaultPushSettings, timezone: String(body.timezone ?? "UTC") };
        return { settings: w.push };
      },
    ],
    [
      "PATCH",
      /^\/push\/device$/,
      ({ body }) => {
        w.push = { ...(w.push ?? defaultPushSettings), ...(body as Partial<PushSettings>) };
        return { settings: w.push };
      },
    ],
    [
      "GET",
      /^\/push\/badge$/,
      () => ({ unread: w.chats.filter((c) => c.status === "open" && !snoozed(c) && unread(c)).length }),
    ],
  ];

  const wordsIn = (m: Message) =>
    [m.content.subject, m.content.text, m.content.caption, m.content.body, m.content.transcript]
      .filter((x) => typeof x === "string")
      .join(" ");
  const star = (message: string | undefined, starred: boolean) => {
    found(allMessages().find(({ m }) => m.id === message)).m.starred = starred;
    return {};
  };
  const quickFree = (shortcut: string, but?: string) => {
    if (w.quickReplies.some((r) => r.shortcut === shortcut && r.id !== but))
      throw new No(409, "taken", `"/${shortcut}" is another quick reply already.`);
  };
  const changeOf = (body: Body): Partial<DemoContact> => ({
    ...("name" in body ? { name: (body.name as string | null) || null } : {}),
    ...("phone" in body ? { phone: digits(body.phone) } : {}),
    ...("email" in body ? { email: (body.email as string | null)?.toLowerCase() || null } : {}),
    ...(body.tagIds ? { tagIds: body.tagIds as string[] } : {}),
    ...(body.attributes ? { attributes: body.attributes as Record<string, unknown> } : {}),
  });

  /** The phone's contacts come as a small spreadsheet: `"=""name"""` in each place. */
  function bringIn(
    it: { text: string; created: number; known: number; total: number },
    branch: string,
    rename: boolean,
  ) {
    const rows = it.text
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\n")
      .slice(1);
    const cell = (raw = "") =>
      raw
        .replace(/^"|"$/g, "")
        .replace(/""/g, '"')
        .replace(/^="|"$/g, "")
        .replace(/""/g, '"') || null;
    it.total = rows.length;
    for (const row of rows) {
      const [name, phone, email] = [...row.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map((m) => cell(m[1]));
      const there = taken(branch, { phone: digits(phone), email });
      if (!there) {
        newContact(branch, { name: name ?? null, phone: digits(phone), email: email ?? null });
        it.created++;
      } else {
        if (rename && name) there.name = name;
        it.known++;
      }
    }
  }
  function importNow(x: string) {
    const it = found(imports.get(x));
    const done = it.total > 0;
    // Asked twice before it's done, to see the bar move.
    if (done) it.asked++;
    const part = Math.min(1, it.asked / 3);
    return {
      id: x,
      status: !done ? "mapping" : part < 1 ? "running" : "done",
      readError: null,
      sheets: [{ name: "Sheet1" }],
      total: it.total,
      processed: Math.round(it.total * part),
      created: it.created,
      updated: it.known,
      skipped: 0,
      failed: 0,
      errors: [],
    };
  }

  /* ---------------------------------------------------------------------------------------- out */

  return {
    answer(method, path, body) {
      const [where = "", search = ""] = path.split("?");
      for (const [m, pattern, run] of routes) {
        const match = m === method && pattern.exec(where);
        if (!match) continue;
        try {
          const call = {
            p: match.slice(1).map(decodeURIComponent),
            q: new URLSearchParams(search),
            body: (body ?? {}) as Body,
          };
          // A copy, as from a real server: what's on screen must not change behind the app's back.
          return { status: 200, body: JSON.parse(JSON.stringify(run(call) ?? null)) };
        } catch (err) {
          if (err instanceof No)
            return { status: err.status, body: { error: err.code, message: err.message } };
          throw err;
        }
      }
      return { status: 404, body: { error: "not_in_sample", message: "This isn't part of the sample." } };
    },
    listen(hear) {
      listeners.add(hear);
      return () => listeners.delete(hear);
    },
    upload(file, voice) {
      const made = id("f");
      const [kind] = file.mimeType.split("/");
      uris.set(made, file.uri);
      const upload: Upload = {
        id: made,
        kind: kind === "image" || kind === "video" || kind === "audio" ? kind : "document",
        mimeType: file.mimeType,
        fileName: file.name,
        sizeBytes: file.size ?? 0,
        url: `/api/attachments/${made}`,
        ...(voice ? { voice: true } : {}),
      };
      uploads.set(made, upload);
      return upload;
    },
    file(path) {
      const [, x = ""] = /\/(?:attachments|media)\/([^/?]+)/.exec(path) ?? [];
      const uri = uris.get(x);
      const asset = w.files.get(x) ?? w.items.find((i) => i.primaryMediaId === x)?.photo;
      return uri ? { uri } : asset ? { asset } : null;
    },
    begin() {
      const say = (ms: number, chat: string, run: (c: DemoChat) => void) =>
        soon(ms, () => {
          const c = w.chats.find((x) => x.id === chat);
          if (c) run(c);
        });
      // Mira goes on with Rahul, unless somebody took the chat over.
      say(15_000, "c_rahul", (c) => c.ai && theyWrite(c, "16:30 please"));
      say(19_000, "c_rahul", (c) => {
        if (!c.ai) return;
        const m = add(c, {
          direction: "outbound",
          sender: MIRA,
          content: {
            type: "text",
            text: "Done! Saturday at 16:30 with Dr Anil. I'll remind you the day before. ✨",
          },
        });
        goesOut(c, m);
        updated(c, m);
      });
      say(40_000, "c_sneha", (c) => theyWrite(c, "Oh, and is it okay if I come 10 minutes late tomorrow?"));
    },
    stop() {
      for (const s of waiting) s();
      waiting.clear();
      listeners.clear();
    },
  };
}
