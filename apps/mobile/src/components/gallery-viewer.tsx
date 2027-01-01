import { clockTime, dayLabel } from "@relay/core/inbox-format";
import type { MediaItem } from "@relay/core/inbox-types";
import { MessageSquareText, Share, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { Alert, FlatList, Modal, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { openFile } from "@/lib/files";
import { Glass } from "./glass";
import { Video } from "./media-viewer";
import { PrivateImage } from "./private-image";
import { Text } from "./text";

const middle = { alignItems: "center", justifyContent: "center" } as const;

/** The photos and videos of a list, one at a time over the whole screen: swipe to the next. */
export function GalleryViewer({
  items,
  start,
  onClose,
  onShowInChat,
  onEnd,
}: {
  items: MediaItem[];
  /** The one that was pressed. */
  start: number;
  onClose: () => void;
  onShowInChat: (item: MediaItem) => void;
  /** Close to the last one that's here: get more. */
  onEnd: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [at, setAt] = useState(start);
  const list = useRef<FlatList<MediaItem>>(null);
  const item = items[at];
  const button = (label: string, Icon: typeof X, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress}>
      <Glass radius={23} interactive style={{ width: 46, height: 46, ...middle }}>
        <Icon size={21} color="#ffffff" />
      </Glass>
    </Pressable>
  );
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "#000000" }}>
        <FlatList
          ref={list}
          data={items}
          keyExtractor={(x) => x.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={start}
          getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
          windowSize={3}
          initialNumToRender={1}
          scrollEventThrottle={32}
          onScroll={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / width);
            if (next === at || next < 0 || next >= items.length) return;
            setAt(next);
            if (next >= items.length - 4) onEnd();
          }}
          renderItem={({ item: x, index }) => (
            <View style={{ width, height }}>
              {x.kind === "photo" ? (
                <PrivateImage
                  path={x.url}
                  contentFit="contain"
                  accessibilityLabel={x.words ?? "Photo"}
                  style={{ flex: 1 }}
                />
              ) : index === at ? (
                <Video path={x.url} />
              ) : x.hasPreview ? (
                <PrivateImage path={`${x.url}?preview=1`} contentFit="contain" style={{ flex: 1 }} />
              ) : null}
            </View>
          )}
        />
        {item ? (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              top: Math.max(insets.top, 12) + 4,
              left: 16,
              right: 16,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            {button("Show it in the chat", MessageSquareText, () => onShowInChat(item))}
            <View style={{ flexShrink: 1, alignItems: "center" }}>
              <Text size="small" weight="semibold" style={{ color: "#ffffff" }}>
                {dayLabel(item.at)}
              </Text>
              <Text size="caption" style={{ color: "rgba(255, 255, 255, 0.75)" }}>
                {`${clockTime(item.at)} · ${at + 1} of ${items.length}`}
              </Text>
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {button("Save or share", Share, () => {
                const ending = item.mimeType?.split("/")[1]?.replace("jpeg", "jpg") ?? "jpg";
                openFile(item.url, item.words ?? `${item.kind}.${ending}`, item.mimeType ?? null).catch(
                  (err) => Alert.alert("It can't be opened", errorText(err)),
                );
              })}
              {button("Close", X, onClose)}
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
