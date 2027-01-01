/** Reading what somebody typed to start a chat with. */

const digits = (s: string) => s.replace(/\D/g, "");

/** What was typed, when it's a whole number with its country code: only its digits. */
export const typedPhone = (s: string): string | null =>
  /^\+?[\d\s().-]{8,}$/.test(s.trim()) && digits(s).length >= 8 && digits(s).length <= 15 ? digits(s) : null;

export const typedEmail = (s: string): string | null =>
  /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.trim()) ? s.trim().toLowerCase() : null;

/** What to look for: "+91 98470" finds 9198470…. */
export const searchWords = (s: string): string => (/^\+?[\d\s().-]+$/.test(s.trim()) ? digits(s) : s.trim());
