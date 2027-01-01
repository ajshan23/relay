import { clockTime, failureText, kindWord } from "@relay/core/inbox-format";
import type { Message as Msg } from "@relay/core/inbox-types";
import {
  Check,
  CheckCheck,
  CircleAlert,
  Clock,
  Forward,
  Languages,
  Megaphone,
  Sparkles,
  Star,
} from "lucide-react-native";
import { type ComponentRef, memo, type RefObject, useRef } from "react";
import { Pressable, View } from "react-native";
import { str } from "@/lib/message-words";
import {
  type BubbleColors,
  fade,
  fonts,
  radius,
  useBubbles,
  useCanvas,
  useColors,
  usePersonColors,
} from "@/lib/theme";
import { nameOf } from "@/lib/translate";
import { keptIn } from "@/lib/translate-rules";
import { Avatar } from "./avatar";
import { FormattedText } from "./formatted-text";
import type { Frame } from "./held-message";
import type { Shown } from "./media-viewer";
import { buttonsOf, MessageBody, standsAlone } from "./message-body";
import { CallLine, CallPermissionLine, NoteCard } from "./message-lines";
import { SwipeRow } from "./swipe-row";
import { Text } from "./text";

/*
 * One message. Messages from one sender close together read as one block: the name once above, the time and the
 * ticks once below, and corners that turn tight where two of them meet.
 */

type Box = ComponentRef<typeof View>;

type Props = {
  message: Msg;
  first: boolean;
  last: boolean;
  isGroup: boolean;
  /** Your own messages need no name. */
  myId: string | undefined;
  /** Who the chat is with, for a message they answered themselves. */
  them: string;
  onOpen: (shown: Shown) => void;
  /** Given while sending again could work. */
  onRetry?: (m: Msg) => void;
  /** Held: what can be done with it, and where its bubble is. */
  onHold?: (m: Msg, frame: Frame) => void;
  /** It's being held, and drawn on top of everything: its place stays empty. */
  held?: boolean;
  /** Pulled to the right: answer it. */
  onReply?: (m: Msg) => void;
  /** The one the search went to. */
  found?: boolean;
  /** Show it in this language as well, under its own words. */
  readIn?: string;
  /** That language is on its way. */
  translating?: boolean;
};

export const Message = memo(function Message(props: Props) {
  const { message: m, found, onHold, onReply } = props;
  const colors = useColors();
  const bubble = useRef<Box>(null);
  const hold =
    onHold &&
    (() => bubble.current?.measureInWindow((x, y, width, height) => onHold(m, { x, y, width, height })));
  const line =
    m.type === "note" ? (
      <NoteCard message={m} />
    ) : m.type === "call" ? (
      <CallLine message={m} />
    ) : m.type === "interactive" && m.content.kind === "call_permission_reply" ? (
      <CallPermissionLine message={m} />
    ) : (
      <SwipeRow onHold={hold} onReply={onReply && (() => onReply(m))}>
        <Said {...props} bubble={bubble} hold={hold} />
      </SwipeRow>
    );
  return found ? (
    <View
      style={{
        marginHorizontal: -8,
        paddingHorizontal: 8,
        paddingBottom: 8,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: fade(colors.primary, 0.16),
      }}
    >
      {line}
    </View>
  ) : (
    line
  );
});

const ROUND = 20;
const TIGHT = 6;
const GROUP_AVATAR = 30;

type SaidProps = Props & { bubble: RefObject<Box | null>; hold?: () => void };

function Said(props: SaidProps) {
  const { message: m, first, last, isGroup, myId, onRetry, bubble, hold } = props;
  const out = m.direction === "outbound";
  const ai = out && m.sender.kind === "ai_agent";
  const member = isGroup && !out;
  // A reply still on its way has no sender id yet; it's yours.
  const mine = out && (m.pending || (m.sender.kind === "user" && m.sender.id === myId));
  const name = member ? (m.sender.name ?? "Member") : out && !mine ? m.sender.name : null;
  return (
    <View
      style={{
        marginTop: first ? 14 : 3,
        alignItems: out ? "flex-end" : "flex-start",
        paddingLeft: member ? GROUP_AVATAR + 8 : 0,
      }}
    >
      {first && name ? <SenderName name={name} ai={ai} member={member} /> : null}
      {member && last ? (
        <View style={{ position: "absolute", left: 0, bottom: 22 }}>
          <Avatar name={m.sender.name ?? "?"} size={GROUP_AVATAR} />
        </View>
      ) : null}
      <View
        ref={bubble}
        collapsable={false}
        style={{
          maxWidth: "82%",
          marginBottom: m.reactions.length ? 17 : 0,
          opacity: props.held ? 0 : 1,
        }}
      >
        <Bubble {...props} />
      </View>
      {m.status === "failed" ? (
        <Failure message={m} onRetry={onRetry} />
      ) : last || m.starred ? (
        <Meta message={m} onHold={hold} />
      ) : null}
    </View>
  );
}

