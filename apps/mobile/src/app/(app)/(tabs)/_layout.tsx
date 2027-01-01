import { NativeTabs } from "expo-router/native-tabs";
import { useCounts } from "@/lib/inbox";
import { useBranch } from "@/lib/me";
import { useColors } from "@/lib/theme";

/** The phone's own tab bar: Liquid Glass on iOS 26, with Search as its own button, and Material on Android. */
export default function TabsLayout() {
  const colors = useColors();
  const { branch } = useBranch();
  const unread = useCounts(branch?.id ?? "").data?.unread ?? 0;
  return (
    <NativeTabs
      tintColor={colors.primary}
      badgeBackgroundColor={colors.primary}
      badgeTextColor={colors.primaryForeground}
      // Android draws these; on iOS 26 the bar takes its look from what's behind it.
      backgroundColor={colors.background}
      indicatorColor={colors.accent}
      rippleColor={colors.accent}
      disableTransparentOnScrollEdge
    >
      <NativeTabs.Trigger name="(today)">
        <NativeTabs.Trigger.Label>Today</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: "sun.max", selected: "sun.max.fill" }} md="wb_sunny" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="chats">
        <NativeTabs.Trigger.Label>Chats</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: "bubble.left.and.bubble.right", selected: "bubble.left.and.bubble.right.fill" }}
          md="forum"
        />
        <NativeTabs.Trigger.Badge hidden={!unread}>
          {unread > 99 ? "99+" : String(unread)}
        </NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="contacts">
        <NativeTabs.Trigger.Label>Contacts</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: "person.2", selected: "person.2.fill" }} md="contacts" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="you">
        <NativeTabs.Trigger.Label>You</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: "person.crop.circle", selected: "person.crop.circle.fill" }}
          md="account_circle"
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="search" role="search">
        <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="magnifyingglass" md="search" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
