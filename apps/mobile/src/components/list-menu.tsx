import { Stack } from "expo-router";
import type { SFSymbol } from "expo-symbols";
import { Check, ChevronDown, type LucideIcon, Plus, SquarePen } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";
import { Choice } from "./choice";
import { RoundButton } from "./page";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** Something to add from over a list. */
export type AddChoice = {
  title: string;
  detail?: string;
  icon: LucideIcon;
  sf: SFSymbol;
  onPress: () => void;
};

/** Over a list: adding something, and which branch is on screen, with a sheet to choose another. */
export function ListMenu({
  label,
  icon,
  choices,
  more,
}: {
  /** What the button does, for who can't see it. */
  label: string;
  icon: "write" | "add";
  /** One is done at once; more are shown first. None: no button. */
  choices: AddChoice[];
  /** Another button before it. */
  more?: AddChoice;
}) {
  const colors = useColors();
  const { branch, branches, choose } = useBranch();
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!branch) return null;
  const Icon = icon === "write" ? SquarePen : Plus;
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
              {more ? <RoundButton icon={more.icon} label={more.title} onPress={more.onPress} /> : null}
              {choices.length ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  hitSlop={8}
                  onPress={() => (choices.length > 1 ? setAdding(true) : choices[0]?.onPress())}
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
                  <Icon size={icon === "write" ? 18 : 21} color={colors.primaryForeground} />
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
      <Sheet title={label} open={adding} onClose={() => setAdding(false)}>
        {choices.map((c) => (
          <Choice
            key={c.title}
            icon={c.icon}
            title={c.title}
            detail={c.detail}
            onPress={() => {
              setAdding(false);
              c.onPress();
            }}
          />
        ))}
      </Sheet>
    </>
  );
}
