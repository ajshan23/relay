# Automations and other systems

## Call an API (`call_api`)

One request to the business's own system, filled in with saved values, and the parts of the answer later
steps use as `{{values.<name>.<part>}}`. Every call also saves `.http_status` and `.error`.

- **Shared rules:** `packages/core/src/automations/api-call.ts` (settings, filling in, reading the answer).
  The editor, the Test button and the worker all use it.
- **The call:** `packages/core/src/http-call.ts`, also used by the AI agent's own tools. Public addresses only,
  10 seconds, 1 MB. It follows redirects itself: a key and other headers never go to another website, and the
  data of a POST, PUT, PATCH or DELETE isn't passed on to one either.
- **In a run:** `apps/worker/src/automations/call-api.ts`. GET is tried again twice (no answer, 408, 429, 5xx).
  Anything that may change something is never repeated, and carries an `Idempotency-Key` that stays the same
  if the worker crashes mid-call.
- **Values in JSON:** in quotes they're escaped. Without quotes a number stays a number, text becomes text, and
  a missing value becomes `null`.
- **Keys:** table `saved_api_key`, encrypted with `CHANNEL_SECRET_KEY`, per branch and per website. Steps hold
  only the key's id, so it's never in a draft, a version or a run. The API never returns it.
- **Limits:** 300 calls and 30 tests a minute per business (`apiCallLimits`). Over that, a run waits for its
  turn. Every plan has the step.

Test it locally with `AGENT_TOOLS_ALLOW_PRIVATE=1`, which allows addresses on your own machine.

## Start from a webhook (trigger `webhook`)

Another system sends data to the automation's own link, `WEB_URL/webhooks/in/<secret>`, and the automation
starts for the person whose phone number is in it. Picked values are `{{webhook.<name>}}`.

- **The link** (`automation_webhook`) belongs to the automation, not to a version: a new link or a new secret
  header counts at once. The secret is found by its hash and kept encrypted (`CHANNEL_SECRET_KEY`), so people
  who edit automations can copy it again. Logs and error reports show `/webhooks/in/…`.
- **Receiving** (`apps/api/src/modules/webhooks/automations.ts`): JSON or form fields, up to 256 KB, 300 a minute
  per link. It checks, stores the request and queues the work in one transaction, and answers 202. The same
  event starts once: by the sender's event id (`eventIdHeaders`), else the same data within a minute.
- **Reading** (`packages/core/src/webhook.ts` and `phone.ts`): shared by the API, the worker and the editor.
  A number without a country code uses the country chosen in the trigger. One that isn't clear starts nothing.
- **Starting** (`routeWebhook` in `apps/worker/src/automations/runtime.ts`): finds the contact by phone or adds
  them with a closed chat, then the usual run rules (`enter`, shared with meeting automations).
- **The log** (`webhook_request`, tab "Requests"): what came in and what became of it. Kept 7 days, the data
  itself for the newest 200 per automation. Only people who edit automations see it. Cleaned every night with
  the old webhook copies.
- **A test run** from the editor uses the data of the last request.
- **Limits** are in `webhookLimits`. Every plan has the trigger.

## Wait for a webhook (`wait_webhook`)

The run pauses until the business's own system answers ("payment received") or the time is up (5 minutes to
30 days). Exits: Arrived, Nothing came. Picked values are `{{values.<name>.…}}`.

- **Which customer it's for**, one of two ways:
  - *A link for each customer*: `{{callback.<name>}}`, given to their system in a "Call an API" step. It is
    `WEB_URL/webhooks/answer/<run>.<name>.<signature>`, signed with `CHANNEL_SECRET_KEY`
    (`packages/core/src/webhook-answer.ts`). Nothing is stored for it, and a run always gets the same one.
    The editor refuses it in messages: whoever has it can answer for the customer.
  - *A value in it*: one address for everybody, the automation's own link with the step's name after it
    (`/webhooks/in/<secret>/<name>`). The value at `matchPath` has to equal `matchValue` of the run. The secret
    header applies here too. Changing the step's name changes the address.
- **Receiving** follows the rules of the start link (size, limit per minute, same event once). It announces
  `webhook.answered` with only the values the step keeps. For the fixed address it reads the step as it was in
  every published version, because runs finish on the version they started with.
- **Waiting** (`apps/worker/src/automations/runtime.ts`) looks back to the start of the run (`sinceStart`), so an
  early answer counts. An answer is used once, so a loop waits for the next one. Two steps may share a name:
  wait, send a reminder, wait again.
- **Pausing** an automation lets waiting runs finish. Archiving stops them.
- **The test address** in the editor is the fixed address, also for a step with a link for each customer. "Run
  test" in "Call an API" fills it in for `{{callback.<name>}}`.
- **Requests** shows answers too, with the step's name (`webhook_request.wait_name`).

## Marketing templates and opting out

"Send template" doesn't send a marketing template to someone who opted out on that number or everywhere. The
step takes "Couldn't send". This is the same rule broadcasts follow, for every automation.
