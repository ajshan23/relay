import { clockTime, failureText, fileSize, kindWord } from "@relay/core/inbox-format";
import type { Message as Msg } from "@relay/core/inbox-types";
import {
  Ban,
  Check,
  CheckCheck,
  CircleAlert,
  Clock,
  FileText,
  Hand,
  Image as ImageIcon,
  Lock,
  type LucideIcon,
  MapPin,
  Megaphone,
  Mic,
  Paperclip,
  Phone,
  PhoneMissed,
  Play,
  Sparkles,
  Tag as TagIcon,
  User,
} from "lucide-react-native";
import { memo, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";
import {
  callPermissionWords,
  callWords,
  handoffOf,
  minutes,
  noteText,
  str,
  unsupportedWords,
} from "@/lib/message-words";
import { fonts, radius, useBubbles, useColors } from "@/lib/theme";
import { FormattedText } from "./formatted-text";
import { PrivateImage } from "./private-image";
import { Text } from "./text";

/*
 * One message in a chat. The kinds and their wording follow the web's inbox/message-bubble.tsx. Notes, calls
 * and hand-overs are lines across the chat; everything else is a bubble on its sender's side.
 */

type Props = {
  message: Msg;
  first: boolean;
  last: boolean;
  isGroup: boolean;
  onOpenPhoto: (path: string) => void;
  /** Given while sending again could work. */
  onRetry?: (m: Msg) => void;
};

export const Message = memo(function Message(props: Props) {
  const m = props.message;
  if (m.type === "note") return <NoteLine message={m} />;
  if (m.type === "call") {
    const { label, missed } = callWords(m);
    return <EventLine message={m} label={label} icon={missed ? PhoneMissed : Phone} bad={missed} />;
  }
  if (m.type === "interactive" && m.content.kind === "call_permission_reply")
    return (
      <EventLine
        message={m}
        label={callPermissionWords(m)}
        icon={Phone}
        bad={m.content.response !== "accept"}
      />
    );
  return <Bubble {...props} />;
});

/** A small line in the middle: a call, or the answer to "May we call you?". */
function EventLine({
  message: m,
  label,
  icon: Icon,
  bad,
}: {
  message: Msg;
  label: string;
  icon: LucideIcon;
  bad: boolean;
}) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "center",
        maxWidth: "90%",
        gap: 7,
        marginVertical: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: radius.full,
        backgroundColor: colors.muted,
      }}
    >
      <Icon size={14} color={bad ? colors.destructive : colors.mutedForeground} />
      <Text size="small" color={bad ? "destructive" : "foreground"} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Text size="tiny" color="mutedForeground">
        {clockTime(m.sentAt)}
      </Text>
    </View>
  );
}

/** For the team only: a note, or why the AI agent handed the chat over. */
function NoteLine({ message: m }: { message: Msg }) {
  const colors = useColors();
  const handoff = handoffOf(m);
  const name = m.sender.name ?? (m.senderType === "bot" ? "Automation" : "Teammate");
  const reason = handoff?.reason
    ? `: ${handoff.reason.charAt(0).toLowerCase()}${handoff.reason.slice(1)}`
    : "";
  const title = handoff ? `${name} handed this ${handoff.call ? "call" : "chat"} to the team${reason}` : name;
  const text = handoff ? handoff.summary : noteText(m);
  const Icon = handoff ? Hand : Lock;
  return (
    <View
      style={{
        marginVertical: 6,
        paddingHorizontal: 12,
        paddingVertical: 9,
        gap: 4,
        borderRadius: radius.lg,
        backgroundColor: colors.warningSoft,
      }}
    >
      <View style={{ flexDirection: "row", gap: 7 }}>
        <Icon size={14} color={colors.warning} style={{ marginTop: 3 }} />
        <Text size="small" weight="medium" color="warning" style={{ flex: 1 }}>
          {title}
        </Text>
        <Text size="tiny" color="warning">
          {clockTime(m.sentAt)}
        </Text>
      </View>
      {text ? (
        <Text size="small" selectable>
          {text}
        </Text>
      ) : null}
      <Text size="tiny" color="mutedForeground">
        Only your team sees this
      </Text>
    </View>
  );
}

