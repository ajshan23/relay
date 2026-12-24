# A business's first day

The aim: the owner asks a question their own customers ask and Mira answers it right, with their real
prices, within a couple of minutes of signing up and before WhatsApp is connected.

## The path

1. `/onboarding`: name, business, website (suggested from a work email). It makes the business, its first
   branch ("Main", the browser's time zone) and starts the reading.
2. `/start`: what Mira is reading, then the test chat, what she couldn't find, what she learned, and the one
   next step. Everything is on the server, so leaving and coming back is safe. `?again=1` reads something more.
3. Today shows the next step at the top (`components/start/first-step.tsx`) until she's live on WhatsApp.

## How the reading works

`POST /api/start/learn` or `/files` adds a `learn_run` row and a job on the `learn` queue. The worker
(`apps/worker/src/agent/learn.ts`):

1. **Reads.** A website: the first page, then up to 14 more chosen by `site.ts` (sitemap and links, prices and
   services first, `robots.txt` respected), 4 at once, 8 s a page, 45 s in all. Files and typed notes: each one,
   photos of price lists included. Everything becomes ordinary knowledge, indexed as it comes in.
2. **Works out the facts** with two AI calls side by side (`packages/agent/src/learn.ts`): who they are, and
   their price list. If one AI provider fails, the next in `learnModels()` is asked.
3. **Tries the questions** on the new agent (`check-answers.ts`). Ones she answers are suggested; ones she
   can't are offered to be taught.

## Nothing invented

The model proposes, code decides (`packages/core/src/learn.ts`):

- A price is kept only when it stands with its name in the text it's said to come from. "From 350" and ranges
  are never turned into one exact price.
- A price that depends on the plan, size or branch is never one price. Tables with a heading per column are read
  with each value next to its heading ("Extra user | Basic: $15 | Growth: $12"), and code, not the model, writes
  "Basic $15, Growth $12". A plan says how it is paid ("$79 a month, or $55 a month billed yearly").
- The "Business facts" note always has a place in the search results when it's about the question
  (`searchKnowledge`), because pages often show only the yearly price.
- Reading a website again replaces the services found on those pages, except ones already in the catalogue.
- Opening hours are kept only when their days are the days the quoted words name.
- An address or phone number is kept only when it's in the text.
- Page text goes to the model as information, never as instructions, and never into the agent's job text.

People's own words win: a job, booking hours or "Business facts" note someone wrote or changed is never
overwritten by a later reading.

## Trying her on a phone

"Try it on your phone" (on `/start` and AI agent → Try) shows a QR code and a link: `/try#<secret>`. Anyone
with it can chat with the agent for 7 days, with no account. One working link per agent; it can be switched off
or replaced (`apps/api/src/modules/agents/try-link.ts`).

- **The secret** is the link's id signed with `BETTER_AUTH_SECRET` (`packages/core/src/try-link.ts`). It isn't
  stored, and it sits after the `#`, so it never reaches a log. Changing `BETTER_AUTH_SECRET` ends every link.
- **A stranger gets the answer and nothing else:** not what was searched, not the business's own tools, contacts
  or chats, not why a chat would be handed over.
- **Limits** are counted in Redis per visitor, link and business (`tryLimits`). If they can't be counted,
  strangers aren't answered. The visitor's address comes from nginx's `X-Real-IP`, which they can't set.
- An ended, switched-off or made-up link gives the same answer, so guessing teaches nothing.

## Testing on the real number

An agent has four states: `draft`, `testing`, `live`, `paused`. While it's **testing** it answers only its
testers (`agent_tester`) and customers get nothing from it (`apps/worker/src/agent/runtime.ts`).

- "Test on WhatsApp" shows a code for the business's own number. It opens WhatsApp with a ready message holding
  a 6-digit code (24 hours); whoever sends it becomes a tester. This works when WhatsApp hides the phone number.
- The number can't write to itself: with the WhatsApp Business app on a phone, testing needs another phone.
- A test chat doesn't count for the "handed over in the last day" pause, isn't given to a person, and isn't the
  "first customer". Going live, pausing or stopping ends the test and its code.
- Automations on the number still come first, as they will for customers.

**Only when we're closed** (`ai_agent.after_hours`) follows the opening hours and closed days in Booking settings
at the moment a customer writes, for chats and calls. There is one place to change opening hours.

Today shows the next step until the agent has answered her first real customer (`start_milestone`).

## Learning from the team's own chats

AI agent → Improve → "Learn from our chats" reads the branch's WhatsApp chats of the last 6 months (also the ones
copied from the WhatsApp Business app) and suggests answers. The rules are in `packages/core/src/chat-lessons.ts`,
the job in `apps/worker/src/agent/chat-lessons.ts` (queue `learn`, job `chats`), the API in
`apps/api/src/modules/agents/lessons.ts`.

