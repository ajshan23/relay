import { fillQuickReply, quickReplyPlaceholders } from "@relay/core/quick-replies";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, Platform, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { ModalScreen } from "@/components/modal-screen";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { errorText } from "@/lib/api";
import { ask } from "@/lib/ask";
import { useBranch, useMe } from "@/lib/me";
import {
  type QuickReply,
  useDeleteQuickReply,
  useQuickReplies,
  useSaveQuickReply,
} from "@/lib/quick-replies";
import { shortcutOf, suggestShortcut } from "@/lib/shortcut";
import { useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/quick-replies"));

/** Writes a saved answer, or changes one. */
export default function EditQuickReply() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const colors = useColors();
  const { branch } = useBranch();
  const list = useQuickReplies(branch?.id ?? "", !!id);
  if (!branch) return null;
  const was = id ? list.data?.find((q) => q.id === id) : null;
  if (id && !was)
    return (
      <ModalScreen title="Quick reply">
        {list.isPending ? (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
        ) : (
          <Text color="mutedForeground" style={{ padding: 24 }}>
            {list.error ? errorText(list.error) : "This quick reply isn't here any more."}
          </Text>
        )}
      </ModalScreen>
    );
  return <Form key={id ?? "new"} was={was ?? null} branch={branch.id} />;
}

function Form({ was, branch }: { was: QuickReply | null; branch: string }) {
  const { branches } = useBranch();
  const me = useMe().data;
  const save = useSaveQuickReply(branch, was?.id ?? null);
  const remove = useDeleteQuickReply(branch);
  const [title, setTitle] = useState(was?.title ?? "");
  const [shortcut, setShortcut] = useState(was?.shortcut ?? "");
  const [body, setBody] = useState(was?.body ?? "");
  /** Until somebody writes their own, the shortcut follows the name. */
  const [own, setOwn] = useState(!!was);
  // One that's for every branch is only for who may manage them everywhere.
  const mayEverywhere =
    branches.length > 1 && branches.every((b) => b.permissions.includes("quick_replies.manage"));
  const [everywhere, setEverywhere] = useState(was ? was.branchId === null : false);
  const cursor = useRef<number | null>(null);
  const ready = !!title.trim() && !!shortcut && !!body.trim();
  const example = fillQuickReply(body, {
    name: "Priya Menon",
    first_name: "Priya",
    agent_name: me?.user.name ?? null,
    business_name: me?.organization?.name ?? null,
  });
  const problem = save.error ?? remove.error;

  function done() {
    if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    back();
  }

  return (
    <ModalScreen
      title={was ? "Change quick reply" : "New quick reply"}
      footer={
        <View style={{ gap: 6 }}>
          {problem ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {errorText(problem)}
            </Text>
          ) : null}
          <Button
            label="Save"
            disabled={!ready || remove.isPending}
            loading={save.isPending}
            onPress={() => {
              remove.reset();
              save.mutate(
                {
                  title: title.trim(),
                  shortcut,
                  body: body.trim(),
                  branchId: everywhere ? null : (was?.branchId ?? branch),
                },
                { onSuccess: done },
              );
            }}
          />
          {was ? (
            <Button
              label="Delete"
              kind="plain"
              tone="danger"
              disabled={save.isPending}
              loading={remove.isPending}
              onPress={() =>
                ask(
                  `Delete “${was.title}”?`,
                  was.branchId === null && branches.length > 1
                    ? "It goes away in every branch."
                    : "Your team can't use it any more.",
                  { yes: "Delete", danger: true },
                  () => {
                    save.reset();
                    remove.mutate(was.id, { onSuccess: done });
                  },
                )
              }
            />
          ) : null}
        </View>
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 18, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 24 }}
      >
        <TextField
          label="Name"
          placeholder="Opening hours"
          value={title}
          onChangeText={(t) => {
            setTitle(t);
            if (!own) setShortcut(suggestShortcut(t));
          }}
          autoFocus={!was}
          maxLength={80}
        />
        <TextField
          label="Shortcut"
          placeholder="opening-hours"
          value={shortcut ? `/${shortcut}` : ""}
          onChangeText={(t) => {
            setOwn(true);
            setShortcut(shortcutOf(t));
          }}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View style={{ gap: 10 }}>
          <TextField
            label="What it says"
            placeholder="Hi {first_name}, we're open from 9 to 6, Monday to Saturday."
            value={body}
            onChangeText={setBody}
            onSelectionChange={(e) => {
              cursor.current = e.nativeEvent.selection.end;
            }}
            maxLength={4096}
            multiline
            style={{ minHeight: 130, paddingVertical: 14, textAlignVertical: "top" }}
          />
          <Text size="small" color="mutedForeground">
            Put in by itself when you use it:
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {quickReplyPlaceholders.map((p) => (
              <Chip
                key={p.key}
                label={p.label}
                selected={false}
                onPress={() => {
                  const at = Math.min(cursor.current ?? body.length, body.length);
                  const word = `{${p.key}}`;
                  setBody(body.slice(0, at) + word + body.slice(at));
                  cursor.current = at + word.length;
                }}
              />
            ))}
          </View>
        </View>
        {/\{(first_name|name|agent_name|business_name)\}/.test(body) ? (
          <View style={{ gap: 4 }}>
            <Text size="small" weight="medium">
              For Priya it says
            </Text>
            <Text color="mutedForeground">{example}</Text>
          </View>
        ) : null}
        {mayEverywhere ? (
          <View style={{ gap: 10 }}>
            <Text size="small" weight="medium">
              For
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Chip
                label={branches.find((b) => b.id === (was?.branchId ?? branch))?.name ?? "This branch"}
                selected={!everywhere}
                onPress={() => setEverywhere(false)}
              />
              <Chip label="Every branch" selected={everywhere} onPress={() => setEverywhere(true)} />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </ModalScreen>
  );
}
