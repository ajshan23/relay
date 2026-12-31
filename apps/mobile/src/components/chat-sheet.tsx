import type { ConversationDetail } from "@relay/core/inbox-types";
import * as Haptics from "expo-haptics";
import { Archive, ArchiveRestore, Check, Phone, UserRound, UserRoundX } from "lucide-react-native";
import { ActivityIndicator, Alert, Linking, Platform, View } from "react-native";
import { errorText } from "@/lib/api";
import { useAssignees, useChangeChat } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { useColors } from "@/lib/theme";
import { Avatar } from "./avatar";
import { Choice } from "./choice";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** About a chat: who it's with, who handles it, and closing it. Only what this person may do is offered. */
export function ChatSheet({
  detail: d,
  open,
  onClose,
  onClosedChat,
}: {
  detail: ConversationDetail;
  open: boolean;
  onClose: () => void;
  /** The chat is done: back to the list. */
  onClosedChat: () => void;
}) {
  const colors = useColors();
  const me = useMe().data?.user;
  const id = d.conversation.id;
  const change = useChangeChat(id);
  const team = useAssignees(id, open && !!d.canAssign);
  const phone = d.contact?.identities.find((i) => i.phone)?.phone ?? null;
  const closed = d.conversation.status === "closed";
  const mine = !!me && d.assignee?.id === me.id;

  function apply(what: Parameters<typeof change.mutate>[0], done: () => void) {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    change.mutate(what, {
      onSuccess: done,
      onError: (err) => Alert.alert("That didn't work", errorText(err)),
    });
  }
  const give = (userId: string | null) => apply({ assignedUserId: userId }, onClose);
  const tick = <Check size={20} color={colors.primary} strokeWidth={2.5} />;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={d.conversation.title}
      header={
        <View style={{ alignItems: "center", gap: 10, paddingHorizontal: 20, paddingBottom: 14 }}>
          <Avatar
            name={d.conversation.title}
            group={d.conversation.kind === "group"}
            channel={d.channel.type}
            size={76}
          />
          <View style={{ alignItems: "center", gap: 2 }}>
            <Text size="title" weight="semibold" align="center" accessibilityRole="header">
              {d.conversation.title}
            </Text>
            <Text size="small" color="mutedForeground" align="center">
              {[d.channel.name, d.branch?.name, closed ? "Closed" : null].filter(Boolean).join(" · ")}
            </Text>
          </View>
        </View>
      }
    >
      {phone ? (
        <Choice
          icon={Phone}
          title={phone.startsWith("+") ? phone : `+${phone}`}
          detail="Call from this phone"
          onPress={() => void Linking.openURL(`tel:+${phone.replace(/\D/g, "")}`).catch(() => undefined)}
        />
      ) : null}
      {d.canWork && !mine ? (
        <Choice
          icon={UserRound}
          title="Give it to me"
          detail={d.assignee ? `${d.assignee.name} has it now` : "Nobody has it yet"}
          onPress={() => me && give(me.id)}
        />
      ) : null}
      {d.canAssign ? (
        <Choice
          icon={closed ? ArchiveRestore : Archive}
          title={closed ? "Open it again" : "Close the chat"}
          detail={closed ? null : "It opens again when they write"}
          end={change.isPending && change.variables?.status ? <ActivityIndicator size="small" /> : null}
          onPress={() =>
            apply({ status: closed ? "open" : "closed" }, () => {
              onClose();
              if (!closed) onClosedChat();
            })
          }
        />
      ) : null}

      {d.canAssign ? (
        <View style={{ marginTop: 14 }}>
          <Text
            size="caption"
            weight="medium"
            color="mutedForeground"
            accessibilityRole="header"
            style={{ paddingHorizontal: 20, paddingBottom: 2 }}
          >
            Who handles it
          </Text>
          {team.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
          ) : team.isError ? (
            <Text color="mutedForeground" style={{ paddingHorizontal: 20, paddingVertical: 12 }}>
              {errorText(team.error)}
            </Text>
          ) : (
            <>
              {team.data.map((person) => {
                const on = person.id === d.assignee?.id;
                return (
                  <Choice
                    key={person.id}
                    start={<Avatar name={person.name} size={42} />}
                    title={person.id === me?.id ? `${person.name} (you)` : person.name}
                    selected={on}
                    onPress={() => (on ? onClose() : give(person.id))}
                    end={on ? tick : null}
                  />
                );
              })}
              <Choice
                start={
                  <View
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 21,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.muted,
                    }}
                  >
                    <UserRoundX size={20} color={colors.mutedForeground} />
                  </View>
                }
                title="Nobody"
                selected={!d.assignee}
                onPress={() => (d.assignee ? give(null) : onClose())}
                end={d.assignee ? null : tick}
              />
            </>
          )}
        </View>
      ) : null}
    </Sheet>
  );
}
