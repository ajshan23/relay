import { members } from "@relay/core/inbox-format";
import type { ConversationDetail, Message as Msg } from "@relay/core/inbox-types";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ChevronLeft, Phone, Sparkles, Workflow } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { ChatSheet } from "@/components/chat-sheet";
import { Composer } from "@/components/composer";
import { EdgeFade } from "@/components/fade";
import { FindBar } from "@/components/find-bar";
import { Glass } from "@/components/glass";
import { type Frame, HeldMessage, hasActions } from "@/components/held-message";
import { MediaViewer, type Shown } from "@/components/media-viewer";
import { Bubble, Message } from "@/components/message";
import { OfflinePill } from "@/components/offline-pill";
import { PlannedBar } from "@/components/planned-bar";
import { Text } from "@/components/text";
import { ApiError, errorText } from "@/lib/api";
import { callCustomer, useCalls } from "@/lib/calls";
import { openFile } from "@/lib/files";
import { useChat, useHandler, useMarkRead, useMessages, useReact, useRetry, useTakeOver } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { replyLock } from "@/lib/message-words";
import { lookingAt } from "@/lib/phone-push";
import { whenLabel } from "@/lib/snooze";
import { useStar } from "@/lib/stars";
import { radius, useCanvas, useColors } from "@/lib/theme";
import { type TimelineItem, timeline, type Visit } from "@/lib/timeline";
import { useTranslating, useTranslations } from "@/lib/translate";
import { stopVoice } from "@/lib/voice-player";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chats"));

export default function ChatScreen() {
  // `message`: one to go to, from the starred ones. `at` makes the same one twice two requests.
  const { id, message, at } = useLocalSearchParams<{ id: string; message?: string; at?: string }>();
  // Another chat is another screen: nothing of the one before stays.
  return <Chat key={id} id={id} goTo={message} goAt={at} />;
}

