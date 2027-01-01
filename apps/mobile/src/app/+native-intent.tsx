/** An iPhone opens Relay with this address after something was shared to it: that has its own screen. */
export const redirectSystemPath = ({ path }: { path: string }) =>
  /^(?:relay:\/\/)?\/?expo-sharing/.test(path) ? "/share" : path;
