import { fileSize, kindWord } from "@relay/core/inbox-format";
import type { Attachment, Message } from "@relay/core/inbox-types";
import {
  Ban,
  CircleAlert,
  CircleHelp,
  Clock,
  FileText,
  type LucideIcon,
  MapPin,
  Paperclip,
  Play,
  ShoppingBag,
  User,
} from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Alert, Linking, Pressable, View } from "react-native";
import { errorText } from "@/lib/api";
import { onlyEmoji } from "@/lib/emoji";
import { openFile } from "@/lib/files";
import { str, unsupportedWords } from "@/lib/message-words";
import { type BubbleColors, fonts, radius } from "@/lib/theme";
import { FormattedText } from "./formatted-text";
import type { Shown } from "./media-viewer";
import { PrivateImage } from "./private-image";
import { Text } from "./text";
import { VoiceMessage } from "./voice-message";

/*
 * What's inside a bubble, by kind. The kinds and their wording follow the web's inbox/message-bubble.tsx; the
 * look is the phone's own.
 */

type Media = Record<string, unknown> | undefined;
const mediaOf = (m: Message) => m.content.media as Media;
const captionOf = (m: Message) => str(m.content.caption) ?? str(mediaOf(m)?.caption);
/** The stored file's address, once it's here. */
const fileOf = (m: Message) => (m.attachments[0]?.status === "stored" ? m.attachments[0].url : null);
type Header = { kind?: string; text?: string; attachmentId?: string | null } | null | undefined;

/** A picture or a few emoji stand by themselves, without a bubble around them. */
export function standsAlone(m: Message): boolean {
  if (m.content.deleted === true || m.replyTo) return false;
  if (m.type === "text") return onlyEmoji(str(m.content.text) ?? "");
  if (m.type === "sticker") return !!fileOf(m);
  return (m.type === "image" || (m.type === "video" && !!m.attachments[0]?.hasPreview)) && fileOf(m)
    ? !captionOf(m)
    : false;
}

/** The buttons under a message we sent, as the customer sees them. */
export function buttonsOf(m: Message): string[] {
  const c = m.content;
  if (m.type === "template")
    return ((c.buttons as { text?: string }[] | undefined) ?? []).map((b) => b.text ?? "").filter(Boolean);
  if (m.type !== "interactive") return [];
  switch (c.kind) {
    case "cta_url":
      return [(c.button as { text?: string } | undefined)?.text ?? "Open"];
    case "call_permission_request":
      return ["May we call you?"];
    case "location_request":
      return ["Send location"];
    case "list":
      return [str(c.buttonText) ?? "Choose"];
    case "buttons":
      return ((c.options as { title: string }[] | undefined) ?? []).map((o) => o.title);
    default:
      return [];
  }
}