/** The chat fills the whole screen; everything else floats over it. */
function Chat({ id, goTo, goAt }: { id: string; goTo?: string; goAt?: string }) {
  const colors = useColors();
  const canvas = useCanvas();
  const me = useMe().data?.user;
  const chat = useChat(id);
  const messages = useMessages(id);
  const d = chat.data;
  const [shown, setShown] = useState<Shown | null>(null);
  const [away, setAway] = useState(false);
  const [about, setAbout] = useState(false);
  /** The message being held, and the one being answered. */
  const [held, setHeld] = useState<{ message: Msg; frame: Frame } | null>(null);
  const [answering, setAnswering] = useState<Msg | null>(null);
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  // How much the floating pieces cover, so the first and the last message come clear of them.
  const [top, setTop] = useState(112);
  const [bottom, setBottom] = useState(90);
  const list = useRef<FlatList<TimelineItem>>(null);
  useEffect(() => {
    lookingAt(id);
    return () => {
      lookingAt(null);
      stopVoice();
    };
  }, [id]);
  const toEnd = () => list.current?.scrollToOffset({ offset: 0, animated: true });

  const all = useMemo(
    () => [...(messages.data?.pages ?? [])].reverse().flatMap((p) => p.messages),
    [messages.data],
  );
  const translations = useTranslations(id, all);
  const visit = useReading(id, all.findLast((m) => m.direction === "inbound")?.id);
  const items = useMemo(() => timeline(all, visit), [all, visit]);

  const reach = useReach(all, messages);
  // Contacts belong to a branch, which may not be the one on screen in the lists.
  const person = d?.contact?.id;
  const home = useBranch().branches.find((b) => b.id === d?.branch?.id);
  const openPerson =
    person && home?.permissions.includes("contacts.view")
      ? () => router.push({ pathname: "/contact/[id]", params: { id: person, branch: home.id, from: id } })
      : undefined;
  const ready = !!messages.data && !!d;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request, as soon as the chat is there
  useEffect(() => {
    if (!goTo || !ready) return;
    let timer: ReturnType<typeof setTimeout>;
    let here = true;
    void reach(goTo).then((there) => {
      if (!here) return;
      if (!there) return Alert.alert("Too far back", "This message is too far back to show it here.");
      setFound(goTo);
      timer = setTimeout(() => setFound(null), 2600);
    });
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [goTo, goAt, ready]);

  const retry = useRetry(id);
  const react = useReact(id);
  const star = useStar(id);
  const canRetry = !!d && !replyLock(d);
  // An email answers the whole thread; and a number WhatsApp doesn't react on gets no smileys.
  const canReply = canRetry && d.channel.type !== "email";
  const canReact = canReply && !!d.capabilities?.reactions;
  const canStar = !!d?.canNote;
  const hold = useCallback(
    (message: Msg, frame: Frame) => {
      if (!hasActions(message, canReply || canReact || canStar)) return;
      Keyboard.dismiss();
      setHeld({ message, frame });
    },
    [canReply, canReact, canStar],
  );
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

  // Drawn again on top while it's held, with the corners it has in its place.
  const lifted = items.find((i) => i.kind === "message" && i.message.id === held?.message.id);

  // The search found one: bring it to the middle of the screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new message doesn't pull the screen back to it
  useEffect(() => {
    if (!found) return;
    const index = items.findIndex((i) => i.kind === "message" && i.message.id === found);
    if (index < 0) return;
    const timer = setTimeout(
      () => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }),
      60,
    );
    return () => clearTimeout(timer);
  }, [found]);

  const failed = chat.error ?? messages.error;
  const broken = failed && !(d && messages.data) ? failed : null;
  const gone = broken instanceof ApiError && broken.status === 404;

  return (
    <View style={{ flex: 1, backgroundColor: canvas[1] }}>
      {/* "padding" on both kinds of phone: it only fills what the keyboard still covers. */}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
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
                    onOpen={setShown}
                    onRetry={canRetry ? sendAgain : undefined}
                    onHold={item.message.pending ? undefined : hold}
                    onReply={canReply && !item.message.pending ? setAnswering : undefined}
                    found={item.message.id === found}
                    held={item.message.id === held?.message.id}
                    readIn={translations.readIn(item.message)}
                    translating={translations.isBusy(item.message)}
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
              // Far away rows aren't drawn yet: go near it first, then to it.
              onScrollToIndexFailed={({ index, averageItemLength }) => {
                list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
                setTimeout(
                  () => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }),
                  150,
                );
              }}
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
            {finding ? (
              <FindBar
                chatId={id}
                reach={reach}
                onFound={setFound}
                onClose={() => {
                  setFinding(false);
                  setFound(null);
                }}
              />
            ) : (
              <Header detail={d} onPress={() => setAbout(true)} onPerson={openPerson} />
            )}
            {d?.conversation.kind === "direct" && !finding ? (
              <HandlerBar id={id} branch={d.branch?.id ?? ""} />
            ) : null}
            <OfflinePill behind={messages.isRefetchError} />
          </View>

          <EdgeFade edge="bottom" size={bottom + 12} color={canvas[1]} />
          <View
            pointerEvents="box-none"
            onLayout={(e) => setBottom(e.nativeEvent.layout.height)}
            style={{ position: "absolute", bottom: 0, left: 0, right: 0 }}
          >
            {d && !broken && !finding ? <PlannedBar detail={d} /> : null}
            {d && !broken && !finding ? (
              <Composer
                detail={d}
                myName={me?.name ?? ""}
                onSent={toEnd}
                answering={answering}
                onAnswering={setAnswering}
              />
            ) : null}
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
        {d ? (
          <ChatSheet
            detail={d}
            open={about}
            onClose={() => setAbout(false)}
            onPutAway={back}
            onFind={() => setFinding(true)}
            onPerson={openPerson}
          />
        ) : null}
        <MediaViewer shown={shown} onClose={() => setShown(null)} />
      </KeyboardAvoidingView>
      {held && d ? (
        <HeldMessage
          key={held.message.id}
          message={held.message}
          frame={held.frame}
          onReact={
            canReact
              ? (m, emoji) =>
                  react.mutate(
                    { messageId: m.id, emoji },
                    { onError: (err) => Alert.alert("No reaction sent", errorText(err)) },
                  )
              : undefined
          }
          onReply={canReply ? setAnswering : undefined}
          onForward={(m) => router.push({ pathname: "/forward", params: { chat: id, message: m.id } })}
          onStar={
            canStar
              ? (m, starred) =>
                  star.mutate(
                    { messageId: m.id, starred },
                    { onError: (err) => Alert.alert("That didn't work", errorText(err)) },
                  )
              : undefined
          }
          onTranslate={
            d.canWork && translations.canTranslate(held.message)
              ? {
                  shown: translations.isShown(held.message),
                  run: () => translations.toggle(held.message),
                }
              : undefined
          }
          onSave={saveFile}
          onClose={() => setHeld(null)}
        >
          <Bubble
            message={held.message}
            first={lifted?.kind === "message" ? lifted.first : true}
            last={lifted?.kind === "message" ? lifted.last : true}
            isGroup={d.conversation.kind === "group"}
            them={d.conversation.title}
            onOpen={setShown}
            readIn={translations.readIn(held.message)}
            translating={translations.isBusy(held.message)}
          />
        </HeldMessage>
      ) : null}
    </View>
  );
}

