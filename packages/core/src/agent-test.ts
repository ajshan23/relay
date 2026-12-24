/*
 * Testing an agent on the real WhatsApp number before customers get it: while it's "testing" it answers
 * only its testers. Someone becomes one by sending a ready-made message that holds a code, which also
 * works when WhatsApp hides their phone number.
 */

/** How long a code works. It only lets someone be answered by the agent, so a day is fine. */
export const testCodeHours = 24;

export function newTestCode(random: () => number = Math.random): string {
  return String(Math.floor(random() * 900_000) + 100_000);
}

/** The message that's ready in WhatsApp after scanning. */
export const testMessage = (agentName: string, code: string) =>
  `Hi ${agentName}, I'd like to test you. My code is ${code}`;

/** The code in a message, however it was retyped around it, or null. */
export function testCodeIn(text: string): string | null {
  return /\bcode is:?\s*(\d{6})\b/i.exec(text)?.[1] ?? null;
}

/** WhatsApp's own link that opens a chat with a number and a message ready to send. */
export function whatsappLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

/** What a new tester hears first. */
export const testGreeting = (agentName: string) =>
  `Hi, it's ${agentName} 👋 You're testing me now, and customers don't get answers from me yet. Ask me anything a customer would.`;
