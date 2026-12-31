import { dayLabel, members } from "@relay/core/inbox-format";
import type { ConversationDetail, Message as Msg } from "@relay/core/inbox-types";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ChevronLeft, Sparkles, Workflow, X } from "lucide-react-native";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { Composer } from "@/components/composer";
import { Message } from "@/components/message";
import { OfflineBar } from "@/components/offline-bar";
import { PrivateImage } from "@/components/private-image";
import { Text } from "@/components/text";
import { ApiError, errorText } from "@/lib/api";
import { useChat, useHandler, useMarkRead, useMessages, useRetry, useTakeOver } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { replyLock } from "@/lib/message-words";
import { radius, useColors } from "@/lib/theme";
import { type TimelineItem, timeline, type Visit } from "@/lib/timeline";

const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // Another chat is another screen: nothing of the one before stays.
  return <Chat key={id} id={id} />;
}

function Chat({ id }: { id: string }) {
  const colors = useColors();
  const me = useMe().data?.user;
  const chat = useChat(id);
  const messages = useMessages(id);
  const d = chat.data;
  const [photo, setPhoto] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const list = useRef<FlatList<TimelineItem>>(null);

  const all = useMemo(
    () => [...(messages.data?.pages ?? [])].reverse().flatMap((p) => p.messages),
    [messages.data],
  );
  const visit = useReading(id, all.findLast((m) => m.direction === "inbound")?.id);
  const items = useMemo(() => timeline(all, visit), [all, visit]);

  const retry = useRetry(id);
  const canRetry = !!d && !replyLock(d);
  const sendAgain = useCallback(
    (m: Msg, confirm = false) =>
      retry.mutate(
        { messageId: m.id, confirm },
        {
          onError: (err) => {
            if (err instanceof ApiError && err.code === "may_be_sent")
              Alert.alert(
                "Send it again?",
                "This message may already have reached the customer. Sending again could duplicate it.",
                [
                  { text: "Cancel", style: "cancel" },
                  { text: "Send again", onPress: () => sendAgain(m, true) },
                ],
              );
            else Alert.alert("Couldn't send it again", errorText(err));
          },
        },
      ),
    [retry.mutate],
  );

  const failed = chat.error ?? messages.error;
  if (failed && !(d && messages.data)) {
    const gone = failed instanceof ApiError && failed.status === 404;
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <Header detail={d} />
        <View style={{ flex: 1, justifyContent: "center", gap: 14, padding: 36 }}>
          <Text align="center" color="mutedForeground">
            {gone ? "This chat isn't here any more, or it's in a branch you can't reach." : errorText(failed)}
          </Text>
          <Button
            label={gone ? "Back to chats" : "Try again"}
            kind="outline"
            onPress={() => (gone ? back() : void Promise.all([chat.refetch(), messages.refetch()]))}
          />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: colors.background }}>
      {/* "padding" on both: it only fills what the keyboard still covers. */}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <Header detail={d} />
        <OfflineBar />
        {d?.conversation.kind === "direct" ? <HandlerBar id={id} branch={d.branch?.id ?? ""} /> : null}
        <View style={{ flex: 1 }}>
          {messages.isPending || !d ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ flex: 1 }} />
          ) : (
            <FlatList
              ref={list}
              inverted
              data={items}
              keyExtractor={(item) => item.key}
              renderItem={({ item }) =>
                item.kind === "message" ? (
                  <Message
                    message={item.message}
                    first={item.first}
                    last={item.last}
                    isGroup={d.conversation.kind === "group"}
                    onOpenPhoto={setPhoto}
                    onRetry={canRetry ? sendAgain : undefined}
                  />
                ) : (
                  <Divider
                    label={
                      item.kind === "day"
                        ? item.label
                        : `${item.count} unread ${item.count === 1 ? "message" : "messages"}`
                    }
                    strong={item.kind === "unread"}
                  />
                )
              }
              contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 12 }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              // Reading further back: a new message doesn't move what's on screen.
              maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
              scrollEventThrottle={64}
              onScroll={(e) => setAway(e.nativeEvent.contentOffset.y > 400)}
              onEndReachedThreshold={0.8}
              onEndReached={() => {
                if (messages.hasNextPage && !messages.isFetchingNextPage) void messages.fetchNextPage();
              }}
              ListFooterComponent={
                messages.isFetchingNextPage ? (
                  <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
                ) : messages.hasNextPage ? undefined : (
                  <Divider label={`Chat started ${dayLabel(d.conversation.createdAt).toLowerCase()}`} />
                )
              }
            />
          )}
          {away ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go to the newest message"
              onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
              style={{
                position: "absolute",
                right: 14,
                bottom: 14,
                width: 42,
                height: 42,
                borderRadius: 21,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.card,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <ArrowDown size={20} color={colors.foreground} />
            </Pressable>
          ) : null}
        </View>
        {d ? (
          <Composer
            detail={d}
            myName={me?.name ?? ""}
            onSent={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
          />
        ) : null}
      </KeyboardAvoidingView>
      <PhotoViewer path={photo} onClose={() => setPhoto(null)} />
    </SafeAreaView>
  );
}

