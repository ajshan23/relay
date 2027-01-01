# New colours (saved for later)

Nothing here is in the product yet. The owner chose to keep today's purple for now and try this another time.

**Keep:** the logo's shape, the layout, Inter, the phone app's glass and rounded corners.
**Change:** the colours, as one fixed pair. The first is the team's: buttons, the team's messages, the logo's first
bar. The second is Mira's: her messages, the logo's second bar, her feathers.

| Option | Team | Mira | "Needs you" label | App icon |
|---|---|---|---|---|
| Raspberry and apricot (recommended) | `#9b1650` | `#ffb199` | stays yellow | on raspberry |
| Ink and marigold | `#1b2a4a` | `#ffb020` | rose | on marigold, not navy; dark mode buttons need another colour |
| Burgundy and gold | `#6b1d3a` | `#ffb454` | blue | on burgundy |

All text passes 4.5:1 in light and dark. Raspberry is close to the red for errors, so an error always needs an icon
and words as well.

To see them on the real screens (owner only): https://claude.ai/artifact/6ixnumy8twp7w3ZqSQTh8y. Its `handover.md`,
`palettes.json` and `report.md` hold every light and dark value, the scripts that made them, and the research.

## Where the purple is

- `packages/ui/src/styles/globals.css` and its copy `apps/mobile/src/lib/theme.ts` (a test keeps them equal; the
  phone's bubbles and chat background are only in the second)
- `brand/`, `apps/web/src/app/icon.svg`, `apps/kairos-dashboard/src/app/icon.svg`, `apps/mobile/assets/`,
  `apps/mobile/app.json`
- `packages/email/src/templates/layout.tsx`, `apps/web/src/components/account/brand-backdrop.tsx`
- The website chat's default: `packages/core/src/webchat.ts` and `apps/web/public/chat.js`, and the first choice in
  `apps/web/src/components/settings/website-chat.tsx`. Colours customers saved stay theirs.
- Mira: `packages/ui/src/mira/`, `apps/web/public/mira.png`
- The public website (relay-site): `globals.css`, `icon.svg`, `og.jpg`, `src/mira/`, and colours written directly in
  `brand-backdrop.tsx`, `legal-page.tsx`, `sections.tsx` and `pricing.tsx`

Change everything on the same day.

## Small things still to fix in the phone app

- The chat list shows "Voice message: voice-note.ogg" after sending one; it should say "Voice message".
- After choosing a quick reply, the + menu shows for a moment while the sheet closes.
- The first chat opened shows white for about 0.3 seconds in the browser. Check on a real phone.