/** What was said, with the buttons under it and the reactions on its edge. As wide as what it's put in allows. */
export function Bubble({
  message: m,
  first,
  last,
  isGroup,
  them,
  onOpen,
  readIn,
  translating = false,
}: Pick<Props, "message" | "first" | "last" | "isGroup" | "them" | "onOpen" | "readIn" | "translating">) {
  const bubbles = useBubbles();
  const canvas = useCanvas();
  const out = m.direction === "outbound";
  const look = !out ? bubbles.theirs : m.sender.kind === "ai_agent" ? bubbles.ai : bubbles.ours;
  const bare = standsAlone(m);
  const buttons = buttonsOf(m);
  const ends = last && !buttons.length;
  const corners = out
    ? { borderTopRightRadius: first ? ROUND : TIGHT, borderBottomRightRadius: ends ? ROUND : TIGHT }
    : { borderTopLeftRadius: first ? ROUND : TIGHT, borderBottomLeftRadius: ends ? ROUND : TIGHT };
  return (
    <>
      <View
        style={{
          overflow: "hidden",
          borderRadius: ROUND,
          borderCurve: "continuous",
          ...corners,
          backgroundColor: bare ? "transparent" : look.background,
          opacity: m.pending ? 0.75 : 1,
        }}
      >
        <Advert message={m} colors={look} />
        {m.forwarded && !bare ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 14,
              paddingTop: 8,
              // Words bring their own room; a picture starts right here.
              paddingBottom: m.type === "image" || m.type === "video" ? 7 : 0,
            }}
          >
            <Forward size={12} color={look.quiet} />
            <Text size="caption" style={{ color: look.quiet, fontStyle: "italic" }}>
              Forwarded
            </Text>
          </View>
        ) : null}
        <Quote message={m} colors={look} them={isGroup ? null : them} />
        <MessageBody message={m} colors={look} onOpen={onOpen} />
        {readIn ? <Translation message={m} to={readIn} busy={translating} colors={look} /> : null}
      </View>
      {buttons.map((b, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: two buttons may say the same
          key={i}
          style={{
            marginTop: 3,
            paddingHorizontal: 14,
            paddingVertical: 9,
            borderRadius: TIGHT,
            borderCurve: "continuous",
            ...(i === buttons.length - 1
              ? { borderBottomLeftRadius: ROUND, borderBottomRightRadius: last ? ROUND : TIGHT }
              : {}),
            backgroundColor: bubbles.theirs.background,
          }}
        >
          <Text size="small" weight="medium" color="primary" align="center">
            {b}
          </Text>
        </View>
      ))}
      {m.reactions.length ? (
        <View
          style={{
            position: "absolute",
            bottom: -18,
            [out ? "right" : "left"]: 10,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: radius.full,
            borderWidth: 2,
            borderColor: canvas[1],
            backgroundColor: bubbles.theirs.background,
          }}
        >
          <Text size="caption">{m.reactions.map((r) => r.emoji).join(" ")}</Text>
        </View>
      ) : null}
    </>
  );
}

/** The same words in another language, under a line. */
function Translation({
  message: m,
  to,
  busy,
  colors,
}: {
  message: Msg;
  to: string;
  busy: boolean;
  colors: BubbleColors;
}) {
  const kept = keptIn(m, to);
  if (!kept?.text && !busy) return null;
  return (
    <View
      style={{
        gap: 2,
        marginHorizontal: 14,
        paddingTop: 7,
        paddingBottom: 10,
        borderTopWidth: 1,
        borderTopColor: "rgba(127, 127, 127, 0.28)",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Languages size={12} color={colors.quiet} />
        <Text size="tiny" weight="medium" style={{ color: colors.quiet }}>
          {kept?.text ? nameOf(to) : "Translating…"}
        </Text>
      </View>
      {kept?.text ? (
        <FormattedText
          text={kept.text}
          linkColor={colors.link}
          style={{ fontFamily: fonts.regular, fontSize: 16, lineHeight: 22, color: colors.text }}
        />
      ) : null}
    </View>
  );
}

function SenderName({ name, ai, member }: { name: string; ai: boolean; member: boolean }) {
  const colors = useColors();
  const [, own] = usePersonColors(name);
  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, marginBottom: 4 }}
    >
      {ai ? <Sparkles size={12} color={colors.aiForeground} /> : null}
      <Text
        size="caption"
        weight="medium"
        color={ai ? "aiForeground" : "mutedForeground"}
        style={member && { color: own }}
      >
        {ai ? `${name} · AI agent` : name}
      </Text>
    </View>
  );
}