/** A document: pressing it fetches it and shows it in the phone's own viewer. */
function Document({
  name,
  path,
  file,
  card,
}: {
  name: string;
  path: string;
  file: Attachment;
  card: (icon: LucideIcon, title: string, detail?: string | null) => ReactNode;
}) {
  const [opening, setOpening] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}`}
      disabled={opening}
      onPress={() => {
        setOpening(true);
        openFile(path, name, file.mimeType)
          .catch((err) => Alert.alert("It can't be opened", errorText(err)))
          .finally(() => setOpening(false));
      }}
    >
      {card(FileText, name, opening ? "Opening…" : fileSize(file.sizeBytes) || "Press to open")}
    </Pressable>
  );
}

const PHOTO = 248;

/** A picture at its own shape, between a wide and a tall one. */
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
  const shape = width && height ? Math.min(1.7, Math.max(0.72, width / height)) : 1;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <PrivateImage
        path={path}
        contentFit="cover"
        transition={150}
        style={{ width: PHOTO, aspectRatio: shape, backgroundColor: "rgba(127, 127, 127, 0.18)" }}
      />
      {children}
    </Pressable>
  );
}

export function MessageBody({
  message: m,
  colors,
  onOpen,
}: {
  message: Message;
  colors: BubbleColors;
  onOpen: (shown: Shown) => void;
}) {
  const c = m.content;
  const media = mediaOf(m);
  const file = m.attachments[0];
  const ready = fileOf(m);
  const caption = captionOf(m);

  const words = (text: string) => (
    <FormattedText
      text={text}
      linkColor={colors.link}
      style={{
        fontFamily: fonts.regular,
        fontSize: 16,
        lineHeight: 22,
        letterSpacing: -0.1,
        color: colors.text,
      }}
    />
  );
  const quiet = (text: string) => (
    <Text size="caption" style={{ color: colors.quiet }}>
      {text}
    </Text>
  );
  const padded = (children: ReactNode) => (
    <View style={{ paddingHorizontal: 14, paddingVertical: 9, gap: 4 }}>{children}</View>
  );
  /** A sign in a round tile, a title and what's under it. */
  const card = (Icon: LucideIcon, title: string, detail?: string | null, extra?: ReactNode) =>
    padded(
      <View style={{ flexDirection: "row", gap: 11, paddingVertical: 2 }}>
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "rgba(127, 127, 127, 0.2)",
          }}
        >
          <Icon size={18} color={colors.text} />
        </View>
        <View style={{ flexShrink: 1, justifyContent: "center", gap: 1, minHeight: 38 }}>
          <Text size="small" weight="medium" style={{ color: colors.text }}>
            {title}
          </Text>
          {detail ? (
            <Text size="caption" selectable style={{ color: colors.quiet }}>
              {detail}
            </Text>
          ) : null}
          {extra}
        </View>
      </View>,
    );
  const withCaption = (top: ReactNode) => (
    <>
      {top}
      {caption ? padded(words(caption)) : null}
    </>
  );
  /** As wide as the picture, whatever is written under it. */
  const withPicture = (picture: ReactNode) => <View style={{ width: PHOTO }}>{withCaption(picture)}</View>;

  if (c.deleted === true) return card(Ban, "This message was deleted");

  /** A file that isn't here: still coming, failed, or sent by an app that didn't leave a copy. */
  const missing = (what: string) =>
    withCaption(
      c.notStored === true
        ? card(Paperclip, str(media?.fileName) ?? what, "Sent by an app")
        : file?.status === "failed"
          ? card(CircleAlert, what, "It couldn't be downloaded")
          : card(Clock, what, "On its way…"),
    );

  /** Something we sent as a card: a picture, a title, the words and small print. */
  const sent = (body: string | null, small: string | null) => {
    const header = c.header as Header;
    const broadcast = str(c.broadcastName);
    const picture = header?.kind === "image" ? header.attachmentId : null;
    return (
      <View style={picture ? { width: PHOTO } : null}>
        {picture ? <Photo path={`/api/attachments/${picture}`} label="Photo" /> : null}
        {padded(
          <>
            {broadcast ? quiet(`${c.test ? "Test" : "Broadcast"} · ${broadcast}`) : null}
            {header?.kind === "text" && header.text ? (
              <Text weight="semibold" style={{ color: colors.text }}>
                {header.text}
              </Text>
            ) : null}
            {body ? words(body) : null}
            {small ? quiet(small) : null}
          </>,
        )}
      </View>
    );
  };

  switch (m.type) {
    case "text": {
      const text = str(c.text) ?? "";
      if (standsAlone(m)) return <Text style={{ fontSize: 46, lineHeight: 56 }}>{text.trim()}</Text>;
      return padded(words(text));
    }
    case "email":
      return padded(
        <>
          <Text weight="semibold" style={{ color: colors.text }}>
            {str(c.subject) ?? (m.pending ? "Your reply" : "(no subject)")}
          </Text>
          {words(str(c.text) ?? "")}
          {m.attachments
            .filter((a) => a.fileName)
            .map((a) => (
              <View key={a.id} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 }}>
                <Paperclip size={14} color={colors.quiet} />
                {quiet([a.fileName, fileSize(a.sizeBytes)].filter(Boolean).join(" · "))}
              </View>
            ))}
        </>,
      );
    case "image":
    case "sticker":
      if (!ready) return missing(kindWord(m.type));
      return withPicture(
        <Photo
          // The chat shows a small preview; pressing it opens the full photo.
          path={m.type === "image" ? `${ready}?preview=1` : ready}
          width={file?.width}
          height={file?.height}
          label={caption ? `${kindWord(m.type)}: ${caption}` : kindWord(m.type)}
          onPress={() => onOpen({ kind: "photo", path: ready })}
        />,
      );
    case "video":
      if (!ready) return missing("Video");
      if (!file?.hasPreview)
        return withCaption(
          <Pressable accessibilityRole="button" onPress={() => onOpen({ kind: "video", path: ready })}>
            {card(Play, "Video", "Press to play")}
          </Pressable>,
        );
      return withPicture(
        <Photo
          path={`${ready}?preview=1`}
          width={file.width}
          height={file.height}
          label="Play the video"
          onPress={() => onOpen({ kind: "video", path: ready })}
        >
          <View
            pointerEvents="none"
            style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}
          >
            <View style={{ padding: 15, borderRadius: radius.full, backgroundColor: "rgba(0, 0, 0, 0.5)" }}>
              <Play size={22} color="#ffffff" fill="#ffffff" />
            </View>
          </View>
        </Photo>,
      );
    case "audio": {
      const voice = c.voice !== false;
      if (!ready) return missing(voice ? "Voice message" : "Audio file");
      const said = str(c.transcript);
      const name = voice ? "Voice message" : (str(media?.fileName) ?? file?.fileName ?? "Audio file");
      return padded(
        <>
          <VoiceMessage
            id={m.id}
            path={ready}
            label={name}
            seconds={typeof c.transcriptSeconds === "number" ? c.transcriptSeconds : null}
            colors={colors}
          />
          {said ? <View style={{ paddingTop: 2 }}>{words(`“${said}”`)}</View> : null}
        </>,
      );
    }
    case "document": {
      if (c.notStored === true) return missing("Document");
      const name = str(media?.fileName) ?? file?.fileName ?? "Document";
      if (!ready || !file) return missing(name);
      return withCaption(<Document name={name} path={ready} file={file} card={card} />);
    }
    case "location": {
      const place = `${Number(c.latitude) || 0},${Number(c.longitude) || 0}`;
      const map = str(c.url) ?? `https://www.google.com/maps/search/?api=1&query=${place}`;
      return (
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Opens the map"
          onPress={() => void Linking.openURL(map).catch(() => undefined)}
        >
          {card(MapPin, str(c.name) ?? "Location", str(c.address) ?? "Open the map")}
        </Pressable>
      );
    }
    case "contacts": {
      const people =
        (c.contacts as { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[] | undefined) ??
        [];
      return people.map((p, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: people on a card have no id
          key={i}
        >
          {card(
            User,
            p.name?.formatted_name ?? "Contact",
            (p.phones ?? [])
              .map((x) => x.phone)
              .filter(Boolean)
              .join("\n"),
          )}
        </View>
      ));
    }
    case "template":
      return sent(str(c.body), str(c.footer));
    case "interactive": {
      if (c.kind === "carousel") {
        const cards = (c.cards as { body?: string }[] | undefined) ?? [];
        const shown = cards.map((x) => (x.body ?? "").split("\n")[0] ?? "").filter(Boolean);
        return sent(str(c.body), shown.join("\n"));
      }
      if (c.kind === "list") {
        const options = (c.options as { title: string }[] | undefined) ?? [];
        return sent(str(c.body), options.map((o) => o.title).join(" · "));
      }
      if (buttonsOf(m).length) return sent(str(c.body), str(c.footer));
      return padded(words(str(c.title) ?? str(c.text) ?? str(c.name) ?? "Tapped a reply"));
    }
    case "button":
      return padded(words(str(c.title) ?? str(c.text) ?? str(c.name) ?? "Tapped a reply"));
    case "order": {
      const items = ((c.items as unknown[] | undefined) ?? []).length;
      return card(ShoppingBag, "Order", `${items} ${items === 1 ? "item" : "items"}`);
    }
    default:
      return card(CircleHelp, unsupportedWords(m), "Open WhatsApp on the phone to see it.");
  }
}
