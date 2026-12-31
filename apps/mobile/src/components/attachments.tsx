import type { Upload } from "@relay/core/inbox-types";
import { Image } from "expo-image";
import { FileText, RotateCw, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { errorText } from "@/lib/api";
import { type Picked, uploadFile } from "@/lib/files";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

export type Attached = {
  key: string;
  file: Picked;
  /** How much has gone up, 0 to 1. */
  part: number;
  upload: Upload | null;
  error: string | null;
};

/** Files on their way into a reply. They go up as soon as they're picked, so sending is quick. */
export function useAttachments(chatId: string) {
  const [items, setItems] = useState<Attached[]>([]);
  const stops = useRef(new Map<string, AbortController>());
  const change = (key: string, part: Partial<Attached>) =>
    setItems((all) => all.map((x) => (x.key === key ? { ...x, ...part } : x)));

  function start(key: string, file: Picked) {
    const stop = new AbortController();
    stops.current.set(key, stop);
    uploadFile(chatId, file, {
      signal: stop.signal,
      onProgress: (part) => change(key, { part }),
    }).then(
      (upload) => change(key, { upload, part: 1 }),
      (err) => !stop.signal.aborted && change(key, { error: errorText(err) }),
    );
  }
  return {
    items,
    add(files: Picked[]) {
      const added = files.map((file, i) => ({
        key: `${Date.now()}-${i}`,
        file,
        part: 0,
        upload: null,
        error: null,
      }));
      setItems((all) => [...all, ...added]);
      for (const a of added) start(a.key, a.file);
    },
    retry(item: Attached) {
      change(item.key, { error: null, part: 0 });
      start(item.key, item.file);
    },
    remove(key: string) {
      stops.current.get(key)?.abort();
      setItems((all) => all.filter((x) => x.key !== key));
    },
    clear: () => setItems([]),
    /** Puts back what couldn't be sent. */
    restore: (back: Attached[]) => setItems((all) => [...back, ...all]),
  };
}

const SIZE = 72;

/** What will go with the reply: small pictures and files, each with its progress and a way to take it out. */
export function AttachmentTray({
  items,
  onRetry,
  onRemove,
}: {
  items: Attached[];
  onRetry: (item: Attached) => void;
  onRemove: (key: string) => void;
}) {
  const colors = useColors();
  if (!items.length) return null;
  const broken = items.find((x) => x.error);
  return (
    <View style={{ gap: 6, paddingTop: 10 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 10, paddingHorizontal: 12, paddingTop: 4 }}
      >
        {items.map((item) => (
          <View key={item.key}>
            <Pressable
              accessibilityRole={item.error ? "button" : undefined}
              accessibilityLabel={item.error ? `${item.file.name} didn't upload. Try again` : item.file.name}
              disabled={!item.error}
              onPress={() => onRetry(item)}
              style={{
                width: item.file.mimeType.startsWith("image/") ? SIZE : 168,
                height: SIZE,
                borderRadius: radius.md,
                borderCurve: "continuous",
                overflow: "hidden",
                backgroundColor: colors.muted,
              }}
            >
              {item.file.mimeType.startsWith("image/") ? (
                <Image
                  source={{ uri: item.file.uri }}
                  contentFit="cover"
                  style={{ width: SIZE, height: SIZE }}
                />
              ) : (
                <View
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 12,
                  }}
                >
                  <FileText size={20} color={colors.foreground} />
                  <Text size="caption" weight="medium" numberOfLines={2} style={{ flex: 1 }}>
                    {item.file.name}
                  </Text>
                </View>
              )}
              {item.error ? (
                <View
                  style={{
                    position: "absolute",
                    inset: 0,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "rgba(0, 0, 0, 0.5)",
                  }}
                >
                  <RotateCw size={22} color="#ffffff" />
                </View>
              ) : item.upload ? null : (
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    height: 4,
                    backgroundColor: "rgba(0, 0, 0, 0.35)",
                  }}
                >
                  <View
                    style={{
                      width: `${Math.max(6, item.part * 100)}%`,
                      height: 4,
                      backgroundColor: colors.primary,
                    }}
                  />
                </View>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Take out ${item.file.name}`}
              hitSlop={8}
              onPress={() => onRemove(item.key)}
              style={{
                position: "absolute",
                top: -5,
                right: -5,
                width: 22,
                height: 22,
                borderRadius: 11,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.foreground,
              }}
            >
              <X size={13} color={colors.background} strokeWidth={3} />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      {broken ? (
        <Text size="caption" color="destructive" style={{ paddingHorizontal: 14 }}>
          {broken.error} Press it to try again.
        </Text>
      ) : null}
    </View>
  );
}
