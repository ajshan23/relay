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
