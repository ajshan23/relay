import { members } from "@relay/core/inbox-format";
import type { ConversationDetail, Message as Msg } from "@relay/core/inbox-types";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ChevronLeft, Sparkles, Workflow, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { Composer } from "@/components/composer";
import { EdgeFade } from "@/components/fade";
import { Glass } from "@/components/glass";
import { Message } from "@/components/message";
import { OfflinePill } from "@/components/offline-pill";
import { PrivateImage } from "@/components/private-image";
import { Text } from "@/components/text";
import { ApiError, errorText } from "@/lib/api";
import { useChat, useHandler, useMarkRead, useMessages, useRetry, useTakeOver } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { replyLock } from "@/lib/message-words";
import { lookingAt } from "@/lib/phone-push";
import { radius, useCanvas, useColors } from "@/lib/theme";
import { type TimelineItem, timeline, type Visit } from "@/lib/timeline";

const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // Another chat is another screen: nothing of the one before stays.
  return <Chat key={id} id={id} />;
}

/** The chat fills the whole screen; everything else floats over it. */
function Chat({ id }: { id: string }) {
  const colors = useColors();
  const canvas = useCanvas();
  const me = useMe().data?.user;
  const chat = useChat(id);
  const messages = useMessages(id);
  const d = chat.data;
  const [photo, setPhoto] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  // How much the floating pieces cover, so the first and the last message come clear of them.
  const [top, setTop] = useState(112);
  const [bottom, setBottom] = useState(90);
  const list = useRef<FlatList<TimelineItem>>(null);
  useEffect(() => {
    lookingAt(id);
    return () => lookingAt(null);
  }, [id]);
  const toEnd = () => list.current?.scrollToOffset({ offset: 0, animated: true });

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
  const broken = failed && !(d && messages.data) ? failed : null;
  const gone = broken instanceof ApiError && broken.status === 404;

  return (
    // "padding" on both kinds of phone: it only fills what the keyboard still covers.
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: canvas[1] }}>
      <LinearGradient colors={canvas} style={{ position: "absolute", inset: 0 }} />
      <View style={{ flex: 1 }}>
        {broken ? (
          <View style={{ flex: 1, justifyContent: "center", gap: 18, padding: 36 }}>
            <Text align="center" color="mutedForeground">
              {gone
                ? "This chat isn't here any more, or it's in a branch you can't reach."
                : errorText(broken)}
            </Text>
            <Button
              label={gone ? "Back to chats" : "Try again"}
              kind="outline"
              onPress={() => (gone ? back() : void Promise.all([chat.refetch(), messages.refetch()]))}
            />
          </View>
        ) : messages.isPending || !d ? (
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
                  myId={me?.id}
                  them={d.conversation.title}
                  onOpenPhoto={setPhoto}
                  onRetry={canRetry ? sendAgain : undefined}
                />
              ) : item.kind === "day" ? (
                <Text
                  size="caption"
                  weight="medium"
                  color="mutedForeground"
                  align="center"
                  style={{ marginTop: 20, marginBottom: 2 }}
                >
                  {item.label}
                </Text>
              ) : (
                <UnreadLine count={item.count} />
              )
            }
            // Upside down: the list's top is the bottom of the screen.
            contentContainerStyle={{ paddingHorizontal: 12, paddingTop: bottom + 4, paddingBottom: top }}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustsScrollIndicatorInsets={false}
            scrollIndicatorInsets={{ top: bottom, bottom: top }}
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
            ListEmptyComponent={
              <Text align="center" color="mutedForeground" style={{ padding: 30 }}>
                No messages yet.
              </Text>
            }
            ListFooterComponent={
              messages.isFetchingNextPage ? (
                <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
              ) : undefined
            }
          />
        )}

        <EdgeFade edge="top" size={top + 16} color={canvas[0]} />
        <View
          pointerEvents="box-none"
          onLayout={(e) => setTop(e.nativeEvent.layout.height)}
          style={{ position: "absolute", top: 0, left: 0, right: 0, gap: 8, paddingBottom: 6 }}
        >
          <Header detail={d} />
          {d?.conversation.kind === "direct" ? <HandlerBar id={id} branch={d.branch?.id ?? ""} /> : null}
          <OfflinePill />
        </View>

        <EdgeFade edge="bottom" size={bottom + 12} color={canvas[1]} />
        <View
          pointerEvents="box-none"
          onLayout={(e) => setBottom(e.nativeEvent.layout.height)}
          style={{ position: "absolute", bottom: 0, left: 0, right: 0 }}
        >
          {d && !broken ? <Composer detail={d} myName={me?.name ?? ""} onSent={toEnd} /> : null}
        </View>

        {away ? (
          <View style={{ position: "absolute", right: 14, bottom: bottom + 8 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go to the newest message"
              onPress={toEnd}
            >
              <Glass radius={22} interactive style={{ width: 44, height: 44, ...middle }}>
                <ArrowDown size={20} color={colors.foreground} />
              </Glass>
            </Pressable>
          </View>
        ) : null}
      </View>
      <PhotoViewer path={photo} onClose={() => setPhoto(null)} />
    </KeyboardAvoidingView>
  );
}