const states: Record<string, [icon: typeof Check, words: string]> = {
  queued: [Clock, "Sending"],
  sending: [Clock, "Sending"],
  accepted: [Check, "Sent"],
  sent: [Check, "Sent"],
  delivered: [CheckCheck, "Delivered"],
  read: [CheckCheck, "Read"],
  played: [CheckCheck, "Played"],
};

/** When, and how far one of ours got. Once under a block. */
function Meta({ message: m, onHold }: { message: Msg; onHold?: () => void }) {
  const colors = useColors();
  const [Icon, words] = (m.direction === "outbound" ? states[m.status] : null) ?? [null, null];
  const seen = m.status === "read" || m.status === "played";
  return (
    <View
      accessible
      accessibilityLabel={[clockTime(m.sentAt), words?.toLowerCase(), m.starred ? "starred" : null]
        .filter(Boolean)
        .join(", ")}
      // Holding and pulling a message are for fingers; a screen reader offers the same from here.
      accessibilityActions={
        onHold ? [{ name: "options", label: "React, reply, forward and more" }] : undefined
      }
      onAccessibilityAction={() => onHold?.()}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4, paddingHorizontal: 12 }}
    >
      <Text size="tiny" color="mutedForeground">
        {[m.content.edited === true ? "Edited" : null, words, clockTime(m.sentAt)]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {m.starred ? <Star size={11} color={colors.mutedForeground} fill={colors.mutedForeground} /> : null}
      {Icon ? (
        <Icon size={13} color={seen ? colors.primary : colors.mutedForeground} strokeWidth={2.4} />
      ) : null}
    </View>
  );
}

function Failure({ message: m, onRetry }: { message: Msg; onRetry?: (m: Msg) => void }) {
  const colors = useColors();
  return (
    <View style={{ alignItems: "flex-end", gap: 6, maxWidth: "88%", marginTop: 5, paddingHorizontal: 4 }}>
      <View style={{ flexDirection: "row", gap: 5 }}>
        <CircleAlert size={14} color={colors.destructive} style={{ marginTop: 1 }} />
        <Text size="caption" color="destructive" style={{ flexShrink: 1 }}>
          {failureText(m)}
        </Text>
      </View>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => onRetry(m)}
          style={({ pressed }) => ({
            paddingHorizontal: 14,
            paddingVertical: 6,
            borderRadius: radius.full,
            backgroundColor: colors.dangerSoft,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Text size="caption" weight="semibold" color="destructive">
            Try again
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The ad or post the customer came from, on their first message. */
function Advert({ message: m, colors }: { message: Msg; colors: BubbleColors }) {
  const ad = (m.content.context as { adReferral?: Record<string, unknown> } | undefined)?.adReferral;
  if (!ad || m.direction !== "inbound") return null;
  const kind = str(ad.source_type) === "post" ? "a post" : "an ad";
  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingTop: 9 }}
    >
      <Megaphone size={13} color={colors.quiet} />
      <Text size="caption" numberOfLines={1} style={{ color: colors.quiet, flexShrink: 1 }}>
        From {kind}: {str(ad.headline) ?? str(ad.body) ?? "no title"}
      </Text>
    </View>
  );
}

/** The message this one answers. */
function Quote({
  message: m,
  colors,
  them,
}: {
  message: Msg;
  colors: BubbleColors;
  /** Null in a group, where Relay doesn't say whose it was. */
  them: string | null;
}) {
  if (!m.replyTo) return null;
  const who = m.replyTo.direction === "outbound" ? "You" : (m.replyTo.senderName ?? them);
  return (
    <View
      style={{
        margin: 5,
        marginBottom: -2,
        paddingLeft: 11,
        paddingRight: 12,
        paddingVertical: 7,
        borderRadius: 15,
        borderCurve: "continuous",
        backgroundColor: "rgba(127, 127, 127, 0.14)",
      }}
    >
      {who ? (
        <Text size="caption" weight="semibold" style={{ color: colors.text }}>
          {who}
        </Text>
      ) : null}
      <Text size="caption" numberOfLines={2} style={{ color: colors.quiet }}>
        {m.replyTo.text ?? kindWord(m.replyTo.type)}
      </Text>
    </View>
  );
}
