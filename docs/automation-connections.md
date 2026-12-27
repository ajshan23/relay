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

## Marketing templates and opting out

"Send template" doesn't send a marketing template to someone who opted out on that number or everywhere. The
step takes "Couldn't send". This is the same rule broadcasts follow, for every automation.
