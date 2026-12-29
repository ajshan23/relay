import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { Access } from "@relay/core/permissions";

/* Who gets a browser notification about a chat. No database is used. */
process.env.DATABASE_URL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.NODE_ENV = "test";
const { mayHear } = await import("../src/modules/events/routes");

const owner = (userId: string): Access => ({ orgId: "o", userId, owner: true, grants: [] });
const chat = (assignedUserId: string | null, orgId = "o") => ({
  orgId,
  branchId: "b",
  channelId: "c",
  assignedUserId,
});
const event = { type: "team.needed", conversationId: "x", branchId: "b", messageId: "m" } as const;

// Importing the routes opens connections nothing here uses.
after(() => {
  setTimeout(() => process.exit(), 200).unref();
});

describe("a chat that needs the team", () => {
  it("is everybody's while nobody has it, and only its person's after", () => {
    assert.equal(mayHear(owner("me"), event, chat(null)), true);
    assert.equal(mayHear(owner("me"), event, chat("me")), true);
    assert.equal(mayHear(owner("me"), event, chat("somebody else")), false);
  });
  it("is never another business's, or for someone who can't see the chat", () => {
    assert.equal(mayHear(owner("me"), event, chat(null, "other")), false);
    assert.equal(mayHear({ ...owner("me"), owner: false }, event, chat("me")), false);
    assert.equal(mayHear(owner("me"), event, null), false);
  });
});
