import { Stack } from "expo-router";
import { PushPresses } from "@/components/push-presses";
import { LiveUpdates } from "@/lib/live";
import { BranchProvider } from "@/lib/me";
import { useColors } from "@/lib/theme";

/** Behind a chat opened from a notification or a link there is always the list to go back to. */
export const unstable_settings = { initialRouteName: "(tabs)" };

/** Everything behind sign-in: the tabs, and a chat on top of them. */
export default function AppLayout() {
  const colors = useColors();
  return (
    <BranchProvider>
      <LiveUpdates>
        <PushPresses />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />
      </LiveUpdates>
    </BranchProvider>
  );
}
