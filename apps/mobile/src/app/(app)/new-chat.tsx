import { showUsername } from "@relay/core/inbox";
import { router } from "expo-router";
import { Mail, MessageCirclePlus } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, FlatList, ScrollView, View } from "react-native";
import { Avatar } from "@/components/avatar";
import { Chip } from "@/components/chip";
import { Choice } from "@/components/choice";
import { ModalScreen } from "@/components/modal-screen";
import { SearchBox } from "@/components/search-box";
import { Text } from "@/components/text";
import { searchWords, typedEmail, typedPhone } from "@/lib/addresses";
import { errorText } from "@/lib/api";
import { useBranch } from "@/lib/me";
import { type FoundContact, useFindContacts, useStartableChannels, useStartChat } from "@/lib/start-chat";
import { useColors } from "@/lib/theme";
import { useSettled } from "@/lib/use-settled";

/** Writing to somebody first: a contact, a number or an email address. Their chat opens, an old one if there is. */
export default function NewChat() {
  const colors = useColors();
  const { branch } = useBranch();
  const id = branch?.id ?? "";
  const seesContacts = !!branch?.permissions.includes("contacts.view");
  const channels = useStartableChannels(id, !!branch?.permissions.includes("chats.start"));
  const [picked, setPicked] = useState<string | null>(null);
  const channel = channels.data?.find((c) => c.id === picked) ?? channels.data?.[0];
  const email = channel?.type === "email";
  const [typed, setTyped] = useState("");
  const q = useSettled(searchWords(typed), 250);
  const contacts = useFindContacts(id, q, seesContacts);
  const start = useStartChat(id);

  const phone = email ? null : typedPhone(typed);
  const address = email ? typedEmail(typed) : null;
  // The search is loose: the one with exactly this number comes first.
  const rows = [...(contacts.data ?? [])].sort(
    (a, b) => Number(!!phone && b.phone === phone) - Number(!!phone && a.phone === phone),
  );

  function go(to: { contactId?: string; phone?: string; email?: string }) {
    if (!channel || start.isPending) return;
    start.mutate(
      { channelAccountId: channel.id, ...to },
      {
        onSuccess: (chat) => {
          if (router.canGoBack()) router.back();
          router.push({ pathname: "/chat/[id]", params: { id: chat } });
        },
      },
    );
  }

  const where = (c: FoundContact) => {
    const username = showUsername(c.channels.find((x) => x.username)?.username);
    if (email) return c.email ?? "No email address";
    return c.phone ? `+${c.phone}` : (username ?? "No phone number");
  };

  return (
    <ModalScreen title="New chat" detail={branch?.name}>
      {channels.isPending ? (
        <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
      ) : !channel ? (
        <Text color="mutedForeground" style={{ padding: 24 }}>
          {channels.error
            ? errorText(channels.error)
            : "This branch has no WhatsApp number or email inbox to write from. Add one on the Relay website, in Settings."}
        </Text>
      ) : (
        <>
          <View style={{ gap: 12, paddingHorizontal: 18 }}>
            {(channels.data?.length ?? 0) > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={{ marginHorizontal: -18 }}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 18 }}
              >
                {channels.data?.map((c) => (
                  <Chip
                    key={c.id}
                    label={c.type === "email" ? `Email · ${c.displayName}` : c.displayName}
                    selected={c.id === channel.id}
                    onPress={() => setPicked(c.id)}
                  />
                ))}
              </ScrollView>
            ) : null}
            <SearchBox
              autoFocus
              placeholder={email ? "Name or email address" : "Name, or number with country code"}
              value={typed}
              onChangeText={(t) => {
                setTyped(t);
                start.reset();
              }}
            />
            {start.isError ? (
              <Text size="small" color="destructive" accessibilityRole="alert">
                {errorText(start.error)}
              </Text>
            ) : null}
          </View>
          <FlatList
            data={rows}
            keyExtractor={(c) => c.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ paddingTop: 8, paddingBottom: 30 }}
            ListHeaderComponent={
              phone || address ? (
                <Choice
                  icon={address ? Mail : MessageCirclePlus}
                  title={address ? `Email ${address}` : `Message +${phone}`}
                  detail="New people are added to your contacts"
                  onPress={() => go(phone ? { phone } : { email: address ?? undefined })}
                  end={
                    start.isPending && !start.variables.contactId ? <ActivityIndicator size="small" /> : null
                  }
                />
              ) : undefined
            }
            renderItem={({ item: c }) => (
              <Choice
                start={<Avatar name={c.name ?? c.phone ?? "?"} size={42} />}
                title={c.name ?? (c.phone ? `+${c.phone}` : "No name")}
                detail={where(c)}
                onPress={() => go({ contactId: c.id })}
                end={
                  start.isPending && start.variables.contactId === c.id ? (
                    <ActivityIndicator size="small" />
                  ) : null
                }
              />
            )}
            ListEmptyComponent={
              phone || address || (seesContacts && contacts.isPending) ? undefined : (
                <Text color="mutedForeground" style={{ paddingHorizontal: 24, paddingVertical: 16 }}>
                  {q && seesContacts ? `No contact for “${typed.trim()}”. ` : ""}
                  {email
                    ? "Type a whole email address."
                    : "Type a whole number with its country code, like +91 98470 12345."}
                </Text>
              )
            }
            ListFooterComponent={
              email ? undefined : (
                <Text
                  size="caption"
                  color="mutedForeground"
                  style={{ paddingHorizontal: 24, paddingTop: 16 }}
                >
                  WhatsApp lets a business write first with an approved template. Once they answer, you can
                  write freely for 24 hours.
                </Text>
              )
            }
          />
        </>
      )}
    </ModalScreen>
  );
}
