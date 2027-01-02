import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type {
  CallEntry,
  ConversationDetail,
  ConversationPage,
  Counts,
  MediaItem,
  Message,
  MessagePage,
  PlannedMessage,
  StarredMessage,
  Upload,
} from "@relay/core/inbox-types";
import { createDemo, type Demo } from "../src/demo/server";
import type { Gap } from "../src/lib/agent";
import type { Item } from "../src/lib/catalog";
import type { ContactDetail, ContactRow } from "../src/lib/contacts";
import { replyLock } from "../src/lib/message-words";
import type { Today } from "../src/lib/today";

/** Looking around with sample data: the same questions the app asks Relay, on a clock that goes as fast as we like. */

const START = Date.parse("2027-01-05T08:00:00Z");
let clock = START;
let timers: { at: number; run: () => void }[] = [];
let demo: Demo;
let heard: { type: string; data: Record<string, unknown> }[] = [];

const pass = (ms: number) => {
  const end = clock + ms;
  for (;;) {
    const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((t) => t !== next);
    clock = next.at;
    next.run();
  }
  clock = end;
};
beforeEach(() => {
  clock = START;
  timers = [];
  heard = [];
  demo = createDemo({
    now: () => clock,
    later: (run, ms) => {
      const t = { at: clock + ms, run };
      timers.push(t);
      return () => {
        timers = timers.filter((x) => x !== t);
      };
    },
  });
  demo.listen((type, data) => heard.push({ type, data: JSON.parse(data) }));
});
const ask = <T>(method: string, path: string, body?: unknown): T => {
  const a = demo.answer(method, path, body);
  assert.equal(a.status, 200, `${method} ${path}: ${JSON.stringify(a.body)}`);
  return a.body as T;
};
const K = "branch=b_kochi";
const messages = (chat: string) => ask<MessagePage>("GET", `/conversations/${chat}/messages`).messages;
const last = (chat: string) => messages(chat).at(-1) as Message;
const rows = (view: string, q = "") =>
  ask<ConversationPage>("GET", `/conversations?${K}&view=${view}&q=${q}`).conversations;