/** Group members' names get a steady colour each, so a busy group is easy to follow. */
const memberColours = ["#1f7aec", "#06a88e", "#d97706", "#e11d74", "#7c3aed", "#0891b2"];
function memberColour(key: string) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return memberColours[h % memberColours.length];
}

function Bubble({ message: m, first, last, isGroup, onOpenPhoto, onRetry }: Props) {
  const colors = useColors();
  const bubbles = useBubbles();
  const out = m.direction === "outbound";
  const failed = m.status === "failed";
  const ai = out && m.sender.kind === "ai_agent";
  const name = out ? m.sender.name : isGroup ? (m.sender.name ?? "Member") : null;
  return (
    <View style={{ marginTop: first ? 8 : 2, alignItems: out ? "flex-end" : "flex-start" }}>
      {first && name ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 4,
            marginBottom: 2,
          }}
        >
          {ai ? <Sparkles size={12} color={colors.aiForeground} /> : null}
          <Text
            size="tiny"
            weight="medium"
            color={ai ? "aiForeground" : "mutedForeground"}
            style={!out && { color: memberColour(m.sender.id ?? name) }}
          >
            {ai ? `${name} · AI agent` : name}
          </Text>
        </View>
      ) : null}
      <View
        style={{
          maxWidth: "84%",
          minWidth: 76,
          paddingHorizontal: 10,
          paddingTop: 7,
          paddingBottom: 6,
          borderRadius: 12,
          borderBottomRightRadius: out && last ? 3 : 12,
          borderBottomLeftRadius: !out && last ? 3 : 12,
          borderWidth: out ? 0 : 1,
          borderColor: colors.border,
          backgroundColor: out ? bubbles.outgoing : bubbles.incoming,
          opacity: m.pending ? 0.8 : 1,
        }}
      >
        <Advert message={m} />
        <Quote message={m} />
        <Content message={m} onOpenPhoto={onOpenPhoto} />
        {m.reactions.length ? (
          <Text size="small" style={{ marginTop: 2 }}>
            {m.reactions.map((r) => r.emoji).join(" ")}
          </Text>
        ) : null}
      </View>
      {failed ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", maxWidth: "90%" }}>
          <Text size="tiny" color="destructive" style={{ paddingVertical: 4 }}>
            {failureText(m)}
          </Text>
          {onRetry ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => onRetry(m)}
              style={{ paddingLeft: 8, paddingVertical: 4 }}
            >
              <Text size="tiny" weight="semibold" color="destructive">
                Try again
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const tickWords: Partial<Record<Msg["status"], string>> = {
  queued: "sending",
  sending: "sending",
  delivered: "delivered",
  read: "read",
  played: "played",
  failed: "not sent",
};

/** The time, and how far an outgoing message got. */
function Meta({ message: m }: { message: Msg }) {
  const colors = useColors();
  const bubbles = useBubbles();
  const out = m.direction === "outbound";
  const seen = m.status === "read" || m.status === "played";
  const Icon =
    m.status === "failed"
      ? CircleAlert
      : m.status === "queued" || m.status === "sending"
        ? Clock
        : seen || m.status === "delivered"
          ? CheckCheck
          : Check;
  return (
    <View
      accessible
      accessibilityLabel={`${clockTime(m.sentAt)}${out ? `, ${tickWords[m.status] ?? "sent"}` : ""}`}
      style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: 3 }}
    >
      {m.content.edited === true ? <MetaText label="Edited" /> : null}
      <MetaText label={clockTime(m.sentAt)} />
      {out ? (
        <Icon
          size={14}
          color={m.status === "failed" ? colors.destructive : seen ? bubbles.read : bubbles.delivered}
        />
      ) : null}
    </View>
  );
}

function MetaText({ label }: { label: string }) {
  const bubbles = useBubbles();
  return (
    <Text size="tiny" style={{ color: bubbles.textSecondary, fontSize: 11, lineHeight: 15 }}>
      {label}
    </Text>
  );
}

function useWords() {
  const bubbles = useBubbles();
  return { fontFamily: fonts.regular, fontSize: 16, lineHeight: 22, color: bubbles.textPrimary } as const;
}

