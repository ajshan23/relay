# Mira's pictures

Mira, Relay's mascot, is a Blender model (`marketing/mascot/blender/Mira-Polished.blend`, kept outside Git).
The app shows pictures made from it: `packages/ui/src/mira/*.webp`, used by `components/mira.tsx`.

To make them again, after changing her or to add a gesture:

```bash
blender -b marketing/mascot/blender/Mira-Polished.blend --python-exit-code 1 \
  -P apps/worker/scripts/mira/render.py -- <frames folder> 512 20 1 Wave,Idle,Thinking
cd apps/worker && npx tsx scripts/mira/sheets.ts <frames folder>
```

- `render.py` opens the model and never saves it. About 2 seconds a frame on an M5, 48 frames a gesture.
- `sheets.ts` needs every gesture in its list, because all of them share one crop: she keeps her size and place
  when one gesture follows another. Add a new one to `best` there and to `packages/ui/src/mira/pictures.ts`.

## Where she shows

- **Moving:** when somebody signs up or signs in, through the first day (`/onboarding`, `/start`, the first step on
  Today), when the agent goes live, and while WhatsApp is being connected.
- **Standing still:** beside questions ("Delete this?"), in empty and problem places.
- **Her face:** the agent's avatar when the agent is called Mira, and browser notifications.
- **Not** in a business's website chat: its customers don't know Relay's mascot.

People who ask their computer for less motion always see her standing still.
