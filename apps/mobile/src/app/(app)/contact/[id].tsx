import { listTime } from "@relay/core/inbox-format";
import { showPhone } from "@relay/core/phone";
import { router, useLocalSearchParams } from "expo-router";
import {
  ChevronLeft,
  ChevronRight,
  type LucideIcon,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Trash2,
} from "lucide-react-native";
import { type ReactNode, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { Choice } from "@/components/choice";
import { Row, Rows } from "@/components/rows";
import { Sheet } from "@/components/sheet";
import { TagPill } from "@/components/tag-pill";
import { TagSheet } from "@/components/tag-sheet";
import { Text } from "@/components/text";
import { ApiError, errorText } from "@/lib/api";
import { ask } from "@/lib/ask";
import { fieldWords } from "@/lib/contact-fields";
import {
  contactName,
  useContact,
  useContactNotes,
  useContactsMeta,
  useDeleteContact,
  useSaveContact,
} from "@/lib/contacts";
import { useBranch, useMe } from "@/lib/me";
import { useStartableChannels, useStartChat } from "@/lib/start-chat";
import { fonts, radius, useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/contacts"));

const SOURCES: Record<string, string> = {
  channel: "Wrote to you first",
  manual: "Added by hand",
  import: "Imported",
  webhook: "Added by a webhook",
  website: "Wrote on your website",
};

const say = (title: string) => (err: unknown) => Alert.alert(title, errorText(err));

/** One customer: how to reach them, what the team knows about them, and every chat with them. */
export default function ContactPage() {
  // `from`: the chat this was opened from, so going there is going back.
  const { id, branch, from } = useLocalSearchParams<{ id: string; branch: string; from?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const me = useMe().data;
  const may = useBranch().branches.find((b) => b.id === branch)?.permissions ?? [];
  const contact = useContact(branch, id);
  const meta = useContactsMeta(branch);
  const save = useSaveContact(branch);
  const remove = useDeleteContact(branch);
  const notes = useContactNotes(branch, id);
  const channels = useStartableChannels(branch, may.includes("chats.start"));
  const start = useStartChat(branch);
  const [note, setNote] = useState("");
  const [tagging, setTagging] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const d = contact.data;
  const c = d?.contact;
  const canEdit = !!meta.data?.canEdit;

  const chatWith = (chat: string) =>
    chat === from ? back() : router.push({ pathname: "/chat/[id]", params: { id: chat } });
  const write = (channelAccountId: string) =>
    start.mutate({ channelAccountId, contactId: id }, { onSuccess: chatWith, onError: say("No chat yet") });

  const header = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingTop: Math.max(insets.top, 12) + 4,
        paddingHorizontal: 14,
        paddingBottom: 6,
      }}
    >
      <Round icon={ChevronLeft} label="Back" onPress={back} />
      {canEdit && c ? (
        <Round
          icon={Pencil}
          label="Edit"
          small
          onPress={() => router.push({ pathname: "/edit-contact", params: { id, branch } })}
        />
      ) : null}
    </View>
  );

  if (!d || !c)
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {header}
        <View style={{ flex: 1, justifyContent: "center", gap: 18, padding: 36 }}>
          {contact.error ? (
            <>
              <Text align="center" color="mutedForeground">
                {contact.error instanceof ApiError && contact.error.status === 404
                  ? "This contact isn't here any more."
                  : errorText(contact.error)}
              </Text>
              <Button label="Try again" kind="outline" onPress={() => void contact.refetch()} />
            </>
          ) : (
            <ActivityIndicator color={colors.mutedForeground} />
          )}
        </View>
      </View>
    );

  const name = contactName({ ...c, channels: d.identities });
  const phone = c.phone ?? d.identities.find((i) => i.phone)?.phone ?? null;
  const tags = (meta.data?.tags ?? []).filter((t) => c.tagIds.includes(t.id));
  const fields = (meta.data?.fields ?? []).flatMap((f) => {
    const words = fieldWords(f, c.attributes[f.key]);
    return words ? [{ f, words }] : [];
  });
  const email = c.email;
  // An email inbox is no way to somebody without an address, nor WhatsApp to somebody without a number.
  const ways = (channels.data ?? []).filter((x) => (x.type === "email" ? !!email : !!phone));
  const newest = d.conversations[0];
  const optOut = d.optOuts[0];

  function message() {
    if (newest) return chatWith(newest.id);
    const only = ways.length === 1 ? ways[0] : undefined;
    if (only) return write(only.id);
    setChoosing(true);
  }
  function setBroadcasts(on: boolean) {
    const change = () =>
      save.mutate(
        { id, change: { optOut: { channelAccountId: null, optedOut: !on } } },
        { onError: say("That didn't work") },
      );
    if (!on || optOut?.source === "manual") return change();
    ask(
      "Send broadcasts again?",
      "They asked not to get any. Turn this on only when they told you they want them.",
      { yes: "Turn on" },
      change,
    );
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.background }}>
      {header}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 26, paddingHorizontal: 18, paddingBottom: insets.bottom + 30 }}
      >
        <View style={{ alignItems: "center", gap: 12 }}>
          <Avatar name={name} channel={d.identities[0]?.channelType} size={92} />
          <View style={{ alignItems: "center", gap: 3 }}>
            <Text size="title" weight="semibold" align="center" accessibilityRole="header" selectable>
              {name}
            </Text>
            {phone && showPhone(phone) !== name ? (
              <Text color="mutedForeground" selectable>
                {showPhone(phone)}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={{ flexDirection: "row", gap: 10 }}>
          <Way
            icon={MessageCircle}
            label="Message"
            busy={start.isPending}
            disabled={!newest && !ways.length}
            onPress={message}
          />
          <Way
            icon={Phone}
            label="Call"
            disabled={!phone}
            onPress={() => void Linking.openURL(`tel:+${phone}`).catch(() => undefined)}
          />
          <Way
            icon={Mail}
            label="Email"
            disabled={!email}
            onPress={() => void Linking.openURL(`mailto:${email}`).catch(() => undefined)}
          />
        </View>

        <Rows title="Tags">
          <Pressable
            accessibilityRole={canEdit ? "button" : undefined}
            accessibilityLabel={`Tags: ${tags.map((t) => t.name).join(", ") || "none"}${canEdit ? ". Change" : ""}`}
            disabled={!canEdit}
            onPress={() => setTagging(true)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 54,
              paddingHorizontal: 18,
              paddingVertical: 12,
              backgroundColor: pressed ? colors.border : "transparent",
            })}
          >
            <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {tags.length ? (
                tags.map((t) => <TagPill key={t.id} name={t.name} colour={t.colour} />)
              ) : (
                <Text color="mutedForeground">{canEdit ? "Add a tag" : "No tags"}</Text>
              )}
            </View>
            {canEdit ? <Plus size={19} color={colors.mutedForeground} /> : null}
          </Pressable>
        </Rows>

        <Rows title="Details">
          {phone ? <Detail label="Phone" words={showPhone(phone)} /> : null}
          {email ? <Detail label="Email" words={email} /> : null}
          {fields.map(({ f, words }) => (
            <Detail
              key={f.key}
              label={f.label}
              words={words}
              onPress={
                f.type === "url" ? () => void Linking.openURL(words).catch(() => undefined) : undefined
              }
            />
          ))}
          <Detail
            label="Added"
            words={`${new Date(c.createdAt).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })} · ${SOURCES[c.source] ?? c.source}`}
          />
        </Rows>

        <Rows title="Notes">
          {canEdit ? (
            <View style={{ gap: 10, padding: 14 }}>
              <TextInput
                accessibilityLabel="New note"
                placeholder="Write a note for your team"
                placeholderTextColor={colors.mutedForeground}
                selectionColor={colors.primary}
                multiline
                value={note}
                onChangeText={setNote}
                style={{
                  minHeight: 44,
                  maxHeight: 160,
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                  borderRadius: radius.md,
                  outlineWidth: 0,
                  backgroundColor: colors.background,
                  fontFamily: fonts.regular,
                  fontSize: 16,
                  color: colors.foreground,
                }}
              />
              {note.trim() ? (
                <Button
                  label="Add note"
                  loading={notes.add.isPending}
                  onPress={() =>
                    notes.add.mutate(note.trim(), {
                      onSuccess: () => setNote(""),
                      onError: say("The note isn't saved"),
                    })
                  }
                />
              ) : null}
            </View>
          ) : null}
          {d.notes.map((n) => (
            <View
              key={n.id}
              style={{ flexDirection: "row", gap: 10, paddingHorizontal: 18, paddingVertical: 12 }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text selectable>{n.body}</Text>
                <Text size="caption" color="mutedForeground">
                  {n.authorName ?? "Someone"} · {listTime(n.createdAt)}
                </Text>
              </View>
              {n.authorUserId === me?.user.id || me?.permissions.includes("team.edit_access") ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Delete this note"
                  hitSlop={10}
                  onPress={() =>
                    ask("Delete this note?", undefined, { yes: "Delete", danger: true }, () =>
                      notes.remove.mutate(n.id, { onError: say("It's still there") }),
                    )
                  }
                >
                  <Trash2 size={17} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
          ))}
          {!canEdit && !d.notes.length ? <Row title="No notes" /> : null}
        </Rows>

        {d.conversations.length ? (
          <Rows title="Chats">
            {d.conversations.map((x) => (
              <Row
                key={x.id}
                title={x.channelName}
                detail={[
                  x.status === "open" ? "Open" : "Closed",
                  x.lastMessageAt ? listTime(x.lastMessageAt) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() => chatWith(x.id)}
                end={<ChevronRight size={18} color={colors.mutedForeground} />}
              />
            ))}
            <Row
              title="Photos, files and links"
              onPress={() => router.push({ pathname: "/media", params: { contact: id, title: name } })}
              end={<ChevronRight size={18} color={colors.mutedForeground} />}
            />
          </Rows>
        ) : null}

        <Rows title="Marketing">
          <Row
            title="Gets broadcasts"
            detail={
              !optOut
                ? null
                : optOut.source === "reply"
                  ? "They wrote STOP"
                  : optOut.source === "manual"
                    ? "Turned off by your team"
                    : "They opted out"
            }
            end={
              <Switch
                value={!optOut}
                disabled={!canEdit || save.isPending}
                onValueChange={setBroadcasts}
                accessibilityLabel="Gets broadcasts"
                trackColor={{ true: colors.primary, false: colors.input }}
                {...(Platform.OS === "ios" ? {} : { thumbColor: "#ffffff", activeThumbColor: "#ffffff" })}
              />
            }
          />
        </Rows>

        {meta.data?.canDelete ? (
          <Button
            label="Delete contact"
            kind="quiet"
            tone="danger"
            loading={remove.isPending}
            onPress={() =>
              ask(
                `Delete ${name}?`,
                "Their details, tags and notes are removed for your whole team. Past chats stay in the inbox.",
                { yes: "Delete", danger: true },
                () => remove.mutate(id, { onSuccess: back, onError: say("It's still there") }),
              )
            }
          />
        ) : null}
      </ScrollView>

      <TagSheet
        open={tagging}
        onClose={() => setTagging(false)}
        branch={branch}
        tags={meta.data?.tags ?? []}
        canAdd={!!meta.data?.canManage}
        selected={c.tagIds}
        onDone={(tagIds) =>
          save.mutate({ id, change: { tagIds } }, { onError: say("The tags aren't saved") })
        }
      />
      <Sheet title="Write from" open={choosing} onClose={() => setChoosing(false)}>
        {ways.map((w) => (
          <Choice
            key={w.id}
            icon={w.type === "email" ? Mail : MessageCircle}
            title={w.displayName}
            detail={w.type === "email" ? "Email" : "WhatsApp"}
            onPress={() => {
              setChoosing(false);
              write(w.id);
            }}
          />
        ))}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

function Round({
  icon: Icon,
  label,
  small,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  small?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 42,
        height: 42,
        borderRadius: 21,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? colors.border : colors.muted,
      })}
    >
      <Icon size={small ? 18 : 24} color={colors.foreground} style={small ? undefined : { marginLeft: -2 }} />
    </Pressable>
  );
}

/** A way to reach them, side by side with the others. */
function Way({
  icon: Icon,
  label,
  busy = false,
  disabled,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  busy?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        alignItems: "center",
        gap: 6,
        paddingVertical: 13,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        opacity: disabled ? 0.4 : 1,
        backgroundColor: pressed ? colors.border : colors.accent,
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={colors.accentForeground} style={{ height: 22 }} />
      ) : (
        <Icon size={22} color={colors.accentForeground} />
      )}
      <Text size="caption" weight="medium" color="accentForeground">
        {label}
      </Text>
    </Pressable>
  );
}

function Detail({
  label,
  words,
  onPress,
}: {
  label: string;
  words: string;
  onPress?: () => void;
}): ReactNode {
  return (
    <View style={{ gap: 1, paddingHorizontal: 18, paddingVertical: 11 }}>
      <Text size="caption" color="mutedForeground">
        {label}
      </Text>
      <Text
        selectable
        color={onPress ? "primary" : "foreground"}
        accessibilityRole={onPress ? "link" : undefined}
        onPress={onPress}
      >
        {words}
      </Text>
    </View>
  );
}
