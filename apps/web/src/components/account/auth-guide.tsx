"use client";

import { type MiraMood, MiraSays } from "@relay/ui/components/mira";
import { usePathname } from "next/navigation";

/** What Mira says above the card on each signed-out screen, until onboarding where she reacts as people type. */
const words: [path: string, mood: MiraMood, text: string][] = [
  ["/sign-up", "wave", "Hi, I'm Mira! Make an account and I'll start getting to know your business."],
  ["/sign-in", "wave", "Welcome back! Your chats are right where you left them."],
  ["/verify-email", "present", "I've sent you a code. It should be there in a few seconds."],
  ["/accept-invitation", "excited", "Your team is waiting for you. Come on in!"],
  ["/forgot-password", "listening", "It happens to everyone. I'll email you a way back in."],
  ["/reset-password", "wink", "Pick a new one. I won't look."],
  ["/choose-password", "wink", "Pick a password. I won't look."],
];

export function AuthGuide() {
  const pathname = usePathname();
  const found = words.find(([path]) => pathname.startsWith(path));
  if (!found) return null;
  const [, mood, text] = found;
  return (
    <MiraSays mood={mood} once>
      {text}
    </MiraSays>
  );
}
