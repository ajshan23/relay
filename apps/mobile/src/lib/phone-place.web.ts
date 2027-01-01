import type { Found } from "./phone-place";

/** `pnpm preview` only: a browser knows where it is, but no addresses. */
export class NoLocation extends Error {}
export const whereAmI = () =>
  new Promise<Found>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords: c }) =>
        resolve({ latitude: c.latitude, longitude: c.longitude, address: null, within: c.accuracy }),
      () => reject(new NoLocation()),
    ),
  );
export const findAddress = async (address: string): Promise<Found | null> =>
  address.includes("MG Road") ? { latitude: 9.9716, longitude: 76.2846, address: null, within: null } : null;
