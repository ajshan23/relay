import type { ConversationDetail, Message } from "@relay/core/inbox-types";
import { fillQuickReply } from "@relay/core/quick-replies";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import {
  ArrowUp,
  Camera,
  CircleAlert,
  Clock,
  FileText,
  Images,
  Languages,
  LayoutTemplate,
  Lock,
  type LucideIcon,
  MapPin,
  MessageSquareText,
  Mic,
  Package,
  Plus,
  Reply,
  Sparkles,
  StickyNote,
  X,
} from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import Animated, { ZoomIn, ZoomOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { useCalls } from "@/lib/calls";
import { draftOf, keepDraft } from "@/lib/drafts";
import { NotAllowed, type Picked, pickDocument, pickPhotos, takePhoto, uploadFile } from "@/lib/files";
import { type Draft, useAddNote, useAssignees, useDraft, useSend, useTypingSignal } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { canSendTemplate, quoteWords, replyLock } from "@/lib/message-words";
import { type Later, usePlan } from "@/lib/planned";
import { useQuickReplies } from "@/lib/quick-replies";
import { fonts, radius, useColors } from "@/lib/theme";
import { tokenAt, withMentions } from "@/lib/tokens";
import { type TranslatedReply, useTranslateReply, useTranslating } from "@/lib/translate";
import { type Attached, AttachmentTray, useAttachments } from "./attachments";
import { Choice } from "./choice";
import { Glass } from "./glass";
import { LaterSheet } from "./later-sheet";
import { Recorder } from "./recorder";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** Whether the keyboard is up: then it covers the phone's bottom edge, and no room is needed for that. */
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const listeners = [
      Keyboard.addListener("keyboardWillShow", () => setUp(true)),
      Keyboard.addListener("keyboardDidShow", () => setUp(true)),
      Keyboard.addListener("keyboardWillHide", () => setUp(false)),
      Keyboard.addListener("keyboardDidHide", () => setUp(false)),
    ];
    return () => {
      for (const l of listeners) l.remove();
    };
  }, []);
  return up;
}