/**
 * Marks the chat read when it's opened, and again for every customer message that comes in while it's on
 * screen. Answers when it was looked at before this visit, for the "3 unread messages" line.
 */
function useReading(id: string, newestInbound: string | undefined): Visit | null {
  const [visit, setVisit] = useState<Visit | null>(null);
  const { mutateAsync } = useMarkRead();
  const [active, setActive] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => sub.remove();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new customer message is why it runs again
  useEffect(() => {
    if (!active) return;
    // Only the first answer of a visit knows when they last looked.
    mutateAsync(id).then(
      (r) => setVisit((v) => v ?? { lastReadAt: r?.previousReadAt ?? null, openedAt: Date.now() }),
      () => undefined,
    );
  }, [id, newestInbound, active, mutateAsync]);
  return visit;
}

function Header({ detail: d }: { detail: ConversationDetail | undefined }) {
  const colors = useColors();
  const about = d
    ? [
        d.visitor?.online ? "On your website now" : d.visitor?.online === false ? "Left your website" : null,
        d.channel.name,
        d.group ? members(d.group.participantCount) : null,
        d.conversation.status === "closed" ? "Closed" : null,
        d.assignee?.name,
      ].filter(Boolean)
    : [];
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 56,
        paddingRight: 16,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to chats"
        onPress={back}
        style={{ width: 44, height: 48, alignItems: "center", justifyContent: "center", marginRight: -8 }}
      >
        <ChevronLeft size={27} color={colors.primary} />
      </Pressable>
      {d ? (
        <>
          <Avatar name={d.conversation.title} group={d.conversation.kind === "group"} size={38} />
          <View style={{ flex: 1 }}>
            <Text weight="semibold" numberOfLines={1} accessibilityRole="header">
              {d.conversation.title}
            </Text>
            <Text size="tiny" color="mutedForeground" numberOfLines={1}>
              {about.join(" · ")}
            </Text>
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Says when the AI agent or an automation has the chat, and lets a person take it. */
function HandlerBar({ id, branch }: { id: string; branch: string }) {
  const colors = useColors();
  const handler = useHandler(id, branch, true);
  const takeOver = useTakeOver(id, branch);
  const now = handler.data?.current;
  if (!now) return null;
  const ai = now.kind === "ai";
  const color = ai ? "aiForeground" : "accentForeground";
  const Icon = ai ? Sparkles : Workflow;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        paddingHorizontal: 14,
        paddingVertical: 8,
        backgroundColor: ai ? colors.ai : colors.accent,
      }}
    >
      <Icon size={16} color={colors[color]} />
      <Text size="small" color={color} style={{ flex: 1 }}>
        <Text size="small" weight="semibold" color={color}>
          {now.name}
        </Text>
        {ai ? " (AI agent) is handling this chat. Replying takes it over." : " is running in this chat."}
      </Text>
      {handler.data?.canRun ? (
        <Pressable
          accessibilityRole="button"
          disabled={takeOver.isPending}
          hitSlop={10}
          onPress={() =>
            takeOver.mutate(undefined, {
              onError: (err) => Alert.alert(ai ? "Not taken over" : "Not stopped", errorText(err)),
            })
          }
          style={{
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: colors[color],
            opacity: takeOver.isPending ? 0.5 : 1,
          }}
        >
          <Text size="small" weight="medium" color={color}>
            {ai ? "Take over" : "Stop"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A day, or where the unread messages start. */
function Divider({ label, strong = false }: { label: string; strong?: boolean }): ReactNode {
  const colors = useColors();
  return (
    <View
      style={{
        alignSelf: "center",
        marginTop: 12,
        marginBottom: 6,
        paddingHorizontal: 11,
        paddingVertical: 3,
        borderRadius: radius.full,
        backgroundColor: strong ? colors.accent : colors.muted,
      }}
    >
      <Text size="tiny" weight="medium" color={strong ? "accentForeground" : "mutedForeground"}>
        {label}
      </Text>
    </View>
  );
}

function PhotoViewer({ path, onClose }: { path: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!path} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <SafeAreaView style={{ flex: 1, backgroundColor: "#000000" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close the photo"
          onPress={onClose}
          style={{ width: 52, height: 52, alignItems: "center", justifyContent: "center" }}
        >
          <X size={26} color="#ffffff" />
        </Pressable>
        {path ? (
          <PrivateImage path={path} contentFit="contain" accessibilityLabel="Photo" style={{ flex: 1 }} />
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}
