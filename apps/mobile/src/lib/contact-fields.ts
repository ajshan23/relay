import type { ContactFieldDef } from "@relay/core/contacts";

/** The business's own fields ("Date of birth", "Insurance"), written for a person and read back from one. */

const two = (n: number) => String(n).padStart(2, "0");

/** "14/03/1990" as it's kept, or null when that isn't a day. */
export function typedDate(text: string): string | null {
  const m = /^\s*(\d{1,2})\D+(\d{1,2})\D+(\d{4})\s*$/.exec(text);
  if (!m) return null;
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCDate() === day && d.getUTCMonth() === month - 1 ? `${m[3]}-${two(month)}-${two(day)}` : null;
}

/** The slashes come by themselves while the digits are typed. */
export function dateAsTyped(text: string, before = ""): string {
  const digits = text.replace(/\D/g, "").slice(0, 8);
  // Taking a slash away takes the digit before it too.
  const cut = before.startsWith(text) && before.endsWith("/") ? digits.slice(0, -1) : digits;
  const parts = [cut.slice(0, 2), cut.slice(2, 4), cut.slice(4)];
  return parts.map((p, i) => (i < 2 && p.length === 2 ? `${p}/` : p)).join("");
}

/** A kept day as somebody types it: "1990-03-14" is "14/03/1990". */
export const dateToType = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split("-").reverse().join("/") : "";

const choice = (field: ContactFieldDef, value: unknown) =>
  field.options.find((o) => o.value === value)?.label ?? String(value);

/** A field's value in words, or null when there's none. */
export function fieldWords(field: ContactFieldDef, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  switch (field.type) {
    case "boolean":
      return value ? "Yes" : "No";
    case "date": {
      const d = new Date(`${String(value)}T00:00:00Z`);
      return Number.isNaN(d.getTime())
        ? String(value)
        : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    }
    case "number":
      return typeof value === "number" ? value.toLocaleString() : String(value);
    case "select":
      return choice(field, value);
    case "multi_select":
      return Array.isArray(value) && value.length ? value.map((v) => choice(field, v)).join(", ") : null;
    default:
      return String(value);
  }
}
