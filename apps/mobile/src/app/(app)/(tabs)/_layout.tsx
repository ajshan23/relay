import { Tabs } from "expo-router/js-tabs";
import { CircleUser, MessageCircle } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCounts } from "@/lib/inbox";
import { useBranch } from "@/lib/me";
import { fonts, useColors } from "@/lib/theme";

export default function TabsLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { branch } = useBranch();
  const unread = useCounts(branch?.id ?? "").data?.unread ?? 0;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.mutedForeground,
        tabBarStyle: {
          height: 56 + insets.bottom,
          backgroundColor: colors.background,
          borderTopColor: colors.border,
        },
        tabBarLabelStyle: { fontFamily: fonts.medium, fontSize: 11 },
        tabBarBadgeStyle: {
          backgroundColor: colors.primary,
          color: colors.primaryForeground,
          fontFamily: fonts.semibold,
          fontSize: 11,
        },
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Chats",
          tabBarIcon: ({ color }) => <MessageCircle size={23} color={color} />,
          tabBarBadge: unread ? (unread > 99 ? "99+" : unread) : undefined,
          tabBarAccessibilityLabel: unread ? `Chats, ${unread} unread` : "Chats",
        }}
      />
      <Tabs.Screen
        name="you"
        options={{ title: "You", tabBarIcon: ({ color }) => <CircleUser size={23} color={color} /> }}
      />
    </Tabs>
  );
}