/** How far back a message is looked for: pages of 50. */
const MAX_PAGES = 20;

/** Loads a chat back until a message is in it. False when it's gone, or too far back. */
function useReach(all: Msg[], messages: ReturnType<typeof useMessages>) {
  const now = useRef({ all, messages });
  now.current = { all, messages };
  return useCallback(async (messageId: string) => {
    const there = () => now.current.all.some((m) => m.id === messageId);
    for (let page = 0; !there() && page < MAX_PAGES; page++) {
      if (!now.current.messages.hasNextPage) return false;
      if ((await now.current.messages.fetchNextPage()).isError) return false;
      // The page has to be on screen before looking again.
      await new Promise((r) => setTimeout(r, 30));
    }
    return there();
  }, []);
}

/** The phone's own viewer shows the file, and can save and share it. */
function saveFile(m: Msg) {
  const file = m.attachments[0];
  if (!file?.url) return;
  const ending = file.mimeType?.split("/")[1]?.split(";")[0]?.replace("jpeg", "jpg");
  const name = file.fileName ?? `${m.type === "image" ? "photo" : m.type}${ending ? `.${ending}` : ""}`;
  openFile(file.url, name, file.mimeType).catch((err) => Alert.alert("It can't be opened", errorText(err)));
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
function Header({
  detail: d,
  onPress,
  onPerson,
}: {
  detail: ConversationDetail | undefined;
  onPress: () => void;
  /** Their own page, behind their picture. */
  onPerson?: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const translating = useTranslating(d?.conversation.id ?? "").on;
  const about = d
    ? [
        d.visitor?.online ? "On your website now" : d.visitor?.online === false ? "Left your website" : null,
        d.group ? members(d.group.participantCount) : null,
        d.conversation.status === "closed" ? "Closed" : null,
        translating ? "Translated" : null,
        d.conversation.snoozedUntil ? `Snoozed until ${whenLabel(d.conversation.snoozedUntil)}` : null,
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${d.conversation.title}, ${about.join(", ")}. About this chat`}
            onPress={onPress}
            style={{ flexShrink: 1 }}
          >
            <Glass
              radius={BAR / 2}
              interactive
              style={{ flexShrink: 1, minHeight: BAR, paddingHorizontal: 20, paddingVertical: 4, ...middle }}
            >
              <Text size="small" weight="semibold" numberOfLines={1}>
                {d.conversation.title}
              </Text>
              <Text size="tiny" color="mutedForeground" numberOfLines={1}>
                {about.join(" · ")}
              </Text>
            </Glass>
          </Pressable>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {d.channel.calling && d.canWork ? (
              <CallButton id={d.conversation.id} name={d.conversation.title} />
            ) : null}
            <Pressable
              // Without a page of their own it does what the name next to it does already.
              accessibilityElementsHidden={!onPerson}
              importantForAccessibility={onPerson ? "yes" : "no-hide-descendants"}
              accessibilityRole="button"
              accessibilityLabel={onPerson ? "Customer details" : undefined}
              onPress={onPerson ?? onPress}
            >
              <Avatar
                name={d.conversation.title}
                group={d.conversation.kind === "group"}
                channel={d.channel.type}
                size={BAR}
              />
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Calls them on WhatsApp, or asks if that's all right. */
function CallButton({ id, name }: { id: string; name: string }) {
  const colors = useColors();
  const [asking, setAsking] = useState(false);
  if (useCalls().live) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Call ${name} on WhatsApp`}
      disabled={asking}
      onPress={() => {
        setAsking(true);
        void callCustomer({ conversationId: id, name }).finally(() => setAsking(false));
      }}
    >
      <Glass radius={BAR / 2} interactive style={{ width: BAR, height: BAR, ...middle }}>
        {asking ? (
          <ActivityIndicator size="small" color={colors.foreground} />
        ) : (
          <Phone size={20} color={colors.foreground} />
        )}
      </Glass>
    </Pressable>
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
