import { requireOptionalNativeModule } from "expo";
import { redrawAt, type WaitingProps } from "./waiting";

/** Gives the home screen widget what it shows. Expo Go has no widgets, so there it does nothing. */

const has = () => !!requireOptionalNativeModule("ExpoWidgets");
const widget = async () => (await import("../widgets/waiting")).default;

export async function showInWidget(props: WaitingProps): Promise<void> {
  if (!has()) return;
  (await widget()).updateTimeline(redrawAt(Date.now()).map((t) => ({ date: new Date(t), props })));
}

export async function inWidget(): Promise<WaitingProps | null> {
  if (!has()) return null;
  return (await (await widget()).getTimeline()).at(-1)?.props ?? null;
}
