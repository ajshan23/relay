import type { Access } from "./phone-contacts";
import type { PhoneEntry } from "./phone-people";

/** `pnpm preview` only: made-up people, written the way people write numbers. */
const KEY = "relay.preview.contacts";
export const contactsAccess = async (): Promise<Access> =>
  (window.localStorage.getItem(KEY) as Access | null) ?? "ask";
export const askContacts = async (): Promise<Access> => {
  const now = contactsAccess();
  if ((await now) !== "ask") return now;
  window.localStorage.setItem(KEY, "all");
  return "all";
};
export const shareMoreContacts = async () => window.localStorage.setItem(KEY, "all");

const person = (name: string, number?: string, email?: string, label = "mobile"): PhoneEntry => ({
  id: name,
  name,
  phones: number ? [{ label, number }] : [],
  emails: email ? [email] : [],
});
export const readContacts = async (): Promise<PhoneEntry[]> => [
  person("Anjali Nair", "098460 11223"),
  person("Amma", "94470 55001"),
  person("Basheer Electrician", "+91 98950 33445"),
  person("Dr Anil Kumar", "0484 235 6789", "anil@clinic.example", "work"),
  person("Deepa Varma", "+971 50 123 4567"),
  person("Farhan Ali", "97450 88112", "farhan@example.com"),
  person("Gas booking", "1906"),
  person("Joseph Mathew", "98000 00004"),
  person("Lakshmi Pillai", "00919747012345"),
  person("March 3", "99460 70707"),
  person("Priya from the gym", "+91 98000 00001"),
  person("Rahul Plumber", "(0) 90482-33110"),
  person("Sana Ibrahim", undefined, "Sana.Ibrahim@Example.com"),
  person("Thomas Kutty", "81290 45454"),
  person("വിനോദ് കുമാർ", "9633 221 100"),
];