describe("the sample business", () => {
  it("has something on every screen", () => {
    const counts = ask<Counts>("GET", `/conversations/counts?${K}`);
    for (const view of [
      "open",
      "needs_you",
      "ai",
      "mine",
      "unassigned",
      "mentions",
      "snoozed",
      "closed",
    ] as const) {
      assert.ok(counts[view] > 0, view);
      assert.equal(rows(view).length, counts[view], view);
    }
    assert.ok(counts.unread >= 3);
    const today = ask<Today>("GET", `/today?${K}`);
    assert.equal(today.waiting.length, counts.needs_you);
    assert.ok(today.handling.length && today.handled.length && today.bookings.length && today.mira.questions);
    assert.ok(ask<{ calls: CallEntry[] }>("GET", `/calls?${K}&show=missed`).calls.length);
    assert.ok(ask<{ stars: StarredMessage[] }>("GET", "/stars").stars.length);
    assert.ok(ask<{ items: Item[] }>("GET", `/catalog/search?${K}&q=&limit=30`).items.length > 4);
    assert.ok(ask<{ contacts: ContactRow[] }>("POST", `/contacts/query?${K}`, {}).contacts.length > 20);
    for (const path of [
      "/me",
      "/templates",
      "/channels",
      `/agents?${K}`,
      `/agents/lessons?${K}`,
      `/quick-replies?${K}`,
    ])
      ask("GET", path);
    for (const period of ["yesterday", "week"]) ask("GET", `/today/digest?${K}&period=${period}`);
  });

  it("opens every chat, person, call and file", () => {
    for (const branch of ["b_kochi", "b_calicut"])
      for (const c of ask<ConversationPage>("GET", `/conversations?branch=${branch}&view=all`)
        .conversations) {
        const d = ask<ConversationDetail>("GET", `/conversations/${c.id}`);
        assert.equal(d.conversation.title, c.title);
        assert.equal(d.conversation.windowOpen, c.windowOpen);
        // Only where WhatsApp's 24 hours are over something has to come first.
        assert.equal(!replyLock(d, clock), !["c_joseph"].includes(c.id), c.id);
        const all = messages(c.id);
        assert.deepEqual(
          all.map((m) => m.sentAt),
          all.map((m) => m.sentAt).sort(),
          `${c.id} is in order`,
        );
        for (const a of all.flatMap((m) => m.attachments)) assert.ok(demo.file(a.url), a.url);
        for (const at of ["planned", "assignees"]) ask("GET", `/conversations/${c.id}/${at}`);
        ask("GET", `/automations/chat/${c.id}?branch=${branch}`);
        ask("POST", `/conversations/${c.id}/draft`);
      }
    for (const p of ask<{ contacts: ContactRow[] }>("POST", `/contacts/query?${K}`, { pageSize: 99 })
      .contacts)
      assert.equal(ask<ContactDetail>("GET", `/contacts/${p.id}?${K}`).contact.name, p.name);
    for (const c of ask<{ calls: CallEntry[] }>("GET", `/calls?${K}&show=all`).calls) {
      ask("GET", `/calls/${c.id}`);
      const kept = ask<{ recording: { attachmentId: string } | null }>("GET", `/calls/${c.id}/details`);
      if (kept.recording) assert.ok(demo.file(`/api/attachments/${kept.recording.attachmentId}`));
    }
    for (const i of ask<{ items: Item[] }>("GET", `/catalog/search?${K}`).items)
      if (i.primaryMediaId)
        assert.ok(demo.file(`/api/catalog/media/${i.primaryMediaId}/file?${K}&preview=1`));
  });

  it("scrolls back through a long chat, a page at a time", () => {
    const seen = new Set<string>();
    let before: string | null = null;
    let pages = 0;
    do {
      const page: MessagePage = ask(
        "GET",
        `/conversations/c_divya/messages${before ? `?before=${before}` : ""}`,
      );
      for (const m of page.messages) assert.ok(!seen.has(m.id) && seen.add(m.id));
      before = page.nextBefore;
      pages++;
    } while (before);
    assert.deepEqual([pages, seen.size], [3, 123]);
  });
});

