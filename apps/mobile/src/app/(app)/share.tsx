import { fileSize } from "@relay/core/inbox-format";
import type { ConversationRow } from "@relay/core/inbox-types";
import { useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { router } from "expo-router";
import { FileText } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, TextInput, View } from "react-native";
import { ModalScreen } from "@/components/modal-screen";
import { PickChats } from "@/components/pick-chats";
import { Text } from "@/components/text";
import { api, errorText } from "@/lib/api";
import { type Picked, uploadFile } from "@/lib/files";
import { keys, refreshNewest } from "@/lib/inbox";
import { forgetShared, readShared } from "@/lib/shared-in";
import type { SharedIn } from "@/lib/shared-words";
import { fonts, radius, useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

/** What another app shared to Relay: who gets it, with words of your own if you like. */
export default function ShareScreen() {
  const colors = useColors();
  const qc = useQueryClient();
  const [shared, setShared] = useState<SharedIn | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [words, setWords] = useState("");
  /** What went to a chat already, when the rest of it failed: that isn't sent twice. */
  const gone = useRef(new Map<string, number>());

  useEffect(() => {
    let here = true;
    readShared().then(
      (s) => {
        if (!here) return;
        setShared(s);
        setWords(s.words);
      },
      (err) => here && setProblem(errorText(err)),
    );
    return () => {
      here = false;
      // Left or sent: it isn't asked about again, and the copies leave the phone.
      forgetShared();
    };
  }, []);

  async function send(c: ConversationRow) {
    if (!shared) return;
    const text = words.trim() || undefined;
    const post = (path: string, json: object) =>
      api(`/conversations/${c.id}/${path}`, { method: "POST", json });
    if (c.channelType === "email") {
      const uploads = [];
      for (const f of shared.files) uploads.push(await uploadFile(c.id, f));
      await post("emails", { text, uploadIds: uploads.length ? uploads.map((u) => u.id) : undefined });
    } else if (!shared.files.length) await post("messages", { text });
    // A chat message carries one file, the first one with the words.
    else
      for (const [i, f] of shared.files.entries()) {
        if (i < (gone.current.get(c.id) ?? 0)) continue;
        const upload = await uploadFile(c.id, f);
        await post("messages", { text: i ? undefined : text, uploadId: upload.id });
        gone.current.set(c.id, i + 1);
      }
    void refreshNewest(qc, c.id);
    void qc.invalidateQueries({ queryKey: keys.lists() });
  }

  if (!shared)
    return (
      <ModalScreen title="Send with Relay">
        {problem ? (
          <Text color="mutedForeground" style={{ padding: 24 }}>
            {problem}
          </Text>
        ) : (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
        )}
      </ModalScreen>
    );
  return (
    <PickChats
      title="Send with Relay"
      ready={shared.files.length > 0 || !!words.trim()}
      send={send}
      onDone={back}
      preview={
        <View
          style={{
            gap: 10,
            padding: 10,
            borderRadius: radius.lg,
            borderCurve: "continuous",
            backgroundColor: colors.muted,
          }}
        >
          {shared.files.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {shared.files.map((f) => (
                <SharedFile key={f.uri} file={f} />
              ))}
            </ScrollView>
          ) : null}
          <TextInput
            value={words}
            onChangeText={setWords}
            multiline
            accessibilityLabel="Words to send with it"
            placeholder={shared.files.length ? "Add a message" : "Message"}
            placeholderTextColor={colors.mutedForeground}
            selectionColor={colors.primary}
            maxLength={4096}
            style={{
              maxHeight: 96,
              minHeight: 30,
              outlineWidth: 0,
              paddingHorizontal: 6,
              paddingVertical: 4,
              color: colors.foreground,
              fontFamily: fonts.regular,
              fontSize: 16.5,
              lineHeight: 22,
            }}
          />
        </View>
      }
    />
  );
}

function SharedFile({ file: f }: { file: Picked }) {
  const colors = useColors();
  const shape = { borderRadius: 12, borderCurve: "continuous" } as const;
  if (f.mimeType.startsWith("image/"))
    return (
      <Image
        source={{ uri: f.uri }}
        contentFit="cover"
        accessibilityLabel={f.name}
        style={{ width: 64, height: 64, ...shape }}
      />
    );
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        height: 64,
        maxWidth: 230,
        paddingHorizontal: 14,
        backgroundColor: colors.background,
        ...shape,
      }}
    >
      <FileText size={20} color={colors.primary} />
      <View style={{ flexShrink: 1 }}>
        <Text size="small" weight="medium" numberOfLines={1}>
          {f.name}
        </Text>
        {f.size ? (
          <Text size="caption" color="mutedForeground">
            {fileSize(f.size)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
