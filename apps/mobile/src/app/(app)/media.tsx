import { fileSize, listTime } from "@relay/core/inbox-format";
import type { MediaItem } from "@relay/core/inbox-types";
import { router, useLocalSearchParams } from "expo-router";
import { FileText, Images, Link2, type LucideIcon, MessageSquareText, Play } from "lucide-react-native";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { GalleryViewer } from "@/components/gallery-viewer";
import { Page } from "@/components/page";
import { PrivateImage } from "@/components/private-image";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { inRows } from "@/lib/by-month";
import { openFile } from "@/lib/files";
import { type MediaShow, useMedia } from "@/lib/media";
import { useColors } from "@/lib/theme";

const SHOWS: { show: MediaShow; label: string; icon: LucideIcon; empty: string }[] = [
  { show: "photos", label: "Photos", icon: Images, empty: "No photos or videos yet." },
  { show: "files", label: "Files", icon: FileText, empty: "No files yet, like a PDF." },
  { show: "links", label: "Links", icon: Link2, empty: "No links yet." },
];
const GAP = 2;

/** Everything sent in a chat, or in all chats of a customer: photos, files and links. */
export default function MediaScreen() {
  const { chat, contact, title } = useLocalSearchParams<{
    chat?: string;
    contact?: string;
    title?: string;
  }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [show, setShow] = useState<MediaShow>("photos");
  const list = useMedia({ chat, contact }, show);
  const items = useMemo(() => (list.data?.pages ?? []).flatMap((p) => p.items), [list.data]);
  const [open, setOpen] = useState<number | null>(null);
  const perRow = width > 600 ? 5 : 3;
  const rows = useMemo(() => inRows(items, show === "photos" ? perRow : 1), [items, show, perRow]);
  const side = (width - GAP * (perRow - 1)) / perRow;
  const about = SHOWS.find((s) => s.show === show) ?? SHOWS[0];
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  const inChat = (x: MediaItem) =>
    router.push({
      pathname: "/chat/[id]",
      params: { id: x.chatId, message: x.messageId, at: String(Date.now()) },
    });
  return (
    <Page title={title ?? "Photos and files"}>
      <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 10 }}>
        {SHOWS.map((s) => (
          <Chip key={s.show} label={s.label} selected={s.show === show} onPress={() => setShow(s.show)} />
        ))}
      </View>
      <FlatList
        key={show}
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 24 }}
        onEndReachedThreshold={0.8}
        onEndReached={more}
        renderItem={({ item: row }) =>
          "title" in row ? (
            <Text
              size="small"
              weight="semibold"
              accessibilityRole="header"
              style={{ paddingHorizontal: 18, paddingTop: 14, paddingBottom: 8 }}
            >
              {row.title}
            </Text>
          ) : show === "photos" ? (
            <View style={{ flexDirection: "row", gap: GAP, marginBottom: GAP }}>
              {row.items.map((x) => (
                <Tile key={x.id} item={x} side={side} onPress={() => setOpen(items.indexOf(x))} />
              ))}
            </View>
          ) : (
            row.items.map((x) => <Line key={x.id} item={x} onShowInChat={() => inChat(x)} />)
          )
        }
        ListFooterComponent={
          list.isFetchingNextPage ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 20 }} />
          ) : undefined
        }
        ListEmptyComponent={
          list.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
          ) : list.error ? (
            <View style={{ gap: 16, padding: 24 }}>
              <Text color="mutedForeground">{errorText(list.error)}</Text>
              <Button label="Try again" kind="outline" onPress={() => void list.refetch()} />
            </View>
          ) : about ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 34 }}>
              <about.icon size={34} color={colors.mutedForeground} />
              <Text align="center" color="mutedForeground">
                {about.empty}
              </Text>
            </View>
          ) : undefined
        }
      />
      {open === null ? null : (
        <GalleryViewer
          items={items}
          start={open}
          onClose={() => setOpen(null)}
          onEnd={more}
          onShowInChat={(x) => {
            setOpen(null);
            inChat(x);
          }}
        />
      )}
    </Page>
  );
}

function Tile({ item: x, side, onPress }: { item: MediaItem; side: number; onPress: () => void }) {
  const colors = useColors();
  const video = x.kind === "video";
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`${video ? "Video" : "Photo"}, ${listTime(x.at)}`}
      onPress={onPress}
      style={({ pressed }) => ({
        width: side,
        height: side,
        backgroundColor: colors.muted,
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed ? 0.8 : 1,
      })}
    >
      {!video || x.hasPreview ? (
        <PrivateImage
          path={`${x.url}?preview=1`}
          contentFit="cover"
          transition={120}
          style={{ position: "absolute", inset: 0 }}
        />
      ) : null}
      {video ? (
        <View style={{ padding: 9, borderRadius: 20, backgroundColor: "rgba(0, 0, 0, 0.5)" }}>
          <Play size={15} color="#ffffff" fill="#ffffff" />
        </View>
      ) : null}
    </Pressable>
  );
}

/** A file or a link: open it, or go to its place in the chat. */
function Line({ item: x, onShowInChat }: { item: MediaItem; onShowInChat: () => void }) {
  const colors = useColors();
  const [opening, setOpening] = useState(false);
  const link = x.kind === "link";
  const Icon = link ? Link2 : FileText;
  const name = link ? x.url.replace(/^https?:\/\/(www\.)?/, "") : (x.words ?? "File");
  const open = () => {
    if (link) return void Linking.openURL(x.url).catch(() => undefined);
    setOpening(true);
    openFile(x.url, name, x.mimeType ?? null)
      .catch((err) => Alert.alert("It can't be opened", errorText(err)))
      .finally(() => setOpening(false));
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingRight: 8 }}>
      <Pressable
        accessibilityRole={link ? "link" : "button"}
        accessibilityLabel={`${name}. ${listTime(x.at)}`}
        onPress={open}
        style={({ pressed }) => ({
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          paddingLeft: 18,
          paddingRight: 8,
          paddingVertical: 10,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 14,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.accent,
          }}
        >
          {opening ? (
            <ActivityIndicator size="small" color={colors.accentForeground} />
          ) : (
            <Icon size={20} color={colors.accentForeground} />
          )}
        </View>
        <View style={{ flex: 1, gap: 1 }}>
          <Text weight="medium" color={link ? "primary" : "foreground"} numberOfLines={link ? 1 : 2}>
            {name}
          </Text>
          {link && x.words ? (
            <Text size="small" numberOfLines={2}>
              {x.words}
            </Text>
          ) : null}
          <Text size="small" color="mutedForeground" numberOfLines={1}>
            {[x.ours ? "From your team" : "From them", listTime(x.at), link ? null : fileSize(x.sizeBytes)]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Show ${name} in the chat`}
        hitSlop={6}
        onPress={onShowInChat}
        style={({ pressed }) => ({ padding: 12, opacity: pressed ? 0.5 : 1 })}
      >
        <MessageSquareText size={20} color={colors.mutedForeground} />
      </Pressable>
    </View>
  );
}
