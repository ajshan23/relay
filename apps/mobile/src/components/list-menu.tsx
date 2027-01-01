import { router, Stack } from "expo-router";
import { Check, ChevronDown, SquarePen } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** Over the chats: a new chat, and which branch is on screen, with a sheet to choose another. */
export function ListMenu() {
  const colors = useColors();
  const { branch, branches, choose } = useBranch();
  const [picking, setPicking] = useState(false);
  if (!branch) return null;
  const starts = branch.permissions.includes("chats.start");
  return (
    <>
      <Stack.Screen
        options={{
          headerRight: () => (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {branches.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Branch: ${branch.name}. Change`}
                  hitSlop={8}
                  onPress={() => setPicking(true)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    maxWidth: 180,
                    height: 38,
                    paddingLeft: 14,
                    paddingRight: 10,
                    borderRadius: radius.full,
                    backgroundColor: colors.muted,
                  }}
                >
                  <Text size="small" weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {branch.name}
                  </Text>
                  <ChevronDown size={16} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
              {starts ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="New chat"
                  hitSlop={8}
                  onPress={() => router.push("/new-chat")}
                  style={({ pressed }) => ({
                    width: 38,
                    height: 38,
                    borderRadius: 19,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.primary,
                    transform: [{ scale: pressed ? 0.94 : 1 }],
                  })}
                >
                  <SquarePen size={18} color={colors.primaryForeground} />
                </Pressable>
              ) : null}
            </View>
          ),
        }}
      />
      <Sheet title="Branch" open={picking} onClose={() => setPicking(false)}>
        {branches.map((b) => (
          <Row
            key={b.id}
            title={b.name}
            detail={b.role}
            selected={b.id === branch.id}
            onPress={() => {
              choose(b.id);
              setPicking(false);
            }}
            end={b.id === branch.id ? <Check size={20} color={colors.primary} /> : null}
          />
        ))}
      </Sheet>
    </>
  );
}