/** Looks again every half minute, so the box closes when the reply window does. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const HEIGHT = 48;
const MOST_PHOTOS = 10;
const problemText = (err: unknown) => (err instanceof NotAllowed ? err.message : errorText(err));

/** Writes to the customer or, as a note, to the team. Floats over the chat; says why when nothing can go out. */
export function Composer({
  detail: d,
  myName,
  onSent,
  answering,
  onAnswering,
}: {
  detail: ConversationDetail;
  myName: string;
  onSent: () => void;
  /** The message the next reply answers. */
  answering: Message | null;
  onAnswering: (m: Message | null) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardUp = useKeyboardUp();
  const talking = !!useCalls().live;
  const now = useNow();
  const me = useMe().data;
  const { branches } = useBranch();
  const id = d.conversation.id;
  const branch = d.branch?.id ?? "";
  const email = d.channel.type === "email";
  const caps = d.capabilities;
  const lock = replyLock(d, now);

  const send = useSend(id, { email, myName });
  const plan = usePlan(id, { email });
  const translating = useTranslating(id);
  const translate = useTranslateReply(id);
  /** The box holds the reply in their language: from which words, and "as it is" when those should go out. */
  const [translated, setTranslated] = useState<(TranslatedReply & { before: string }) | "as it is" | null>(
    null,
  );
  const addNote = useAddNote(id);
  const typing = useTypingSignal(id);
  const files = useAttachments(id);
  const [text, setText] = useState(() => draftOf(id));
  const [note, setNote] = useState(false);
  const [menu, setMenu] = useState<"closed" | "add" | "quick">("closed");
  /** What the sheet shows. It stays while the sheet slides away. */
  const [page, setPage] = useState<"add" | "quick">("add");
  const openMenu = (next: "add" | "quick") => {
    setPage(next);
    setMenu(next);
  };
  /** Writing something for later: the button then asks when. */
  const [later, setLater] = useState(false);
  const [asking, setAsking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const typed = useRef(text);
  typed.current = text;
  const draft = useDraft(id);
  /** The AI agent's words are in the box: whose, its remark, and what was there before. */
  const [drafted, setDrafted] = useState<(Draft & { before: string }) | null>(null);
  const templates = canSendTemplate(d);
  const openTemplates = () => router.push({ pathname: "/template/[id]", params: { id } });
  /** Teammates mentioned in this note, by the name that's in the box. */
  const mentioned = useRef(new Map<string, string>());

  const quick = useQuickReplies(branch, !lock);
  const team = useAssignees(id, note);
  const can = (kind: "image" | "audio" | "document") => !!caps?.outboundTypes.includes(kind);
  const canDraft = d.conversation.kind === "direct";
  const canSendItems =
    !email &&
    d.conversation.kind === "direct" &&
    !!branches.find((b) => b.id === d.branch?.id)?.permissions.includes("catalogue.view");
  const canManageQuick = !!branches
    .find((b) => b.id === d.branch?.id)
    ?.permissions.includes("quick_replies.manage");
  const canRecord = !email && can("audio") && !!caps?.media.audio.mimeTypes.includes("audio/ogg");

  const limit = caps?.maxTextLength ?? 4096;
  const over = !email && !note && text.length > limit;
  const uploading = files.items.some((x) => !x.upload);
  const ready = !over && !uploading && (!!text.trim() || (!note && files.items.length > 0));

  /** Their language comes first; what the AI agent drafted is in it already. */
  const needsTranslating =
    translating.on && !note && !drafted && !translated && !!text.trim() && /\p{L}/u.test(text);

  function change(value: string) {
    setText(value);
    setError(null);
    if (!value.trim()) setTranslated(null);
    if (note) return;
    keepDraft(id, value);
    if (d.conversation.kind === "direct" && !email) typing(value);
  }

  // Answering a message: the box is for the customer, and ready.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another message is chosen
  useEffect(() => {
    if (!answering) return;
    if (note) {
      setNote(false);
      setText(draftOf(id));
    }
    const timer = setTimeout(() => input.current?.focus(), 250);
    return () => clearTimeout(timer);
  }, [answering?.id]);

  function askForDraft() {
    setMenu("closed");
    setError(null);
    draft.mutate(undefined, {
      onSuccess: (written) => {
        // What was typed meanwhile comes back with Undo.
        const now = typed.current;
        setDrafted((was) => ({ ...written, before: was ? was.before : now }));
        setText(written.text);
        keepDraft(id, written.text);
      },
      onError: (err) => setError(`No draft this time. ${errorText(err)}`),
    });
  }

  function writeNote(on: boolean) {
    setMenu("closed");
    setNote(on);
    setError(null);
    setDrafted(null);
    setLater(false);
    if (on) onAnswering(null);
    // A half-written reply waits while the note is written.
    setText(on ? "" : draftOf(id));
    mentioned.current.clear();
    setTimeout(() => input.current?.focus(), 50);
  }

  /** Puts the reply in the customer's language into the box. Nothing goes out before somebody saw it. */
  function translateIt(then: () => void) {
    const before = text;
    setError(null);
    translate.mutate(before.trim(), {
      onSuccess: (r) => {
        // They went on writing: that's for the next press.
        if (typed.current !== before) return;
        if (r.text === null) {
          setTranslated("as it is");
          return then();
        }
        setText(r.text);
        keepDraft(id, r.text);
        setTranslated({ ...r, before });
      },
      onError: (err) => {
        setError(`Not translated. ${errorText(err)} Press again to send it as it is.`);
        setTranslated("as it is");
      },
    });
  }

  function buzz() {
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }

  async function submitNote() {
    const written = text.trim();
    setText("");
    try {
      await addNote.mutateAsync(withMentions(written, mentioned.current));
      writeNote(false);
    } catch (err) {
      setText(written);
      setError(`Not sent. ${errorText(err)}`);
    }
  }

  /** Asks when this goes out. Without words yet, the button waits for them. */
  function sendLater() {
    setLater(true);
    setError(null);
    if (!ready) return input.current?.focus();
    Keyboard.dismiss();
    setAsking(true);
  }

  async function submit(when?: Later) {
    if (!ready) return;
    buzz();
    if (!when) onSent();
    if (note) return submitNote();
    const reply = text.trim();
    const items = files.items;
    const replyTo = answering;
    setLater(false);
    change("");
    files.clear();
    setDrafted(null);
    onAnswering(null);
    // An email carries everything at once. A chat message carries one file, the first one with the words.
    const messages: { text: string; items: Attached[] }[] =
      email || !items.length
        ? [{ text: reply, items }]
        : items.map((item, i) => ({ text: i ? "" : reply, items: [item] }));
    for (const [i, m] of messages.entries()) {
      try {
        const message = {
          text: m.text,
          uploads: m.items.flatMap((x) => (x.upload ? [x.upload] : [])),
          replyTo: i ? null : replyTo,
        };
        if (when) await plan.mutateAsync({ ...message, later: when });
        else await send.mutateAsync(message);
      } catch (err) {
        setError(`${when ? "Not planned" : "Not sent"}. ${errorText(err)}`);
        setLater(!!when);
        // Give back what didn't go, unless something new was started meanwhile.
        files.restore(messages.slice(i).flatMap((x) => x.items));
        if (!i) onAnswering(replyTo);
        if (m.text && !draftOf(id)) {
          setText(m.text);
          keepDraft(id, m.text);
        }
        return;
      }
    }
  }

  async function sendRecording(recording: Picked) {
    try {
      const upload = await uploadFile(id, recording, { voice: true });
      setRecording(false);
      buzz();
      onSent();
      onAnswering(null);
      await send.mutateAsync({ text: "", uploads: [upload], replyTo: answering });
    } catch (err) {
      setRecording(false);
      setError(`Not sent. ${errorText(err)}`);
    }
  }

  function pick(from: () => Promise<Picked[]>) {
    setMenu("closed");
    setError(null);
    // The sheet has to be gone before the phone shows its own.
    setTimeout(
      () => {
        from().then(files.add, (err) => setError(problemText(err)));
      },
      Platform.OS === "ios" ? 450 : 50,
    );
  }

  const values = {
    name: d.conversation.kind === "direct" ? d.conversation.title : null,
    first_name: d.conversation.kind === "direct" ? (d.conversation.title.split(/\s+/)[0] ?? null) : null,
    agent_name: myName,
    business_name: me?.organization?.name ?? null,
  };

  // "/" offers quick replies while writing a reply, "@" teammates while writing a note.
  const token = tokenAt(text, note ? "@" : "/");
  const suggestions = !token
    ? []
    : note
      ? (team.data ?? [])
          .filter((u) => u.id !== me?.user.id && u.name.toLowerCase().includes(token.query))
          .map((u) => ({
            key: u.id,
            title: u.name,
            detail: null,
            pick: () => {
              mentioned.current.set(u.name, u.id);
              setText(`${text.slice(0, token.start)}@${u.name} `);
            },
          }))
      : (quick.data ?? [])
          .filter((q) => q.shortcut.includes(token.query) || q.title.toLowerCase().includes(token.query))
          .map((q) => ({
            key: q.id,
            title: q.title,
            detail: q.body,
            pick: () => change(text.slice(0, token.start) + fillQuickReply(q.body, values)),
          }));

  const place = {
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: keyboardUp ? 8 : Math.max(insets.bottom, 12),
    gap: 8,
  };

  if (lock && !note)
    return (
      <View style={place}>
        <Glass radius={radius.xl} style={{ gap: 12, paddingHorizontal: 18, paddingVertical: 14 }}>
          <View style={{ flexDirection: "row", gap: 12 }}>
            <Lock size={17} color={colors.mutedForeground} style={{ marginTop: 2 }} />
            <Text size="small" style={{ flex: 1 }}>
              {lock}
            </Text>
          </View>
          {templates || d.canNote ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 18 }}>
              {templates ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={openTemplates}
                  style={({ pressed }) => ({
                    height: 40,
                    justifyContent: "center",
                    paddingHorizontal: 18,
                    borderRadius: 20,
                    backgroundColor: colors.primary,
                    transform: [{ scale: pressed ? 0.97 : 1 }],
                  })}
                >
                  <Text size="small" weight="semibold" color="primaryForeground">
                    Send a template
                  </Text>
                </Pressable>
              ) : null}
              {d.canNote ? (
                <Pressable accessibilityRole="button" hitSlop={10} onPress={() => writeNote(true)}>
                  <Text size="small" weight="semibold" color="primary">
                    Write a note
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </Glass>
      </View>
    );

  return (
    <View style={place}>
      {error || over ? (
        <Problem text={error ?? `${text.length - limit} characters too long for this channel.`} />
      ) : null}
      {suggestions.length ? <Suggestions items={suggestions.slice(0, 8)} /> : null}
      <Glass radius={HEIGHT / 2} interactive tint={note ? colors.warningSoft : undefined}>
        {note ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              paddingTop: 11,
              paddingHorizontal: 18,
            }}
          >
            <Lock size={13} color={colors.warning} />
            <Text size="caption" weight="medium" color="warning" style={{ flex: 1 }}>
              Note · only your team sees this
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop writing the note"
              hitSlop={12}
              onPress={() => writeNote(false)}
            >
              <X size={17} color={colors.warning} />
            </Pressable>
          </View>
        ) : (
          <>
            {answering ? (
              <Strip
                title={`Reply to ${answering.sender.name ?? (answering.direction === "outbound" ? "your team" : d.conversation.title)}`}
                detail={quoteWords(answering)}
                end="Don't answer this message"
                onEnd={() => onAnswering(null)}
              />
            ) : null}
            {drafted ? (
              <Strip
                ai
                title={`Draft by ${drafted.agentName}. Check it before you send it.`}
                detail={drafted.note}
                end="Undo the draft"
                onEnd={() => {
                  change(drafted.before);
                  setDrafted(null);
                }}
              />
            ) : null}
            {translated && translated !== "as it is" ? (
              <Strip
                ai
                icon={Languages}
                title={
                  translated.sameNumbers
                    ? `In ${translated.language}. Check it before you send it.`
                    : "A number changed. Check prices and times first."
                }
                detail={`You wrote: ${translated.before.trim()}`}
                end="Back to your own words"
                onEnd={() => {
                  setText(translated.before);
                  keepDraft(id, translated.before);
                  setTranslated("as it is");
                }}
              />
            ) : null}
            {later ? (
              <Strip
                icon={Clock}
                title="For later"
                detail="Write it, then choose when it goes."
                end="Send it now instead"
                onEnd={() => setLater(false)}
              />
            ) : null}
            <AttachmentTray items={files.items} onRetry={files.retry} onRemove={files.remove} />
          </>
        )}
        <View
          style={{ flexDirection: "row", alignItems: "flex-end", minHeight: HEIGHT, paddingHorizontal: 6 }}
        >
          {recording ? (
            <View style={{ flex: 1, height: HEIGHT, justifyContent: "center" }}>
              <Recorder
                onDone={(r) => void sendRecording(r)}
                onCancel={() => setRecording(false)}
                onFailed={(err) => {
                  setRecording(false);
                  setError(problemText(err));
                }}
              />
            </View>
          ) : (
            <>
              {note ? null : (
                <RoundButton label="Add to your reply" icon={Plus} onPress={() => openMenu("add")} />
              )}
              <TextInput
                ref={input}
                value={text}
                onChangeText={change}
                multiline
                accessibilityLabel={note ? "Write a note" : email ? "Write an email reply" : "Write a reply"}
                placeholder={
                  note
                    ? "@ to mention someone"
                    : draft.isPending
                      ? "Writing a draft…"
                      : email
                        ? "Email reply"
                        : "Message"
                }
                placeholderTextColor={colors.mutedForeground}
                selectionColor={colors.primary}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: HEIGHT,
                  maxHeight: 144,
                  outlineWidth: 0,
                  paddingLeft: note ? 12 : 6,
                  paddingRight: 8,
                  paddingTop: 13,
                  paddingBottom: 13,
                  color: colors.foreground,
                  fontFamily: fonts.regular,
                  fontSize: 16.5,
                  lineHeight: 22,
                }}
              />
              {text.trim() || files.items.length ? (
                <Animated.View entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)}>
                  <RoundButton
                    label={
                      note
                        ? "Save the note"
                        : needsTranslating
                          ? "Translate"
                          : later
                            ? "Choose when it goes"
                            : "Send"
                    }
                    icon={needsTranslating ? Languages : later ? Clock : ArrowUp}
                    busy={translate.isPending}
                    main
                    disabled={!ready}
                    onPress={() => {
                      const go = later ? sendLater : () => void submit();
                      if (needsTranslating) translateIt(go);
                      else go();
                    }}
                    onHold={
                      note ? undefined : () => (needsTranslating ? translateIt(sendLater) : sendLater())
                    }
                  />
                </Animated.View>
              ) : note ? null : (
                <>
                  {canDraft ? (
                    <RoundButton
                      label="Draft with AI"
                      icon={Sparkles}
                      color={colors.aiForeground}
                      busy={draft.isPending}
                      onPress={askForDraft}
                    />
                  ) : null}
                  {/* A recording goes out at once, so not while writing for later; and a call needs the microphone. */}
                  {canRecord && !later && !talking ? (
                    <RoundButton
                      label="Record a voice message"
                      icon={Mic}
                      onPress={() => setRecording(true)}
                    />
                  ) : null}
                </>
              )}
            </>
          )}
        </View>
      </Glass>

      <Sheet
        title={page === "quick" ? "Quick replies" : "Add"}
        open={menu !== "closed"}
        onClose={() => setMenu("closed")}
      >
        {page === "quick" ? (
          <>
            {(quick.data ?? []).length ? (
              quick.data?.map((q) => (
                <Choice
                  key={q.id}
                  icon={MessageSquareText}
                  title={q.title}
                  detail={q.body}
                  onPress={() => {
                    setMenu("closed");
                    const kept = text.trim() ? `${text.trimEnd()} ` : "";
                    change(kept + fillQuickReply(q.body, values));
                  }}
                />
              ))
            ) : (
              <Text color="mutedForeground" style={{ paddingHorizontal: 20, paddingVertical: 14 }}>
                No quick replies yet.
              </Text>
            )}
            {canManageQuick ? (
              <Choice
                icon={Plus}
                title="New quick reply"
                onPress={() => {
                  setMenu("closed");
                  // The sheet has to be gone before another screen comes up.
                  setTimeout(() => router.push("/quick-reply"), Platform.OS === "ios" ? 450 : 50);
                }}
              />
            ) : null}
          </>
        ) : (
          <>
            {can("image") ? (
              <Choice
                icon={Images}
                title="Photos"
                onPress={() => pick(() => pickPhotos(MOST_PHOTOS - files.items.length))}
              />
            ) : null}
            {can("image") ? <Choice icon={Camera} title="Camera" onPress={() => pick(takePhoto)} /> : null}
            {can("document") ? (
              <Choice
                icon={FileText}
                title="File"
                onPress={() => pick(() => pickDocument(caps?.media.document.mimeTypes ?? []))}
              />
            ) : null}
            <Choice icon={MessageSquareText} title="Quick reply" onPress={() => openMenu("quick")} />
            {d.channel.type === "whatsapp" && d.conversation.kind === "direct" ? (
              <Choice
                icon={MapPin}
                title="Location"
                onPress={() => {
                  setMenu("closed");
                  setTimeout(
                    () => router.push({ pathname: "/send-location/[id]", params: { id } }),
                    Platform.OS === "ios" ? 450 : 50,
                  );
                }}
              />
            ) : null}
            {canSendItems ? (
              <Choice
                icon={Package}
                title="Product"
                detail="With its photo and price"
                onPress={() => {
                  setMenu("closed");
                  // The sheet has to be gone before another screen comes up.
                  setTimeout(
                    () => router.push({ pathname: "/send-items/[id]", params: { id } }),
                    Platform.OS === "ios" ? 450 : 50,
                  );
                }}
              />
            ) : null}
            {canDraft ? (
              <Choice
                icon={Sparkles}
                title="Draft with AI"
                detail="You check it before it goes. Uses 1 AI credit"
                onPress={askForDraft}
              />
            ) : null}
            {templates ? (
              <Choice
                icon={LayoutTemplate}
                title="Template"
                onPress={() => {
                  setMenu("closed");
                  // The sheet has to be gone before another screen comes up.
                  setTimeout(openTemplates, Platform.OS === "ios" ? 450 : 50);
                }}
              />
            ) : null}
            <Choice
              icon={Clock}
              title="Send later"
              detail="Write it now and choose when it goes"
              onPress={() => {
                setMenu("closed");
                setTimeout(sendLater, Platform.OS === "ios" ? 450 : 50);
              }}
            />
            {d.canNote ? (
              <Choice
                icon={StickyNote}
                title="Note for the team"
                detail="The customer never sees it"
                onPress={() => writeNote(true)}
              />
            ) : null}
          </>
        )}
      </Sheet>
      <LaterSheet
        open={asking}
        until={email || !d.conversation.windowExpiresAt ? null : new Date(d.conversation.windowExpiresAt)}
        askSilent
        onClose={() => setAsking(false)}
        onPick={(when) => {
          setAsking(false);
          void submit(when);
        }}
        onTemplate={
          templates
            ? () => {
                setAsking(false);
                setTimeout(openTemplates, Platform.OS === "ios" ? 450 : 50);
              }
            : undefined
        }
      />
    </View>
  );
}

