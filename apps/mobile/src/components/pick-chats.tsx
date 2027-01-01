import type { ConversationRow } from "@relay/core/inbox-types";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { Check } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, View } from "react-native";
import { errorText } from "@/lib/api";
import { MOST_CHATS, takesMessages } from "@/lib/forward";
import { useChats } from "@/lib/inbox";
import { useBranch } from "@/lib/me";
import { useColors } from "@/lib/theme";
import { useSettled } from "@/lib/use-settled";
import { Avatar } from "./avatar";
import { Button } from "./button";
import { ModalScreen } from "./modal-screen";
import { SearchBox } from "./search-box";
import { Text } from "./text";

/** Sends one thing to up to five chats: pick them, and see for each that it went. */
export function PickChats({
  title,
  without,
  preview,
  ready,
  send,
  onDone,
}: {
  title: string;
  /** A chat that isn't offered. */
  without?: string;
  /** What is sent, over the button. */
  preview: ReactNode;
  ready: boolean;
  /** To one of them. */
  send: (chat: ConversationRow) => Promise<unknown>;
  /** It went to all of them. */
  onDone: () => void;
}) {
  const colors = useColors();
  const { branch } = useBranch();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const chats = useChats({ branch: branch?.id ?? "", view: "all", q });
  const [picked, setPicked] = useState<ConversationRow[]>([]);
  /** What became of each: on its way, there, or why not. */
  const [state, setState] = useState<Record<string, "sending" | "sent" | { error: string }>>({});
  const busy = Object.values(state).includes("sending");

  const found = (chats.data?.pages ?? []).flatMap((p) => p.conversations).filter((c) => c.id !== without);
  // The picked ones stay in sight while looking for the next.
  const rows = [
    ...(q ? picked.filter((p) => !found.some((f) => f.id === p.id)) : []),
    ...found.filter((c, i) => found.findIndex((x) => x.id === c.id) === i),
  ];

  function toggle(c: ConversationRow) {
    if (busy || state[c.id] === "sent") return;
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    setState(({ [c.id]: _, ...rest }) => rest);
    setPicked((all) =>
      all.some((p) => p.id === c.id)
        ? all.filter((p) => p.id !== c.id)
        : all.length < MOST_CHATS
          ? [...all, c]
          : all,
    );
  }

  async function go() {
    const todo = picked.filter((c) => state[c.id] !== "sent");
    let failed = false;
    // One after another, in the order they were picked.
    for (const c of todo) {
      setState((s) => ({ ...s, [c.id]: "sending" }));
      try {
        await send(c);
        setState((s) => ({ ...s, [c.id]: "sent" }));
      } catch (err) {
        failed = true;
        setState((s) => ({ ...s, [c.id]: { error: errorText(err) } }));
      }
    }
    if (failed) return;
    if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const only = picked.length === 1 ? picked[0] : undefined;
    setTimeout(() => {
      onDone();
      if (only) router.push({ pathname: "/chat/[id]", params: { id: only.id } });
    }, 500);
  }

  const left = picked.filter((c) => state[c.id] !== "sent").length;
  return (
    <ModalScreen
      title={title}
      detail={picked.length ? `${picked.length} of ${MOST_CHATS} picked` : `Up to ${MOST_CHATS} chats`}
      footer={
        <View style={{ gap: 12 }}>
          {preview}
          <Button
            label={left === 1 ? "Send" : left ? `Send to ${left} chats` : "Send"}
            disabled={!left || !ready}
            loading={busy}
            onPress={() => void go()}
          />
        </View>
      }
    >
      <View style={{ paddingHorizontal: 18, paddingBottom: 6 }}>
        <SearchBox placeholder="Name, number or group" value={typed} onChangeText={setTyped} />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(c) => c.id}
        extraData={[picked, state]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingVertical: 6 }}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (chats.hasNextPage && !chats.isFetchingNextPage) void chats.fetchNextPage();
        }}
        renderItem={({ item: c }) => (
          <Target
            chat={c}
            picked={picked.some((p) => p.id === c.id)}
            full={picked.length >= MOST_CHATS}
            state={state[c.id]}
            onPress={() => toggle(c)}
          />
        )}
        ListEmptyComponent={
          chats.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 30 }} />
          ) : (
            <Text align="center" color="mutedForeground" style={{ padding: 30 }}>
              {chats.error
                ? errorText(chats.error)
                : q
                  ? `Nothing found for “${q}”.`
                  : "There are no other chats in this branch."}
            </Text>
          )
        }
      />
    </ModalScreen>
  );
}

function Target({
  chat: c,
  picked,
  full,
  state,
  onPress,
}: {
  chat: ConversationRow;
  picked: boolean;
  full: boolean;
  state: "sending" | "sent" | { error: string } | undefined;
  onPress: () => void;
}) {
  const colors = useColors();
  const open = takesMessages(c);
  const off = !open || (full && !picked);
  const error = typeof state === "object" ? state.error : null;
  const about = open
    ? (c.phone ?? c.channelName)
    : c.kind === "group"
      ? "Messages can't be sent to this group now"
      : "24 hours are over. Only a template can be sent";
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={`${c.title}. ${error ? `Not sent. ${error}` : state === "sent" ? "Sent" : about}`}
      accessibilityState={{ checked: picked, disabled: off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 20,
        paddingVertical: 9,
        opacity: off ? 0.45 : 1,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      <Avatar name={c.title} group={c.kind === "group"} channel={c.channelType} size={44} />
      <View style={{ flex: 1 }}>
        <Text weight="medium" numberOfLines={1}>
          {c.title}
        </Text>
        <Text size="small" color={error ? "destructive" : "mutedForeground"} numberOfLines={2}>
          {error ? `Not sent. ${error}` : state === "sent" ? "Sent" : about}
        </Text>
      </View>
      {state === "sending" ? (
        <ActivityIndicator size="small" color={colors.primary} />
      ) : (
        <View
          style={{
            width: 26,
            height: 26,
            borderRadius: 13,
            borderWidth: picked ? 0 : 2,
            borderColor: colors.input,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: state === "sent" ? colors.good : picked ? colors.primary : "transparent",
          }}
        >
          {picked ? <Check size={16} color={colors.primaryForeground} strokeWidth={3} /> : null}
        </View>
      )}
    </Pressable>
  );
}
