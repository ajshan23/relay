import { z } from "zod";

/*
 * A place on the map: where a branch is, and what a map link points at. Only the exact point counts. A link that
 * merely names a place has none: the page behind it shows the surroundings of whoever asks, so it's never read.
 */

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);

/** As WhatsApp shows a pin: the name over the address. */
export const placeSchema = z.object({
  name: z.string().trim().min(1, "Give it a name").max(100),
  address: z.string().trim().max(300).nullable(),
  latitude,
  longitude,
});
export type Place = z.infer<typeof placeSchema>;

/** A pin in a chat: where somebody is right now has no name. */
export const pinSchema = placeSchema.extend({ name: placeSchema.shape.name.nullable() });
export type Pin = z.infer<typeof pinSchema>;

export type MapLink = { point: { latitude: number; longitude: number } | null; name: string | null };

const NUMBER = "-?\\d{1,3}(?:\\.\\d+)?";
const PAIR = new RegExp(`^\\s*(${NUMBER})\\s*,\\s*\\+?\\s*(${NUMBER})\\s*$`);

function pair(text: string | null | undefined): MapLink["point"] {
  const m = text?.match(PAIR);
  if (!m) return null;
  const p = { latitude: Number(m[1]), longitude: Number(m[2]) };
  return latitude.safeParse(p.latitude).success && longitude.safeParse(p.longitude).success ? p : null;
}

const google = /^(?:www\.|maps\.)?google\.(?:com?\.)?[a-z]{2,3}$/;
/** Short links: what they mean is only known after following them. */
const short = new Set(["maps.app.goo.gl", "goo.gl", "g.co", "maps.apple"]);

/** Google's and Apple's own addresses, the only ones that are followed. */
export const isMapHost = (host: string) =>
  google.test(host) || short.has(host) || host === "maps.apple.com" || host === "consent.google.com";

const words = (s: string | null | undefined) => {
  const t = s?.replace(/\+/g, " ").trim();
  return t && !PAIR.test(t) && !/^[\d°'"′″.,\sNSEW-]+$/i.test(t) ? t.slice(0, 100) : null;
};
const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** What a pasted map link, or two numbers, point at. Null: it isn't one. */
export function readMapLink(raw: string): MapLink | null {
  const text = raw.trim();
  const plain = pair(text);
  if (plain) return { point: plain, name: null };
  // People paste the whole message a map app made, with the link somewhere in it.
  const found = text.match(/(?:https?:\/\/|geo:)\S+/i)?.[0];
  if (!found) return null;
  if (/^geo:/i.test(found)) return { point: pair(found.slice(4).split(/[?;]/)[0]), name: null };
  let url: URL;
  try {
    url = new URL(found);
  } catch {
    return null;
  }
  if (!isMapHost(url.hostname)) return null;
  // Google asks some visitors about cookies first; the link is inside.
  const inside = url.hostname === "consent.google.com" ? url.searchParams.get("continue") : null;
  if (inside) return readMapLink(inside);
  const q = url.searchParams;
  const path = decoded(url.pathname);
  const at = path.match(/\/(?:place|search|dir)\/([^/]+)/)?.[1] ?? null;
  // The pin itself (!3d!4d) comes first: what follows an @ is only the middle of the map.
  const pin = decoded(url.href).match(new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`));
  const asked = [
    q.get("q"),
    q.get("query"),
    q.get("coordinate"),
    q.get("ll"),
    q.get("destination"),
    q.get("daddr"),
  ];
  const point =
    (pin && pair(`${pin[1]},${pin[2]}`)) ??
    asked.map(pair).find((p) => p) ??
    pair(at?.replace(/\+/g, " ")) ??
    pair(path.match(new RegExp(`@(${NUMBER},${NUMBER})`))?.[1]) ??
    null;
  const name = words(q.get("name")) ?? words(at) ?? words(q.get("q")) ?? words(q.get("query"));
  return { point, name };
}

/** Opens a place in the phone's or browser's map. */
export const mapUrl = (p: { latitude: number; longitude: number }) =>
  `https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`;
