/** `pnpm preview` only: a browser has no face to look at, so it asks yes or no. */
export const unlockName = async (): Promise<string | null> =>
  window.localStorage.getItem("relay.preview.nolock") ? null : "Face ID";
export const askOwner = async (why: string) => window.confirm(`Face ID: ${why}`);
