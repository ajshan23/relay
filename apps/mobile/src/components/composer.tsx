import type { ConversationDetail } from "@relay/core/inbox-types";
import { fillQuickReply } from "@relay/core/quick-replies";
import * as Haptics from "expo-haptics";
import {
  ArrowUp,
  Camera,
  CircleAlert,
  FileText,
  Images,
  Lock,
  type LucideIcon,
  MessageSquareText,
  Mic,
  Plus,
  StickyNote,
  X,
} from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import Animated, { ZoomIn, ZoomOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { draftOf, keepDraft } from "@/lib/drafts";
import { NotAllowed, type Picked, pickDocument, pickPhotos, takePhoto, uploadFile } from "@/lib/files";
import { useAddNote, useAssignees, useQuickReplies, useSend, useTypingSignal } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { replyLock } from "@/lib/message-words";
import { fonts, radius, useColors } from "@/lib/theme";
import { tokenAt, withMentions } from "@/lib/tokens";
import { type Attached, AttachmentTray, useAttachments } from "./attachments";
import { Choice } from "./choice";
import { Glass } from "./glass";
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
}: {
  detail: ConversationDetail;
  myName: string;
  onSent: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardUp = useKeyboardUp();
  const now = useNow();
  const me = useMe().data;
  const id = d.conversation.id;
  const branch = d.branch?.id ?? "";
  const email = d.channel.type === "email";
  const caps = d.capabilities;
  const lock = replyLock(d, now);

  const send = useSend(id, { email, myName });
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
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  /** Teammates mentioned in this note, by the name that's in the box. */
  const mentioned = useRef(new Map<string, string>());

  const quick = useQuickReplies(branch, !lock);
  const team = useAssignees(id, note);
  const can = (kind: "image" | "audio" | "document") => !!caps?.outboundTypes.includes(kind);
  const canRecord = !email && can("audio") && !!caps?.media.audio.mimeTypes.includes("audio/ogg");

  const limit = caps?.maxTextLength ?? 4096;
  const over = !email && !note && text.length > limit;
  const uploading = files.items.some((x) => !x.upload);
  const ready = !over && !uploading && (!!text.trim() || (!note && files.items.length > 0));

  function change(value: string) {
    setText(value);
    setError(null);
    if (note) return;
    keepDraft(id, value);
    if (d.conversation.kind === "direct" && !email) typing(value);
  }

  function writeNote(on: boolean) {
    setMenu("closed");
    setNote(on);
    setError(null);
    // A half-written reply waits while the note is written.
    setText(on ? "" : draftOf(id));
    mentioned.current.clear();
    setTimeout(() => input.current?.focus(), 50);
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
      setError(errorText(err));
    }
  }

  async function submit() {
    if (!ready) return;
    buzz();
    onSent();
    if (note) return submitNote();
    const reply = text.trim();
    const items = files.items;
    change("");
    files.clear();
    // An email carries everything at once. A chat message carries one file, the first one with the words.
    const messages: { text: string; items: Attached[] }[] =
      email || !items.length
        ? [{ text: reply, items }]
        : items.map((item, i) => ({ text: i ? "" : reply, items: [item] }));
    for (const [i, m] of messages.entries()) {
      try {
        await send.mutateAsync({
          text: m.text,
          uploads: m.items.flatMap((x) => (x.upload ? [x.upload] : [])),
        });
      } catch (err) {
        setError(errorText(err));
        // Give back what didn't go, unless something new was started meanwhile.
        files.restore(messages.slice(i).flatMap((x) => x.items));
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
      await send.mutateAsync({ text: "", uploads: [upload] });
    } catch (err) {
      setRecording(false);
      setError(errorText(err));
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
          {d.canNote ? (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => writeNote(true)}>
              <Text size="small" weight="semibold" color="primary" style={{ paddingLeft: 29 }}>
                Write a note for the team
              </Text>
            </Pressable>
          ) : null}
        </Glass>
      </View>
    );

  return (
    <View style={place}>
      {error || over ? (
        <Problem
          text={error ? `Not sent. ${error}` : `${text.length - limit} characters too long for this channel.`}
        />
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
          <AttachmentTray items={files.items} onRetry={files.retry} onRemove={files.remove} />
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
                placeholder={note ? "@ to mention someone" : email ? "Email reply" : "Message"}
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
                    label={note ? "Save the note" : "Send"}
                    icon={ArrowUp}
                    main
                    disabled={!ready}
                    onPress={() => void submit()}
                  />
                </Animated.View>
              ) : canRecord && !note ? (
                <RoundButton label="Record a voice message" icon={Mic} onPress={() => setRecording(true)} />
              ) : null}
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
          (quick.data ?? []).length ? (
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
              No quick replies yet. Your team makes them on the Relay website, in Settings.
            </Text>
          )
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
    </View>
  );
}

function RoundButton({
  label,
  icon: Icon,
  main = false,
  disabled = false,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  main?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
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
      <Icon
        size={main ? 20 : 23}
        strokeWidth={main ? 2.6 : 2}
        color={main ? colors.primaryForeground : colors.foreground}
      />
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
