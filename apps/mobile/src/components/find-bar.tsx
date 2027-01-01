import type { Message } from "@relay/core/inbox-types";
import { ChevronDown, ChevronUp, type LucideIcon, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type Match, useFind } from "@/lib/inbox";
import { whenLabel } from "@/lib/snooze";
import { fonts, radius, useColors } from "@/lib/theme";
import { useSettled } from "@/lib/use-settled";
import { Glass } from "./glass";
import { Text } from "./text";

/** How many pages back a match is fetched from before its words are shown here instead. */
const MAX_PAGES = 20;

/** Looks for words in the whole chat, in place of its header. Up goes to older ones, down to newer. */
export function FindBar({
  chatId,
  messages,
  loadOlder,
  onFound,
  onClose,
}: {
  chatId: string;
  messages: Message[];
  /** Loads a page further back; false when there is none. */
  loadOlder: () => Promise<boolean>;
  /** The message to show, or null. */
  onFound: (id: string | null) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const find = useFind(chatId, q);
  const matches = find.data ?? [];
  const [index, setIndex] = useState(0);
  const [far, setFar] = useState<Match | null>(null);
  const [looking, setLooking] = useState(false);
  const current = matches[Math.min(index, matches.length - 1)];
  const now = useRef({ messages, loadOlder, onFound });
  now.current = { messages, loadOlder, onFound };

  // biome-ignore lint/correctness/useExhaustiveDependencies: other words start at the newest match
  useEffect(() => setIndex(0), [q]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: goes there when another match is chosen
  useEffect(() => {
    setFar(null);
    if (!current) {
      now.current.onFound(null);
      return;
    }
    let here = true;
    const shown = () => now.current.messages.some((m) => m.id === current.id);
    const go = async () => {
      setLooking(true);
      for (let page = 0; here && !shown() && page < MAX_PAGES; page++) {
        if (!(await now.current.loadOlder())) break;
        // The page has to be on screen before looking again.
        await new Promise((r) => setTimeout(r, 30));
      }
      if (!here) return;
      setLooking(false);
      now.current.onFound(shown() ? current.id : null);
      if (!shown()) setFar(current);
    };
    void go().catch(() => here && setLooking(false));
    return () => {
      here = false;
    };
  }, [current?.id]);

  const step = (by: 1 | -1) => matches.length && setIndex((i) => (i + by + matches.length) % matches.length);
  const status =
    q.length < 2
      ? ""
      : find.isPending || looking
        ? "…"
        : find.isError
          ? "Can't search now"
          : matches.length
            ? `${Math.min(index, matches.length - 1) + 1} of ${matches.length}${matches.length === 50 ? "+" : ""}`
            : "Nothing";

  return (
    <View style={{ gap: 8, paddingTop: Math.max(insets.top, 12) + 2, paddingHorizontal: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Glass
            radius={23}
            style={{
              flexDirection: "row",
              alignItems: "center",
              height: 46,
              paddingLeft: 18,
              paddingRight: 4,
            }}
          >
            <TextInput
              autoFocus
              accessibilityLabel="Search this chat"
              placeholder="Search this chat"
              placeholderTextColor={colors.mutedForeground}
              selectionColor={colors.primary}
              autoCorrect={false}
              returnKeyType="search"
              submitBehavior="submit"
              onSubmitEditing={() => step(1)}
              value={typed}
              onChangeText={setTyped}
              style={{
                flex: 1,
                minWidth: 0,
                height: 46,
                outlineWidth: 0,
                fontFamily: fonts.regular,
                fontSize: 16,
                color: colors.foreground,
              }}
            />
            <Text
              size="caption"
              color="mutedForeground"
              accessibilityLiveRegion="polite"
              style={{ paddingHorizontal: 6, fontVariant: ["tabular-nums"] }}
            >
              {status}
            </Text>
            <Step label="Older" icon={ChevronUp} disabled={matches.length < 2} onPress={() => step(1)} />
            <Step label="Newer" icon={ChevronDown} disabled={matches.length < 2} onPress={() => step(-1)} />
          </Glass>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close the search"
          hitSlop={8}
          onPress={onClose}
        >
          <Glass
            radius={23}
            interactive
            style={{ width: 46, height: 46, alignItems: "center", justifyContent: "center" }}
          >
            <X size={22} color={colors.foreground} />
          </Glass>
        </Pressable>
      </View>
      {far ? (
        <Glass radius={radius.lg} style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
          <Text size="caption" color="mutedForeground">
            Too far back to show · {whenLabel(far.sentAt)}
          </Text>
          <Text size="small" numberOfLines={2}>
            {far.snippet}
          </Text>
        </Glass>
      ) : null}
    </View>
  );
}

function Step({
  label,
  icon: Icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={onPress}
      style={{ width: 34, height: 40, alignItems: "center", justifyContent: "center" }}
    >
      <Icon size={20} color={disabled ? colors.input : colors.foreground} />
    </Pressable>
  );
}
