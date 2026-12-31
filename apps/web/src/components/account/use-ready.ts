import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * False until the page's code has loaded. Until then the browser itself would send a form (its fields in
 * the web address, a password too), so its button waits: a disabled button also stops the Enter key.
 */
export const useReady = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