describe("trying things", () => {
  it("sends a reply: its ticks move, and the customer answers", () => {
    const { message } = ask<{ message: { id: string } }>("POST", "/conversations/c_priya/messages", {
      text: "Come today at 5:30",
      replyToMessageId: messages("c_priya")[0]?.id,
    });
    assert.deepEqual([last("c_priya").id, last("c_priya").status], [message.id, "sending"]);
    assert.ok(last("c_priya").replyTo);
    pass(3_000);
    assert.equal(last("c_priya").status, "read");
    const ticks = heard
      .filter((h) => h.type === "message.updated")
      .map((h) => (h.data.tick as { status: string }).status);
    assert.deepEqual(ticks, ["sent", "delivered", "read"]);
    assert.ok(!rows("needs_you").some((r) => r.id === "c_priya"));
    pass(3_000);
    assert.equal(last("c_priya").direction, "inbound");
    assert.equal(rows("needs_you").find((r) => r.id === "c_priya")?.unreadCount, 1);
    ask("POST", "/conversations/c_priya/read");
    assert.equal(rows("open").find((r) => r.id === "c_priya")?.unreadCount, 0);
  });

  it("keeps WhatsApp's 24 hours, and a template opens them again", () => {
    const no = demo.answer("POST", "/conversations/c_joseph/messages", { text: "Hi" });
    assert.equal(no.status, 409);
    ask("POST", "/conversations/c_joseph/messages", {
      templateId: "tp_1",
      values: { customer_name: "Joseph", business_name: "Lumen Dental", appointment_time: "Monday at 10" },
    });
    assert.match(String(last("c_joseph").content.body), /^Hi Joseph, .*Monday at 10/);
    pass(6_000);
    assert.ok(ask<ConversationDetail>("GET", "/conversations/c_joseph").conversation.windowOpen);
  });

  it("sends photos from this phone, products, and something on to another chat", () => {
    const up = demo.upload({ uri: "file:///p.jpg", name: "p.jpg", mimeType: "image/jpeg", size: 9 });
    ask("POST", "/conversations/c_leena/messages", { uploadId: up.id, text: "Our new room" });
    const sent = last("c_leena");
    assert.deepEqual([sent.type, sent.content.caption], ["image", "Our new room"]);
    assert.deepEqual(demo.file(sent.attachments[0]?.url ?? ""), { uri: "file:///p.jpg" });
    const { upload } = ask<{ upload: Upload }>("POST", "/uploads/copy", { attachmentId: up.id });
    ask("POST", "/conversations/c_omar/messages", { uploadId: upload.id, forwarded: true });
    assert.ok(last("c_omar").forwarded);
    assert.deepEqual(demo.file(upload.url), { uri: "file:///p.jpg" });
    ask("POST", "/conversations/c_omar/send-items", { itemIds: ["it_1"], action: "book" });
    assert.match(String(last("c_omar").content.body), /Whitening/);
    const shown = ask<{ items: MediaItem[] }>("GET", "/media?chat=c_leena&show=photos").items;
    assert.equal(shown.length, 1);
    assert.ok(ask<{ items: MediaItem[] }>("GET", "/media?contact=p_divya&show=links").items.length);
  });

  it("plans a message, moves it, and sends it when it's time", () => {
    const planned = () => ask<{ planned: PlannedMessage[] }>("GET", "/conversations/c_omar/planned").planned;
    const at = (ms: number) => new Date(clock + ms).toISOString();
    const { id } = ask<{ id: string }>("POST", "/conversations/c_omar/planned", {
      sendAt: at(60_000),
      reply: { text: "Later" },
    });
    ask("PATCH", `/conversations/c_omar/planned/${id}`, { sendAt: at(120_000) });
    pass(61_000);
    assert.equal(planned().length, 1);
    pass(60_000);
    assert.equal(planned().length, 0);
    assert.equal(messages("c_omar").filter((m) => m.content.text === "Later").length, 1);
    ask("POST", "/conversations/c_omar/planned", { sendAt: at(999_000), reply: { text: "Now" } });
    ask("PATCH", `/conversations/c_omar/planned/${planned()[0]?.id}`, { now: true });
    pass(1);
    assert.ok(messages("c_omar").some((m) => m.content.text === "Now"));
  });

  it("goes on by itself: Mira books Rahul, unless somebody takes over", () => {
    demo.begin();
    pass(25_000);
    assert.match(String(last("c_rahul").content.text), /^Done! Saturday at 16:30/);
    assert.equal(rows("ai").length, 1);
    ask("POST", "/automations/chat/c_rahul/stop");
    assert.equal(rows("ai").length, 0);
    demo.stop();
    const before = messages("c_sneha").length;
    pass(60_000);
    assert.equal(messages("c_sneha").length, before);
  });

  it("stars, reacts, closes, gives to somebody, and puts away until later", () => {
    const m = messages("c_omar")[1]?.id;
    ask("PUT", `/stars/${m}`);
    assert.ok(ask<{ stars: StarredMessage[] }>("GET", "/stars?chat=c_omar").stars.some((s) => s.id === m));
    ask("DELETE", `/stars/${m}`);
    ask("POST", `/conversations/c_omar/messages/${m}/react`, { emoji: "👍" });
    assert.deepEqual(messages("c_omar")[1]?.reactions, [{ emoji: "👍", by: null, mine: true }]);
    ask("PATCH", "/conversations/c_omar", { assignedUserId: "u_nikhil", status: "closed" });
    assert.ok(rows("closed").some((r) => r.id === "c_omar" && r.assignee?.name === "Nikhil Das"));
    ask("PATCH", "/conversations/c_divya", { snoozedUntil: new Date(clock + 60_000).toISOString() });
    assert.ok(rows("snoozed").some((r) => r.id === "c_divya"));
    pass(61_000);
    assert.ok(rows("open").some((r) => r.id === "c_divya"));
  });

  it("shows translations, and says when it only marks the place", () => {
    const [m] = messages("c_arjun");
    const to = (lang: string) =>
      ask<{ translations: Record<string, { text: string | null }> }>(
        "POST",
        "/conversations/c_arjun/translate",
        {
          messageIds: [m?.id],
          to: lang,
        },
      ).translations[m?.id ?? ""]?.text;
    assert.equal(to("en"), "Hello, how much does teeth whitening cost?");
    assert.equal(to("ml"), null);
    assert.match(to("hi") ?? "", /^\[Hindi\] /);
    const r = ask<{ text: string; language: string }>("POST", "/conversations/c_arjun/translate-reply", {
      text: "Yes",
    });
    assert.deepEqual([r.language, r.text], ["Malayalam", "[Malayalam] Yes"]);
  });

  it("keeps contacts: adds, changes, refuses a second one, brings in a phone's", () => {
    const people = () =>
      ask<{ contacts: ContactRow[] }>("POST", `/contacts/query?${K}`, { q: "New Person" }).contacts;
    const { contact } = ask<{ contact: { id: string } }>("POST", `/contacts?${K}`, {
      name: "New Person",
      phone: "+91 97000 00001",
    });
    assert.equal(people()[0]?.phone, "919700000001");
    assert.equal(demo.answer("POST", `/contacts?${K}`, { phone: "919700000001" }).status, 409);
    ask("PATCH", `/contacts/${contact.id}?${K}`, { tagIds: ["t_vip"] });
    ask("POST", `/contacts/${contact.id}/notes?${K}`, { body: "Hello" });
    assert.equal(ask<ContactDetail>("GET", `/contacts/${contact.id}?${K}`).notes[0]?.body, "Hello");
    const sheet = `\uFEFFName,Phone,Email\n"=""Anna, ""B""""""","=""919700000002""",\n"=""Other""","=""919700000001""",\n`;
    type Import = { import: { id: string; status: string; created: number; updated: number } };
    const { import: it } = ask<Import>("POST", `/contacts/imports?${K}`, { text: sheet });
    assert.equal(it.status, "mapping");
    ask("POST", `/contacts/imports/${it.id}/start?${K}`, { onMatch: "skip" });
    let now = ask<Import>("GET", `/contacts/imports/${it.id}?${K}`).import;
    for (let i = 0; i < 5 && now.status !== "done"; i++)
      now = ask<Import>("GET", `/contacts/imports/${it.id}`).import;
    assert.deepEqual([now.status, now.created, now.updated], ["done", 1, 1]);
    assert.ok(
      ask<{ contacts: ContactRow[] }>("POST", `/contacts/query?${K}`, {
        q: "anna",
      }).contacts[0]?.name?.startsWith('Anna, "B"'),
    );
    ask("DELETE", `/contacts/${contact.id}?${K}`);
    assert.equal(people().length, 0);
  });

  it("teaches Mira, pauses her, and keeps quick replies", () => {
    const gaps = () => ask<{ gaps: Gap[] }>("GET", `/agents/gaps?${K}`).gaps;
    const before = gaps().length;
    ask("POST", `/agents/gaps/${gaps()[0]?.id}/answer?${K}`, { question: "a", answer: "b" });
    assert.equal(gaps().length, before - 1);
    ask("POST", `/agents/ag_kochi/status?${K}`, { status: "paused" });
    assert.equal(ask<{ agents: { status: string }[] }>("GET", `/agents?${K}`).agents[0]?.status, "paused");
    ask("POST", `/quick-replies?${K}`, { shortcut: "new", title: "New", body: "New", branchId: null });
    assert.equal(demo.answer("POST", `/quick-replies?${K}`, { shortcut: "new" }).status, 409);
  });

  it("starts a chat with a new number, which needs a template first", () => {
    const { conversationId } = ask<{ conversationId: string }>("POST", `/conversations/start?${K}`, {
      channelAccountId: "ch_wa",
      phone: "919711112222",
    });
    const d = ask<ConversationDetail>("GET", `/conversations/${conversationId}`);
    assert.deepEqual([d.conversation.windowOpen, d.conversation.title], [false, "+919711112222"]);
    assert.equal(
      ask<{ conversationId: string }>("POST", `/conversations/start?${K}`, {
        channelAccountId: "ch_wa",
        phone: "919711112222",
      }).conversationId,
      conversationId,
    );
  });
});