/** Text with the time at the end of its last line, when there's room. */
function Words({ message: m, text }: { message: Msg; text: string }) {
  const words = useWords();
  // Room for the time after the last word, in spaces of its own size (a digit is a little over two wide), so
  // it never covers a letter and grows with the phone's text size.
  const meta = `${m.content.edited === true ? "Edited " : ""}${clockTime(m.sentAt)}`;
  const room = Math.ceil(meta.length * 2.3) + (m.direction === "outbound" ? 9 : 3);
  return (
    <View>
      <FormattedText text={text} style={words} linkColor="#1f7aec">
        <Text style={{ fontSize: 11 }}>{"\u00A0".repeat(room)}</Text>
      </FormattedText>
      <View style={{ position: "absolute", right: 0, bottom: 0 }}>
        <Meta message={m} />
      </View>
    </View>
  );
}

/** A sign and a few words, for what can't be shown itself. */
function Labelled({
  icon: Icon,
  label,
  detail,
}: {
  icon: LucideIcon;
  label: string;
  detail?: string | null;
}) {
  const bubbles = useBubbles();
  const words = useWords();
  return (
    <View style={{ flexDirection: "row", gap: 9, paddingVertical: 2 }}>
      <View style={{ width: 20, marginTop: 1 }}>
        <Icon size={20} color={bubbles.textSecondary} />
      </View>
      <View style={{ flexShrink: 1 }}>
        <Text style={words}>{label}</Text>
        {detail ? (
          <Text size="small" selectable style={{ color: bubbles.textSecondary }}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The ad or post the customer came from, on their first message. */
function Advert({ message: m }: { message: Msg }) {
  const bubbles = useBubbles();
  const ad = (m.content.context as { adReferral?: Record<string, unknown> } | undefined)?.adReferral;
  if (!ad || m.direction !== "inbound") return null;
  const kind = str(ad.source_type) === "post" ? "a post" : "an ad";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingBottom: 4 }}>
      <Megaphone size={12} color={bubbles.textSecondary} />
      <Text size="tiny" numberOfLines={1} style={{ color: bubbles.textSecondary, flexShrink: 1 }}>
        From {kind}: {str(ad.headline) ?? str(ad.body) ?? "no title"}
      </Text>
    </View>
  );
}

/** The message this one answers. */
function Quote({ message: m }: { message: Msg }) {
  const bubbles = useBubbles();
  const colors = useColors();
  if (!m.replyTo) return null;
  return (
    <View
      style={{
        marginBottom: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: radius.md,
        backgroundColor: "rgba(127, 127, 127, 0.14)",
      }}
    >
      <Text size="tiny" weight="medium" style={{ color: colors.good }}>
        {m.replyTo.direction === "outbound" ? "You" : (m.replyTo.senderName ?? "Customer")}
      </Text>
      <Text size="small" numberOfLines={2} style={{ color: bubbles.textSecondary }}>
        {m.replyTo.text ?? kindWord(m.replyTo.type)}
      </Text>
    </View>
  );
}

const PHOTO = 236;

/** A photo at its own shape, between a wide and a tall one. */
function Photo({
  path,
  width,
  height,
  label,
  onPress,
  children,
}: {
  path: string;
  width?: number | null;
  height?: number | null;
  label: string;
  onPress?: () => void;
  children?: ReactNode;
}) {
  const colors = useColors();
  const shape = width && height ? Math.min(1.8, Math.max(0.7, width / height)) : 1;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      disabled={!onPress}
      onPress={onPress}
      style={{ marginHorizontal: -5, marginTop: -2, marginBottom: 5 }}
    >
      <PrivateImage
        path={path}
        contentFit="cover"
        transition={120}
        style={{ width: PHOTO, aspectRatio: shape, borderRadius: 9, backgroundColor: colors.muted }}
      />
      {children}
    </Pressable>
  );
}

