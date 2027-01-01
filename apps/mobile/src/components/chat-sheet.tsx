import type { ConversationDetail } from "@relay/core/inbox-types";
import { languages } from "@relay/core/languages";
import { showPhone } from "@relay/core/phone";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import {
  Archive,
  ArchiveRestore,
  BellRing,
  CalendarClock,
  Check,
  Clock,
  Contact,
  Images,
  Languages,
  Phone,
  PhoneCall,
  Search,
  Star,
  UserRound,
  UserRoundX,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Linking, Platform, ScrollView, View } from "react-native";
import { errorText } from "@/lib/api";
import { callCustomer } from "@/lib/calls";
import { useAssignees, useChangeChat } from "@/lib/inbox";
import { useMe } from "@/lib/me";
import { snoozeChoices, snoozeDays, snoozeTimes, whenLabel } from "@/lib/snooze";
import { useColors } from "@/lib/theme";
import { nameOf, useTranslating } from "@/lib/translate";
import { Avatar } from "./avatar";
import { Chip } from "./chip";
import { Choice } from "./choice";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** About a chat: who it's with, who handles it, and closing it. Only what this person may do is offered. */
export function ChatSheet({
  detail: d,
  open,
  onClose,
  onPutAway,
  onFind,
  onPerson,
}: {
  detail: ConversationDetail;
  open: boolean;
  onClose: () => void;
  /** The chat is closed or put away: back to the list. */
  onPutAway: () => void;
  /** Look for words in this chat. */
  onFind: () => void;
  /** Shows the customer's own page, for those who may see contacts. */
  onPerson?: () => void;
}) {
  const colors = useColors();
  const me = useMe().data?.user;
  const id = d.conversation.id;
  const change = useChangeChat(id);
  const translating = useTranslating(id);
  const team = useAssignees(id, open && !!d.canAssign);
  const phone = d.contact?.identities.find((i) => i.phone)?.phone ?? null;
  const closed = d.conversation.status === "closed";
  const mine = !!me && d.assignee?.id === me.id;
  const snoozed = d.conversation.snoozedUntil;
  const [page, setPage] = useState<"about" | "snooze" | "time" | "translate">("about");
  const [day, setDay] = useState(0);
  const days = useMemo(() => (open ? snoozeDays() : []), [open]);
  useEffect(() => {
    if (open) setPage("about");
  }, [open]);

  function apply(what: Parameters<typeof change.mutate>[0], done: () => void) {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    change.mutate(what, {
      onSuccess: done,
      onError: (err) => Alert.alert("That didn't work", errorText(err)),
    });
  }
  const snooze = (until: Date | null) =>
    apply({ snoozedUntil: until?.toISOString() ?? null }, () => {
      onClose();
      if (until) onPutAway();
    });
  const give = (userId: string | null) => apply({ assignedUserId: userId }, onClose);
  const tick = <Check size={20} color={colors.primary} strokeWidth={2.5} />;

  if (page === "translate")
    return (
      <Sheet open={open} onClose={onClose} title="Translate this chat">
        <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, paddingBottom: 6 }}>
          You see their messages in your language too, and your replies go out in theirs after you check them.
          Uses 1 AI credit a day for this chat.
        </Text>
        {translating.on ? (
          <Row
            title="Don't translate it"
            onPress={() => {
              translating.set(null);
              onClose();
            }}
          />
        ) : null}
        {/* The one in use, or the phone's own, comes first. */}
        {[...languages]
          .sort((a, b) => Number(b.code === translating.to) - Number(a.code === translating.to))
          .map((l) => {
            const chosen = translating.on && l.code === translating.to;
            return (
              <Row
                key={l.code}
                title={l.own}
                detail={l.own === l.name ? null : l.name}
                selected={chosen}
                end={chosen ? tick : null}
                onPress={() => {
                  translating.set(l.code);
                  onClose();
                }}
              />
            );
          })}
      </Sheet>
    );

  if (page !== "about")
    return (
      <Sheet open={open} onClose={onClose} title={page === "snooze" ? "Snooze until" : "Pick a time"}>
        {page === "snooze" ? (
          <>
            <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, paddingBottom: 6 }}>
              The chat leaves the list until then. It comes back sooner if they write.
            </Text>
            {snoozeChoices().map((c) => (
              <Choice
                key={c.label}
                icon={Clock}
                title={c.label}
                detail={c.detail}
                onPress={() => snooze(c.at)}
              />
            ))}
            <Choice icon={CalendarClock} title="Another time" onPress={() => setPage("time")} />
            {snoozed ? (
              <Choice
                icon={BellRing}
                title="Bring it back now"
                detail={`Snoozed until ${whenLabel(snoozed)}`}
                onPress={() => snooze(null)}
              />
            ) : null}
          </>
        ) : (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 20, paddingBottom: 10 }}
            >
              {days.map((x, i) => (
                <Chip key={x.label} label={x.label} selected={i === day} onPress={() => setDay(i)} />
              ))}
            </ScrollView>
            {snoozeTimes(days[day]?.date ?? new Date()).map((t) => (
              <Row key={t.label} title={t.label} onPress={() => snooze(t.at)} />
            ))}
          </>
        )}
      </Sheet>
    );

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
              {[
                d.channel.name,
                d.branch?.name,
                closed ? "Closed" : null,
                snoozed ? `Snoozed until ${whenLabel(snoozed)}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
        </View>
      }
    >
      {onPerson ? (
        <Choice
          icon={Contact}
          title="Customer details"
          detail="Tags, notes and all their chats"
          onPress={() => {
            onClose();
            // The sheet has to be gone before another screen comes up.
            setTimeout(onPerson, Platform.OS === "ios" ? 450 : 50);
          }}
        />
      ) : null}
      {d.channel.calling && d.canWork ? (
        <Choice
          icon={PhoneCall}
          title="Call on WhatsApp"
          detail={`From ${d.channel.name}`}
          onPress={() => {
            onClose();
            // The sheet has to be gone before the phone asks.
            setTimeout(
              () => void callCustomer({ conversationId: id, name: d.conversation.title }),
              Platform.OS === "ios" ? 450 : 50,
            );
          }}
        />
      ) : null}
      {phone ? (
        <Choice
          icon={Phone}
          title={showPhone(phone.replace(/\D/g, ""))}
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
              if (!closed) onPutAway();
            })
          }
        />
      ) : null}

      {d.canAssign && !closed ? (
        <Choice
          icon={Clock}
          title="Snooze"
          detail={snoozed ? `Until ${whenLabel(snoozed)}` : "Put it away until later"}
          onPress={() => {
            setDay(0);
            setPage("snooze");
          }}
        />
      ) : null}
      {d.canWork ? (
        <Choice
          icon={Languages}
          title="Translate this chat"
          detail={
            translating.on ? `Into ${nameOf(translating.to)}` : "Read them in your language, answer in theirs"
          }
          onPress={() => setPage("translate")}
        />
      ) : null}
      <Choice
        icon={Search}
        title="Search in this chat"
        onPress={() => {
          onClose();
          onFind();
        }}
      />
      <Choice
        icon={Images}
        title="Photos, files and links"
        onPress={() => {
          onClose();
          // The sheet has to be gone before another screen comes up.
          setTimeout(
            () => router.push({ pathname: "/media", params: { chat: id, title: d.conversation.title } }),
            Platform.OS === "ios" ? 450 : 50,
          );
        }}
      />
      <Choice
        icon={Star}
        title="Starred messages"
        onPress={() => {
          onClose();
          // The sheet has to be gone before another screen comes up.
          setTimeout(
            () => router.push({ pathname: "/starred", params: { chat: id, title: d.conversation.title } }),
            Platform.OS === "ios" ? 450 : 50,
          );
        }}
      />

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
