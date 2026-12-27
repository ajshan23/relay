import {
  type CountryCode,
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from "libphonenumber-js/min";

/*
 * Phone numbers as other systems write them ("050 123 4567", "00971…", "+971 50-123-4567"), as the
 * digits WhatsApp uses. Kept out of the package's main entry: the numbering plans are only loaded
 * where they're needed.
 */

/** Digits with country code, or null. `country` ("AE") is for numbers written without one. */
export function readPhone(value: unknown, country?: string | null): string | null {
  // "a, b": the first number of a list.
  const first = String(value ?? "")
    .split(/[,;/]/)
    .map((s) => s.trim())
    .find(Boolean);
  const text = (first ?? "").replace(/^(tel|whatsapp):/i, "").trim();
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 17 || /[a-z]{3}/i.test(text)) return null;
  const take = (t: string, c?: CountryCode, sure = true) => {
    const p = parsePhoneNumberFromString(t, c);
    return p && (sure ? p.isValid() : p.isPossible()) ? p.number.slice(1) : null;
  };
  // Written with its country code: taken as it is.
  if (/^[(\s]*\+/.test(text)) return take(`+${digits}`, undefined, false);
  if (digits.startsWith("00")) return take(`+${digits.slice(2)}`, undefined, false);
  const home = country && isSupportedCountry(country) ? country : undefined;
  return (
    (home ? take(digits, home) : null) ?? take(`+${digits}`) ?? (home ? take(digits, home, false) : null)
  );
}

/** "+971 50 123 4567" for the digits of a number. */
export const showPhone = (digits: string): string =>
  parsePhoneNumberFromString(`+${digits}`)?.formatInternational() ?? `+${digits}`;

/** The country a number belongs to ("AE"), or null. */
export const countryOfPhone = (phone: string | null | undefined): string | null =>
  parsePhoneNumberFromString(`+${(phone ?? "").replace(/\D/g, "")}`)?.country ?? null;

export const phoneCountries = (): { iso: string; code: string }[] =>
  getCountries().map((iso) => ({ iso, code: getCountryCallingCode(iso) }));
