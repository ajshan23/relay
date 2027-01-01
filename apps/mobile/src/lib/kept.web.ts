/** `pnpm preview` only: in the browser's own storage, readable, as everything there is made up. */
const KEY = "relay.preview.kept";
export const readKept = async (): Promise<unknown> => {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
export const writeKept = async (data: unknown, still: () => boolean) => {
  if (still()) window.localStorage.setItem(KEY, JSON.stringify(data));
};
export const forgetKept = async () => window.localStorage.removeItem(KEY);