/** What the next message is about, over the box, with a way out of it. */
function Strip({
  title,
  detail,
  ai = false,
  icon,
  end,
  onEnd,
}: {
  title: string;
  detail: string | null;
  ai?: boolean;
  icon?: LucideIcon;
  /** What the cross does, for a screen reader. */
  end: string;
  onEnd: () => void;
}) {
  const colors = useColors();
  const Icon = icon ?? (ai ? Sparkles : Reply);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        margin: 6,
        marginBottom: 0,
        paddingLeft: 14,
        paddingRight: 10,
        paddingVertical: 9,
        borderRadius: HEIGHT / 2 - 6,
        borderCurve: "continuous",
        backgroundColor: ai ? colors.ai : colors.accent,
      }}
    >
      <Icon size={16} color={ai ? colors.aiForeground : colors.accentForeground} />
      <View style={{ flex: 1 }}>
        <Text size="caption" weight="semibold" color={ai ? "aiForeground" : "accentForeground"}>
          {title}
        </Text>
        {detail ? (
          <Text size="caption" color="foreground" numberOfLines={ai ? 4 : 2}>
            {detail}
          </Text>
        ) : null}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={end} hitSlop={12} onPress={onEnd}>
        <X size={18} color={ai ? colors.aiForeground : colors.accentForeground} />
      </Pressable>
    </View>
  );
}

