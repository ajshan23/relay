import { router } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { CircleUser, Contact, type LucideIcon, MessagesSquare, Search, Sun } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { Glass } from "@/components/glass";
import { Text } from "@/components/text";
import { useCounts } from "@/lib/inbox";
import { useBranch } from "@/lib/me";
import { fade, radius, useColors } from "@/lib/theme";

const icons: Record<string, LucideIcon> = {
  "(today)": Sun,
  chats: MessagesSquare,
  contacts: Contact,
  you: CircleUser,
  search: Search,
};

/** `pnpm preview` only: draws a bar like iOS 26's. The phone uses its own (_layout.tsx). */
export default function PreviewTabs() {
  const colors = useColors();
  const { branch } = useBranch();
  const unread = useCounts(branch?.id ?? "").data?.unread ?? 0;
  return (
    <Tabs
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.background } }}
      tabBar={({ state }) => {
        const button = (name: string, label: string) => {
          const index = state.routes.findIndex((r) => r.name === name);
          const on = state.index === index;
          const Icon = icons[name] ?? Search;
          return (
            <Pressable
              key={name}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: on }}
              onPress={() => router.navigate(name === "(today)" ? "/" : (`/${name}` as "/you"))}
              style={{
                alignItems: "center",
                justifyContent: "center",
                gap: 2,
                width: name === "search" ? 60 : 68,
                height: name === "search" ? 60 : 52,
                borderRadius: radius.full,
                backgroundColor: on && name !== "search" ? fade(colors.foreground, 0.07) : "transparent",
              }}
            >
              <Icon size={23} color={on ? colors.primary : colors.foreground} />
              {name === "search" ? null : (
                <Text size="tiny" weight="medium" color={on ? "primary" : "foreground"}>
                  {label}
                </Text>
              )}
              {name === "chats" && unread ? (
                <View
                  style={{
                    position: "absolute",
                    top: 1,
                    right: 12,
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 5,
                    borderRadius: 9,
                    backgroundColor: colors.primary,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text size="tiny" weight="semibold" color="primaryForeground">
                    {unread}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        };
        return (
          <View
            style={{
              position: "absolute",
              left: 22,
              right: 22,
              bottom: 22,
              flexDirection: "row",
              justifyContent: "space-between",
            }}
          >
            <Glass radius={radius.full} style={{ flexDirection: "row", padding: 4 }}>
              {[
                button("(today)", "Today"),
                button("chats", "Chats"),
                button("contacts", "Contacts"),
                button("you", "You"),
              ]}
            </Glass>
            <Glass radius={radius.full}>{button("search", "Search")}</Glass>
          </View>
        );
      }}
    >
      <Tabs.Screen name="(today)" />
      <Tabs.Screen name="chats" />
      <Tabs.Screen name="contacts" />
      <Tabs.Screen name="you" />
      <Tabs.Screen name="search" />
    </Tabs>
  );
}
