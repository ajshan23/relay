import { countryOfPhone, readPhone } from "@relay/core/phone";

/*
 * People from the phone's own contacts, as Relay keeps them: one number in digits with its country code. Most
 * phones have numbers without one ("098470 55512"), so those are read as numbers of a home country.
 */

/** Somebody as the phone has them. */
export type PhoneEntry = {
  id: string;
  name: string;
  phones: { label?: string | null; number: string }[];
  emails: string[];
};

/** Somebody who can be added. */
export type Person = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  /** In Relay already, by one of their numbers or their email address. */
  there: boolean;
};

/** The numbers and addresses of a branch's contacts. */
export type Known = { phones: ReadonlySet<string>; emails: ReadonlySet<string> };
const nobody: Known = { phones: new Set(), emails: new Set() };

const withCode = (number: string) => /^[(\s]*(\+|00)/.test(number);
const isMobile = (label?: string | null) => /mobile|cell|iphone|whats/i.test(label ?? "");
const isEmail = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);

/** Whether some of them have only numbers that need a country to be read. */
export const needsCountry = (entries: PhoneEntry[]) =>
  entries.some((e) => e.phones.length > 0 && !e.phones.some((p) => withCode(p.number)));

/**
 * The people who can be added, by name, and how many can't: nobody can be written to without a number or an
 * email address. The number Relay knows goes before others, then the mobile one. Two entries with one number
 * are one person.
 */
export function toPeople(entries: PhoneEntry[], country: string | null, known: Known = nobody) {
  const people: Person[] = [];
  const seen = new Set<string>();
  let without = 0;
  for (const e of entries) {
    const phones = [...e.phones]
      .sort((a, b) => Number(isMobile(b.label)) - Number(isMobile(a.label)))
      .map((p) => readPhone(p.number, country))
      .filter((p): p is string => !!p);
    const emails = e.emails.map((x) => x.trim().toLowerCase()).filter(isEmail);
    const phone = phones.find((p) => known.phones.has(p)) ?? phones[0] ?? null;
    const email = emails.find((x) => known.emails.has(x)) ?? emails[0] ?? null;
    const key = phone ?? email;
    if (!key) without++;
    else if (!seen.has(key)) {
      seen.add(key);
      people.push({
        id: e.id,
        name: e.name.replace(/\s+/g, " ").trim().slice(0, 120) || null,
        phone,
        email,
        there: (!!phone && known.phones.has(phone)) || (!!email && known.emails.has(email)),
      });
    }
  }
  people.sort((a, b) =>
    a.name && b.name ? a.name.localeCompare(b.name) : Number(!a.name) - Number(!b.name),
  );
  return { people, without };
}

/**
 * The home country for numbers without a code: that of the business's own number, else the one most of the
 * phone's full numbers are from, else the phone's region.
 */
export function homeCountry(businessPhone: string | null, entries: PhoneEntry[], locale: string) {
  const ours = countryOfPhone(businessPhone);
  if (ours) return ours;
  const counts = new Map<string, number>();
  for (const e of entries)
    for (const p of e.phones) {
      const c = withCode(p.number) ? countryOfPhone(readPhone(p.number)) : null;
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  const most = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return most ?? /[-_]([A-Z]{2})\b/.exec(locale)?.[1] ?? null;
}

/**
 * The same list as a spreadsheet, for the import the website has too. Every value is marked as text: a
 * spreadsheet would read somebody saved as "March 3" as a date, and "=1+1" as a sum.
 */
export function toSheet(people: Pick<Person, "name" | "phone" | "email">[]): string {
  const cell = (v: string | null) => {
    if (!v) return "";
    const text = `="${v.replace(/"/g, '""')}"`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = people.map((p) => [p.name, p.phone, p.email].map(cell).join(","));
  // The mark at the start says it's UTF-8, for names in any script.
  return `\uFEFF${["Name,Phone,Email", ...rows].join("\n")}\n`;
}

/** "🇮🇳" for "IN". */
export const flagOf = (iso: string) =>
  String.fromCodePoint(...[...iso.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));

/** "India" for "IN", where the phone can say it. */
export function countryName(iso: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: "region" }).of(iso) ?? iso;
  } catch {
    return iso;
  }
}