function RoundButton({
  label,
  icon: Icon,
  main = false,
  disabled = false,
  busy = false,
  color,
  onPress,
  onHold,
}: {
  label: string;
  icon: LucideIcon;
  main?: boolean;
  disabled?: boolean;
  busy?: boolean;
  color?: string;
  onPress: () => void;
  onHold?: () => void;
}) {
  const colors = useColors();
  const shown = color ?? (main ? colors.primaryForeground : colors.foreground);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      onLongPress={onHold}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        marginBottom: (HEIGHT - 36) / 2,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: main ? (disabled ? colors.input : colors.primary) : "transparent",
        transform: [{ scale: pressed ? 0.9 : 1 }],
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={shown} />
      ) : (
        <Icon size={main ? 20 : 23} strokeWidth={main ? 2.6 : 2} color={shown} />
      )}
    </Pressable>
  );
}

function Problem({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: colors.dangerSoft,
      }}
    >
      <CircleAlert size={16} color={colors.destructive} style={{ marginTop: 2 }} />
      <Text size="small" color="destructive" style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** What the "/" or "@" being typed may mean. */
function Suggestions({
  items,
}: {
  items: { key: string; title: string; detail: string | null; pick: () => void }[];
}) {
  return (
    <Glass radius={radius.lg} style={{ maxHeight: 210, paddingVertical: 6 }}>
      <ScrollView keyboardShouldPersistTaps="handled">
        {items.map((s) => (
          <Pressable
            key={s.key}
            accessibilityRole="button"
            onPress={s.pick}
            style={({ pressed }) => ({
              paddingHorizontal: 16,
              paddingVertical: 9,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text size="small" weight="semibold" numberOfLines={1}>
              {s.title}
            </Text>
            {s.detail ? (
              <Text size="caption" color="mutedForeground" numberOfLines={1}>
                {s.detail}
              </Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </Glass>
  );
}
