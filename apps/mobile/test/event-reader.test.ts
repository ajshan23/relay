import assert from "node:assert/strict";
import { it } from "node:test";
import { createEventReader, type ServerEvent } from "../src/lib/event-reader";

const stream =
  'event: ready\r\ndata: {"resync":false}\r\nid: 1-0\r\nretry: 1200\r\n\r\n: a comment\n\nevent: presence\ndata: {"name":"Zoë 🙂"}\n\nevent: ping\ndata: {}\nid: 2-0\n\n';
const expected: ServerEvent[] = [
  { type: "ready", data: '{"resync":false}', id: "1-0" },
  { type: "presence", data: '{"name":"Zoë 🙂"}', id: "1-0" },
  { type: "ping", data: "{}", id: "2-0" },
];

it("reads the same events however the connection cuts them up", () => {
  const bytes = new TextEncoder().encode(stream);
  // Every size from one byte at a time (through the middle of "ë" and the emoji) to all at once.
  for (let size = 1; size <= bytes.length; size++) {
    const heard: ServerEvent[] = [];
    const read = createEventReader((e) => heard.push(e));
    for (let i = 0; i < bytes.length; i += size) read(bytes.slice(i, i + size));
    assert.deepEqual(heard, expected, `${size} bytes at a time`);
  }
});

it("waits for the end of an event", () => {
  const heard: ServerEvent[] = [];
  const read = createEventReader((e) => heard.push(e));
  read(new TextEncoder().encode("event: ping\ndata: {}\n"));
  assert.equal(heard.length, 0);
  read(new TextEncoder().encode("\n"));
  assert.equal(heard.length, 1);
});
