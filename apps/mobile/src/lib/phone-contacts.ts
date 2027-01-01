import {
  Contact,
  ContactField,
  type ContactsPermissionResponse,
  getPermissionsAsync,
  requestPermissionsAsync,
} from "expo-contacts";
import type { PhoneEntry } from "./phone-people";

/** The phone's own contacts. They're only read, when somebody asks to pick from them, and never changed. */

/** `some`: on iOS 18 and later, people can share only a few of their contacts with an app. */
export type Access = "ask" | "all" | "some" | "denied";

const access = (r: ContactsPermissionResponse): Access =>
  r.granted ? (r.accessPrivileges === "limited" ? "some" : "all") : r.canAskAgain ? "ask" : "denied";

export const contactsAccess = async (): Promise<Access> => access(await getPermissionsAsync());
/** Asks with the phone's own question. Saying no to it is final on an iPhone. */
export const askContacts = async (): Promise<Access> => {
  const now = access(await requestPermissionsAsync());
  return now === "ask" ? "denied" : now;
};
/** iOS 18 and later: choose which others to share with Relay. */
export const shareMoreContacts = async () => void (await Contact.presentAccessPicker());

export async function readContacts(): Promise<PhoneEntry[]> {
  const all = await Contact.getAllDetails([
    ContactField.FULL_NAME,
    ContactField.COMPANY,
    ContactField.PHONES,
    ContactField.EMAILS,
  ] as const);
  return all.map((c) => ({
    id: c.id,
    name: c.fullName?.trim() || c.company?.trim() || "",
    phones: (c.phones ?? []).flatMap((p) => (p.number ? [{ label: p.label, number: p.number }] : [])),
    emails: (c.emails ?? []).flatMap((e) => (e.address ? [e.address] : [])),
  }));
}
