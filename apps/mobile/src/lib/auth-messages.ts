/** Sign-in problems in words. The same wording as the web app (components/account/auth-helpers.ts). */
const messages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Wrong email or password. Try again.",
  INVALID_EMAIL: "That doesn't look like an email address.",
  INVALID_OTP: "That code isn't right. Try again.",
  OTP_EXPIRED: "That code has expired. Send a new one.",
  TOO_MANY_ATTEMPTS: "Too many wrong codes. Send a new one.",
};

export function authErrorMessage(error: { code?: string; status?: number }): string {
  if (error.code && messages[error.code]) return messages[error.code] as string;
  if (error.status === 429) return "Too many tries. Wait a minute and try again.";
  // No status: the request never reached Relay.
  if (!error.status) return "Can't reach Relay. Check your internet connection and try again.";
  return "Something went wrong. Try again.";
}

export const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
