import type { WaitingProps } from "./waiting";

/** The home screen widget is on iPhones (widget.ios.ts). Nothing to do anywhere else. */
export const showInWidget = async (_props: WaitingProps): Promise<void> => undefined;
export const inWidget = async (): Promise<WaitingProps | null> => null;
