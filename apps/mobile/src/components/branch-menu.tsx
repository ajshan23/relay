import { Stack } from "expo-router";
import { Check, ChevronDown } from "lucide-react-native";
import { useState } from "react";
import { Pressable } from "react-native";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** Which branch is on screen: a button in the header and a sheet to choose from. Nothing with one branch. */
export function BranchMenu() {
  const colors = useColors();
  const { branch, branches, choose } = useBranch();
  const [picking, setPicking] = useState(false);
  if (branches.length < 2 || !branch) return null;
  return (
    <>
      <Stack.Screen
        options={{
          headerRight: () => (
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