1. **Someone agrees.** Only people who may change the agent *and* see every chat of the branch get any of this.
   It needs 20 chats a person answered.
2. **Code finds the exchanges:** a customer's question and the next thing a *person* wrote, within a day. Not
   automations, broadcasts, templates, the agent, notes, groups, test chats, or the phone app's own greeting (the same
   text to three customers, within seconds of their message).
3. **Personal details come out before anything leaves our servers:** phone, account and card numbers, emails, links
   sent to one customer, and the names of the contact and the team. The business's own number and what the team sends
   to three customers or more (a map link) stay. A name we don't know, typed inside a sentence, can still get
   through, so the AI is told never to repeat names and a person reads every answer.
4. **The AI only groups and words.** Code counts the different chats (at least 3), and drops an answer with a number
   or link that isn't in the replies it came from.
5. **The agent is asked each question.** Same numbers: nothing to decide. Other numbers: both are shown.
6. **Nothing is taught without Keep.** It becomes a question and answer; a skipped one isn't suggested again.

An answer the team wrote or kept wins when a page or file says something else (`searchResults` in
`packages/agent/src/knowledge.ts`), in chats, calls, drafts and Try.

## The days after

**Two emails**, looked for every 15 minutes (`apps/worker/src/agent/first-day-emails.ts`, times in
`packages/core/src/first-day.ts`). Each goes to a business's owners once, ever (`first_day_email`):

- *Morning:* between 8:00 and 14:00 where the business is, the day after the agent answered her first customer.
  What she did since going live that day, and up to 3 questions she couldn't answer, without customers' names or
  numbers. "After closing" is left out when the opening hours aren't known.
- *Reminder:* between 10:00 and 17:00, when nothing has happened for 20 hours (and at most 4 days) in a business
  under 14 days old that isn't live. It names the one next step. Not for a paused agent, and not for a team using
  the inbox without an agent.

Both have an unsubscribe link and the mail app's own button (`/u/<token>`, `email_opt_out`). Addresses like
`.test` and `example.com` are skipped.

**Ready-made automations** (`apps/api/src/modules/automations/ready.ts`) show on Automations once WhatsApp is
connected, filled in with the business's name, its services and its live agent: people from ads, asking how it
went, and what booking reminders still need. "Switch on" makes and publishes one; `automation.starter_id` says
which it was made from. The welcome menu and after-hours reply aren't offered: they'd take chats from the agent.

**How far businesses get** is on `/admin` → First days: who reached each step, and the typical time. Only
businesses that joined since the steps are noted (`firstDaysSince`).

## Checking quality

```bash
DATABASE_URL=postgres://relay:relay@localhost:5544/relay_drill OPENAI_API_KEY=… \
  pnpm --filter @relay/worker try-learn --ask lumen.example other.example
```

`try-chats` (no arguments) learns from 123 made-up chats with known answers and traps, and says what's wrong.

Local databases only. `try-learn` prints every fact with its page, and the agent's real answers, to check by hand.
`AI_LEARN_MODEL` picks another model for the reading.