const middle = { alignItems: "center", justifyContent: "center" } as const;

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

const BAR = 46;

/** Back, who this is, and their face, each on its own piece of glass. */
function Header({ detail: d }: { detail: ConversationDetail | undefined }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const about = d
    ? [
        d.visitor?.online ? "On your website now" : d.visitor?.online === false ? "Left your website" : null,
        d.group ? members(d.group.participantCount) : null,
        d.conversation.status === "closed" ? "Closed" : null,
        d.channel.name,
        d.assignee?.name,
      ].filter(Boolean)
    : [];
  return (
    <View
      pointerEvents="box-none"
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingTop: Math.max(insets.top, 12) + 2,
        paddingHorizontal: 14,
      }}
    >
      <Pressable accessibilityRole="button" accessibilityLabel="Back to chats" hitSlop={8} onPress={back}>
        <Glass radius={BAR / 2} interactive style={{ width: BAR, height: BAR, ...middle }}>
          <ChevronLeft size={25} color={colors.foreground} style={{ marginLeft: -2 }} />
        </Glass>
      </Pressable>
      {d ? (
        <>
          <Glass
            radius={BAR / 2}
            style={{ flexShrink: 1, minHeight: BAR, paddingHorizontal: 20, paddingVertical: 4, ...middle }}
          >
            <Text size="small" weight="semibold" numberOfLines={1} accessibilityRole="header">
              {d.conversation.title}
            </Text>
            <Text size="tiny" color="mutedForeground" numberOfLines={1}>
              {about.join(" · ")}
            </Text>
          </Glass>
          <Avatar
            name={d.conversation.title}
            group={d.conversation.kind === "group"}
            channel={d.channel.type}
            size={BAR}
          />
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
  const Icon = ai ? Sparkles : Workflow;
  return (
    <View style={{ paddingHorizontal: 14 }}>
      <Glass
        radius={radius.xl}
        style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 8, paddingLeft: 12 }}
      >
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: ai ? colors.ai : colors.accent,
            ...middle,
          }}
        >
          <Icon size={17} color={ai ? colors.aiForeground : colors.accentForeground} />
        </View>
        <View style={{ flex: 1 }}>
          <Text size="small" weight="semibold" numberOfLines={1}>
            {ai ? `${now.name} is answering` : now.name}
          </Text>
          <Text size="caption" color="mutedForeground" numberOfLines={1}>
            {ai ? "Replying takes the chat over" : "Running in this chat"}
          </Text>
        </View>
        {handler.data?.canRun ? (
          <Pressable
            accessibilityRole="button"
            disabled={takeOver.isPending}
            hitSlop={8}
            onPress={() => {
              if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              takeOver.mutate(undefined, {
                onError: (err) => Alert.alert(ai ? "Not taken over" : "Not stopped", errorText(err)),
              });
            }}
            style={({ pressed }) => ({
              height: 36,
              paddingHorizontal: 16,
              borderRadius: 18,
              backgroundColor: colors.primary,
              transform: [{ scale: pressed ? 0.96 : 1 }],
              ...middle,
            })}
          >
            {takeOver.isPending ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <Text size="small" weight="semibold" color="primaryForeground">
                {ai ? "Take over" : "Stop"}
              </Text>
            )}
          </Pressable>
        ) : null}
      </Glass>
    </View>
  );
}

/** Where the messages you haven't seen start. */
function UnreadLine({ count }: { count: number }) {
  const colors = useColors();
  const line = <View style={{ flex: 1, height: 1, backgroundColor: colors.primary, opacity: 0.25 }} />;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 18, marginBottom: 2 }}>
      {line}
      <Text size="caption" weight="medium" color="primary">
        {count} unread {count === 1 ? "message" : "messages"}
      </Text>
      {line}
    </View>
  );
}

function PhotoViewer({ path, onClose }: { path: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!path} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "#000000" }}>
        {path ? (
          <PrivateImage path={path} contentFit="contain" accessibilityLabel="Photo" style={{ flex: 1 }} />
        ) : null}
        <SafeAreaView style={{ position: "absolute", top: 0, right: 16 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close the photo"
            hitSlop={8}
            onPress={onClose}
            style={{ marginTop: 8 }}
          >
            <Glass radius={BAR / 2} interactive style={{ width: BAR, height: BAR, ...middle }}>
              <X size={22} color="#ffffff" />
            </Glass>
          </Pressable>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
