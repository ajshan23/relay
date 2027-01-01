import { Stack } from "expo-router";
import { CallsLayer } from "@/components/calls-layer";
import { KeepLatest } from "@/components/keep-latest";
import { PushPresses } from "@/components/push-presses";
import { SharedToRelay } from "@/components/shared-to-relay";
import { WidgetFeed } from "@/components/widget-feed";
import { LiveUpdates } from "@/lib/live";
import { LockProvider } from "@/lib/lock";
import { BranchProvider } from "@/lib/me";
import { useColors } from "@/lib/theme";

/** Behind a chat opened from a notification or a link there is always the list to go back to. */
export const unstable_settings = { initialRouteName: "(tabs)" };

/** Everything behind sign-in: the tabs, a chat on top of them, and the screens that come up for one job. */
export default function AppLayout() {
  const colors = useColors();
  return (
    <LockProvider>
      <BranchProvider>
        <LiveUpdates>
          <PushPresses />
          <SharedToRelay />
          <WidgetFeed />
          <KeepLatest />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
            {/* Pulling a message to the right answers it, so going back starts at the edge of the screen. */}
            <Stack.Screen name="chat/[id]" options={{ fullScreenGestureEnabled: false }} />
            <Stack.Screen name="template/[id]" options={{ presentation: "modal" }} />
            <Stack.Screen name="new-chat" options={{ presentation: "modal" }} />
            <Stack.Screen name="send-items/[id]" options={{ presentation: "modal" }} />
            <Stack.Screen name="quick-reply" options={{ presentation: "modal" }} />
            <Stack.Screen name="send-location/[id]" options={{ presentation: "modal" }} />
            <Stack.Screen name="place" options={{ presentation: "modal" }} />
            <Stack.Screen name="teach" options={{ presentation: "modal" }} />
            <Stack.Screen name="edit-contact" options={{ presentation: "modal" }} />
            <Stack.Screen name="import-contacts" options={{ presentation: "modal" }} />
            <Stack.Screen name="share" options={{ presentation: "modal" }} />
            <Stack.Screen name="forward" options={{ presentation: "modal" }} />
            <Stack.Screen name="starred" options={{ presentation: "modal" }} />
          </Stack>
          <CallsLayer />
        </LiveUpdates>
      </BranchProvider>
    </LockProvider>
  );
}
