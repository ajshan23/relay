import type { ConversationDetail, Message as Msg } from "@relay/core/inbox-types";
import { detailLabel, templatePurposes, templateVariables } from "@relay/core/templates";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { LaterSheet } from "@/components/later-sheet";
import { Message } from "@/components/message";
import { ModalScreen } from "@/components/modal-screen";
import { SearchBox } from "@/components/search-box";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { errorText } from "@/lib/api";
import { useChat, useSend } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { usePlan } from "@/lib/planned";
import {
  bodyWords,
  knownValues,
  previewContent,
  type Template,
  templatesFor,
  useTemplates,
} from "@/lib/templates";
import { radius, useCanvas, useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chats"));

/** Sends one of the channel's approved messages to a chat: choose it, fill in its details, see it, send it. */
export default function SendTemplate() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const chat = useChat(id);
  const templates = useTemplates();
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<Template | null>(null);
  const d = chat.data;
  const failed = chat.error ?? templates.error;

  if (!d || !templates.data)
    return (
      <ModalScreen title="Send a template">
        {failed ? (
          <View style={{ gap: 16, padding: 24 }}>
            <Text color="mutedForeground">{errorText(failed)}</Text>
            <Button
              label="Try again"
              kind="outline"
              onPress={() => void Promise.all([chat.refetch(), templates.refetch()])}
            />
          </View>
        ) : (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
        )}
      </ModalScreen>
    );

  if (chosen) return <FillIn detail={d} template={chosen} onBack={() => setChosen(null)} />;

  const { ready, found, waiting } = templatesFor(templates.data, d.channel.id, q);
  return (
    <ModalScreen title="Send a template" detail={`To ${d.conversation.title}`}>
      {ready.length > 6 ? (
        <View style={{ paddingHorizontal: 18, paddingBottom: 6 }}>
          <SearchBox placeholder="Search templates" value={q} onChangeText={setQ} />
        </View>
      ) : null}
      <FlatList
        data={found}
        keyExtractor={(t) => t.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ gap: 10, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 30 }}
        renderItem={({ item: t }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t.name}. ${bodyWords(t)}`}
            onPress={() => setChosen(t)}
            style={({ pressed }) => ({
              gap: 4,
              padding: 16,
              borderRadius: radius.lg,
              borderCurve: "continuous",
              backgroundColor: pressed ? colors.border : colors.muted,
            })}
          >
            <View
              style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}
            >
              <Text weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
                {t.name}
              </Text>
              <Text size="caption" color="mutedForeground">
                {templatePurposes[t.purpose].label}
              </Text>
            </View>
            <Text size="small" color="mutedForeground" numberOfLines={2}>
              {bodyWords(t)}
            </Text>
          </Pressable>
        )}
        ListEmptyComponent={
          <Text align="center" color="mutedForeground" style={{ padding: 30 }}>
            {ready.length
              ? `Nothing found for “${q.trim()}”.`
              : waiting
                ? `${waiting} ${waiting === 1 ? "template is" : "templates are"} waiting for approval. Approved ones show up here.`
                : "No approved templates for this channel yet. Your team makes them on the Relay website, in Settings."}
          </Text>
        }
      />
    </ModalScreen>
  );
}

function FillIn({
  detail: d,
  template: t,
  onBack,
}: {
  detail: ConversationDetail;
  template: Template;
  onBack: () => void;
}) {
  const colors = useColors();
  const canvas = useCanvas();
  const me = useMe().data;
  const send = useSend(d.conversation.id, { email: false, myName: me?.user.name ?? "" });
  const names = templateVariables(t.content);
  const [values, setValues] = useState(() => knownValues(d, t, me?.organization?.name ?? ""));
  const [tried, setTried] = useState(false);
  const plan = usePlan(d.conversation.id, { email: false });
  const [later, setLater] = useState(false);
  const problem = send.error ?? plan.error;
  const empty = names.filter((n) => !values[n]?.trim());

  // Drawn by the same component as in the chat, so it looks the way it will.
  const preview: Msg = {
    id: "preview",
    direction: "outbound",
    senderType: "user",
    sender: { kind: "user", id: me?.user.id ?? null, name: me?.user.name ?? null },
    type: "template",
    content: previewContent(t, values),
    status: "sent",
    error: null,
    sentAt: new Date().toISOString(),
    deliveredAt: null,
    readAt: null,
    attachments: [],
    reactions: [],
    replyTo: null,
    receipts: null,
  };

  function submit() {
    if (empty.length) return setTried(true);
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    send.mutate({ text: "", uploads: [], template: { template: t, values } }, { onSuccess: back });
  }

  return (
    <ModalScreen
      title={t.name}
      detail={`To ${d.conversation.title}`}
      start={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Other templates"
          hitSlop={10}
          onPress={onBack}
        >
          <ChevronLeft size={26} color={colors.foreground} style={{ marginLeft: -6 }} />
        </Pressable>
      }
      footer={
        <View style={{ gap: 10 }}>
          {problem ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {send.isError ? "Not sent." : "Not planned."} {errorText(problem)}
            </Text>
          ) : null}
          <Button label="Send" loading={send.isPending} disabled={plan.isPending} onPress={submit} />
          <Button
            label="Send later"
            kind="plain"
            loading={plan.isPending}
            disabled={send.isPending}
            onPress={() => (empty.length ? setTried(true) : setLater(true))}
          />
        </View>
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 20, paddingHorizontal: 18, paddingBottom: 20 }}
      >
        <View
          style={{
            overflow: "hidden",
            borderRadius: radius.xl,
            borderCurve: "continuous",
            paddingHorizontal: 14,
            paddingBottom: 16,
          }}
        >
          <LinearGradient colors={canvas} style={{ position: "absolute", inset: 0 }} />
          <Message
            message={preview}
            first
            last={false}
            isGroup={false}
            myId={me?.user.id}
            them={d.conversation.title}
            onOpen={() => undefined}
          />
        </View>
        {names.map((n) => (
          <TextField
            key={n}
            label={detailLabel(n)}
            value={values[n] ?? ""}
            placeholder={t.variables.find((v) => v.name === n)?.example}
            error={tried && !values[n]?.trim() ? "Fill this in first" : null}
            onChangeText={(value) => setValues((v) => ({ ...v, [n]: value }))}
          />
        ))}
      </ScrollView>
      <LaterSheet
        open={later}
        until={null}
        askSilent
        onClose={() => setLater(false)}
        onPick={(when) => {
          setLater(false);
          send.reset();
          plan.mutate(
            { text: "", uploads: [], template: { template: t, values }, later: when },
            // The sheet has to be gone before this screen goes.
            { onSuccess: () => setTimeout(back, Platform.OS === "ios" ? 450 : 50) },
          );
        }}
      />
    </ModalScreen>
  );
}
