import * as Location from "expo-location";

/** Where this phone is, and finding an address on the phone's own map. (phone-place.web.ts is for `pnpm preview`.) */

export type Found = {
  latitude: number;
  longitude: number;
  address: string | null;
  /** How far off it may be, in metres; null when unknown. */
  within: number | null;
};
/** The person didn't allow it. */
export class NoLocation extends Error {}

const words = (a: Location.LocationGeocodedAddress | undefined) =>
  a?.formattedAddress ||
  [a?.name, a?.street === a?.name ? null : a?.street, a?.district, a?.city, a?.postalCode]
    .filter(Boolean)
    .join(", ") ||
  null;

export async function whereAmI(): Promise<Found> {
  const allowed = await Location.requestForegroundPermissionsAsync();
  if (!allowed.granted) throw new NoLocation();
  const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  const place = { latitude: coords.latitude, longitude: coords.longitude };
  // The point is what counts; its address is a help that may fail.
  const [near] = await Location.reverseGeocodeAsync(place).catch(() => []);
  return { ...place, address: words(near), within: coords.accuracy };
}

/** The point of an address in words; null when the phone doesn't know it. */
export async function findAddress(address: string): Promise<Found | null> {
  const [hit] = await Location.geocodeAsync(address);
  return hit ? { latitude: hit.latitude, longitude: hit.longitude, address: null, within: null } : null;
}