function Content({ message: m, onOpenPhoto }: { message: Msg; onOpenPhoto: (path: string) => void }) {
  const bubbles = useBubbles();
  const words = useWords();
  const c = m.content;
  const media = c.media as Record<string, unknown> | undefined;
  const file = m.attachments[0];
  const ready = file?.status === "stored" ? file.url : null;
  const caption = str(c.caption) ?? str(media?.caption);
  /** What comes under anything that isn't text: the caption with the time in it, or just the time. */
  const end = caption ? <Words message={m} text={caption} /> : <Meta message={m} />;

  if (c.deleted === true)
    return (
      <>
        <Labelled icon={Ban} label="This message was deleted" />
        <Meta message={m} />
      </>
    );

  /** A file that isn't here: still coming, failed, or sent by an app that didn't leave a copy. */
  const missing = (what: string) => (
    <>
      <Labelled
        icon={c.notStored === true ? Paperclip : file?.status === "failed" ? CircleAlert : Clock}
        label={
          c.notStored === true
            ? `${str(media?.fileName) ?? what} sent by an app`
            : file?.status === "failed"
              ? `${what} couldn't be downloaded`
              : `Getting the ${what.toLowerCase()}…`
        }
      />
      {end}
    </>
  );

  /** Something the team or an automation sent with buttons under it, as the customer sees it. */
  const card = (body: string | null, footer: string | null, buttons: string[], photo?: string | null) => (
    <>
      {photo ? <Photo path={`/api/attachments/${photo}`} label="Photo" /> : null}
      {str(c.broadcastName) ? (
        <Text size="tiny" style={{ color: bubbles.textSecondary }}>
          {c.test ? "Test" : "Broadcast"} · {str(c.broadcastName)}
        </Text>
      ) : null}
      {body ? <FormattedText text={body} style={words} linkColor="#1f7aec" /> : null}
      {footer ? (
        <Text size="small" style={{ color: bubbles.textSecondary }}>
          {footer}
        </Text>
      ) : null}
      <Meta message={m} />
      {buttons.map((b, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: two buttons may say the same
          key={i}
          style={{
            marginTop: 5,
            paddingTop: 6,
            borderTopWidth: 1,
            borderTopColor: "rgba(127, 127, 127, 0.25)",
          }}
        >
          <Text size="small" weight="medium" align="center" style={{ color: bubbles.textPrimary }}>
            {b}
          </Text>
        </View>
      ))}
    </>
  );
  const header = c.header as
    | { kind?: string; text?: string; attachmentId?: string | null }
    | null
    | undefined;
  const photo = header?.kind === "image" ? header.attachmentId : null;

  switch (m.type) {
    case "text":
      return <Words message={m} text={str(c.text) ?? ""} />;
    case "email":
      return (
        <>
          <Text weight="semibold" style={{ color: bubbles.textPrimary }}>
            {str(c.subject) ?? (m.pending ? "Your reply" : "(no subject)")}
          </Text>
          <FormattedText text={str(c.text) ?? ""} style={words} linkColor="#1f7aec" />
          {m.attachments
            .filter((a) => a.fileName)
            .map((a) => (
              <Labelled
                key={a.id}
                icon={Paperclip}
                label={a.fileName ?? "File"}
                detail={fileSize(a.sizeBytes)}
              />
            ))}
          <Meta message={m} />
        </>
      );
    case "image":
    case "sticker":
      if (!ready) return missing(kindWord(m.type));
      return (
        <>
          <Photo
            // The chat shows a small preview; pressing it opens the full photo.
            path={m.type === "image" ? `${ready}?preview=1` : ready}
            width={file?.width}
            height={file?.height}
            label={caption ? `${kindWord(m.type)}: ${caption}` : kindWord(m.type)}
            onPress={() => onOpenPhoto(ready)}
          />
          {end}
        </>
      );
    case "video":
      if (!ready) return missing("Video");
      return (
        <>
          {file?.hasPreview ? (
            <Photo path={`${ready}?preview=1`} width={file.width} height={file.height} label="Video">
              <View
                pointerEvents="none"
                style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}
              >
                <View style={{ padding: 13, borderRadius: 30, backgroundColor: "rgba(0, 0, 0, 0.5)" }}>
                  <Play size={22} color="#ffffff" fill="#ffffff" />
                </View>
              </View>
            </Photo>
          ) : (
            <Labelled icon={Play} label="Video" />
          )}
          <OnTheWebsite what="Play it" />
          {end}
        </>
      );
    case "audio": {
      const voice = c.voice !== false;
      if (!ready) return missing(voice ? "Voice message" : "Audio file");
      const seconds = typeof c.transcriptSeconds === "number" ? c.transcriptSeconds : null;
      const name = voice ? "Voice message" : (str(media?.fileName) ?? file?.fileName ?? "Audio file");
      return (
        <>
          <Labelled
            icon={Mic}
            label={seconds === null ? name : `${name} · ${minutes(seconds)}`}
            detail={str(c.transcript)}
          />
          <OnTheWebsite what="Listen to it" />
          <Meta message={m} />
        </>
      );
    }
    case "document":
      if (c.notStored === true) return missing("Document");
      return (
        <>
          <Labelled
            icon={FileText}
            label={str(media?.fileName) ?? file?.fileName ?? "Document"}
            detail={fileSize(file?.sizeBytes)}
          />
          <OnTheWebsite what="Open it" />
          {end}
        </>
      );
    case "location": {
      const place = `${Number(c.latitude) || 0},${Number(c.longitude) || 0}`;
      const map = str(c.url) ?? `https://www.google.com/maps/search/?api=1&query=${place}`;
      return (
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Opens the map"
          onPress={() => void Linking.openURL(map).catch(() => undefined)}
        >
          <Labelled
            icon={MapPin}
            label={str(c.name) ?? "Location"}
            detail={str(c.address) ?? "Open the map"}
          />
          <Meta message={m} />
        </Pressable>
      );
    }
    case "contacts": {
      const people =
        (c.contacts as { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[] | undefined) ??
        [];
      return (
        <>
          {people.map((p, i) => (
            <Labelled
              // biome-ignore lint/suspicious/noArrayIndexKey: people on a card have no id
              key={i}
              icon={User}
              label={p.name?.formatted_name ?? "Contact"}
              detail={(p.phones ?? [])
                .map((x) => x.phone)
                .filter(Boolean)
                .join("\n")}
            />
          ))}
          <Meta message={m} />
        </>
      );
    }
    case "template": {
      const buttons = (c.buttons as { text?: string }[] | undefined) ?? [];
      const title = header?.kind === "text" && header.text ? `*${header.text}*\n` : "";
      return card(
        title + (str(c.body) ?? ""),
        str(c.footer),
        buttons.map((b) => b.text ?? "").filter(Boolean),
        photo,
      );
    }
    case "interactive": {
      const options = ((c.options as { title: string }[] | undefined) ?? []).map((o) => o.title);
      if (c.kind === "cta_url")
        return card(
          str(c.body),
          str(c.footer),
          [(c.button as { text?: string } | undefined)?.text ?? "Open"],
          photo,
        );
      if (c.kind === "call_permission_request") return card(str(c.body), null, ["May we call you?"]);
      if (c.kind === "location_request") return card(str(c.body), null, ["📍 Send location"]);
      if (c.kind === "list")
        return card(str(c.body), options.join(" · "), [`☰ ${str(c.buttonText) ?? "Choose"}`], photo);
      if (c.kind === "buttons") return card(str(c.body), str(c.footer), options, photo);
      if (c.kind === "carousel") {
        const cards = (c.cards as { body?: string }[] | undefined) ?? [];
        return card(str(c.body), null, cards.map((x) => (x.body ?? "").split("\n")[0] ?? "").filter(Boolean));
      }
      return <Words message={m} text={str(c.title) ?? str(c.text) ?? str(c.name) ?? "Tapped a reply"} />;
    }
    case "button":
      return <Words message={m} text={str(c.title) ?? str(c.text) ?? str(c.name) ?? "Tapped a reply"} />;
    case "order": {
      const items = ((c.items as unknown[] | undefined) ?? []).length;
      return (
        <>
          <Labelled icon={TagIcon} label={`Order · ${items} ${items === 1 ? "item" : "items"}`} />
          <Meta message={m} />
        </>
      );
    }
    default:
      return (
        <>
          <Labelled
            icon={ImageIcon}
            label={unsupportedWords(m)}
            detail="Open WhatsApp on the phone to see it."
          />
          <Meta message={m} />
        </>
      );
  }
}

/** What the app can't do with a file yet (docs/mobile-app.md, step 3). */
function OnTheWebsite({ what }: { what: string }) {
  const bubbles = useBubbles();
  return (
    <Text size="tiny" style={{ color: bubbles.textSecondary, paddingBottom: 2 }}>
      {what} on the Relay website for now
    </Text>
  );
}
