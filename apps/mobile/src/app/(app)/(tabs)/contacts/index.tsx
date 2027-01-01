import { router, Stack } from "expo-router";
import { Smartphone, UserPlus } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Platform, RefreshControl, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { ContactRow } from "@/components/contact-row";
import { type AddChoice, ListMenu } from "@/components/list-menu";
import { SearchField } from "@/components/search-field";
import { Text } from "@/components/text";
import { searchWords } from "@/lib/addresses";
import { errorText } from "@/lib/api";
import { contactName, useContacts, useContactsMeta } from "@/lib/contacts";
import { useBranch } from "@/lib/me";
import { useColors } from "@/lib/theme";
import { useSettled } from "@/lib/use-settled";

/** "A" for Anjali, "#" for a number or a sign. */
const letterOf = (name: string) => {
  const first = Array.from(name.trim())[0]?.toUpperCase() ?? "";
  return /\p{L}/u.test(first) ? first : "#";
};

/** The branch's customers by name. */
export default function Contacts() {
  const colors = useColors();
  const { branch } = useBranch();
  const id = branch?.id ?? "";
  const allowed = !!branch?.permissions.includes("contacts.view");
  const [typed, setTyped] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const q = useSettled(searchWords(typed));
  const contacts = useContacts(id, q, tag, allowed);
  const meta = useContactsMeta(id, allowed);
  const [refreshing, setRefreshing] = useState(false);
  const tags = meta.data?.tags ?? [];
  const first = contacts.data?.pages[0];

  const rows = useMemo(() => {
    const seen = new Set<string>();
    // A right that was taken away: what was loaded before goes too.
    const all = ((allowed && contacts.data?.pages) || [])
      .flatMap((p) => p.contacts)
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
    let before = "";
    return all.map((c) => {
      // Those without a name come last, whatever they're called by.
      const now = c.name ? letterOf(contactName(c)) : "No name";
      const letter = now === before ? null : now;
      before = now;
      return { c, letter };
    });
  }, [contacts.data, allowed]);
  const open = useCallback(
    (contact: string) => router.push({ pathname: "/contact/[id]", params: { id: contact, branch: id } }),
    [id],
  );

  const choices: AddChoice[] = [
    ...(branch?.permissions.includes("contacts.edit")
      ? [
          {
            title: "New contact",
            detail: "Type a name and a number",
            icon: UserPlus,
            sf: "person.badge.plus" as const,
            onPress: () => router.push({ pathname: "/edit-contact", params: { branch: id } }),
          },
        ]
      : []),
    ...(branch?.permissions.includes("contacts.import")
      ? [
          {
            title: "Import from this phone",
            detail: "Pick customers from the phone's contacts",
            icon: Smartphone,
            sf: "iphone" as const,
            onPress: () => router.push({ pathname: "/import-contacts", params: { branch: id } }),
          },
        ]
      : []),
  ];
  const everyone = !q && !tag;

  return (
    <>
      <Stack.Screen options={{ title: "Contacts" }} />
      <ListMenu label="Add contacts" icon="add" choices={choices} />
      {allowed ? (
        <SearchField placeholder="Name, number or email" placement="stacked" onChange={setTyped} />
      ) : null}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.c.id}
        renderItem={({ item }) => (
          <ContactRow contact={item.c} letter={item.letter} tags={tags} onPress={open} />
        )}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: Platform.OS === "web" ? 110 : 12 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (contacts.hasNextPage && !contacts.isFetchingNextPage) void contacts.fetchNextPage();
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([contacts.refetch(), meta.refetch()]);
              setRefreshing(false);
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ gap: 8 }}>
            {tags.length ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 8, paddingHorizontal: 18, paddingTop: 6 }}
              >
                <Chip label="All" selected={!tag} onPress={() => setTag(null)} />
                {tags.map((t) => (
                  <Chip
                    key={t.id}
                    label={t.name}
                    selected={t.id === tag}
                    onPress={() => setTag(t.id === tag ? null : t.id)}
                  />
                ))}
              </ScrollView>
            ) : null}
            {first?.total ? (
              <Text size="caption" color="mutedForeground" style={{ paddingHorizontal: 20, paddingTop: 4 }}>
                {first.total.toLocaleString()}
                {first.totalCapped ? "+" : ""} {first.total === 1 ? "contact" : "contacts"}
              </Text>
            ) : null}
          </View>
        }
        ListFooterComponent={
          contacts.isFetchingNextPage ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
          ) : undefined
        }
        ListEmptyComponent={
          <View style={{ flex: 1, justifyContent: "center", gap: 18, padding: 40 }}>
            {branch && !allowed ? (
              <Text align="center" color="mutedForeground">
                {`You don't have access to the contacts of ${branch.name}.`}
              </Text>
            ) : contacts.error ? (
              <>
                <Text align="center" color="mutedForeground">
                  {errorText(contacts.error)}
                </Text>
                <Button label="Try again" kind="outline" onPress={() => void contacts.refetch()} />
              </>
            ) : contacts.isPending ? (
              <ActivityIndicator color={colors.mutedForeground} />
            ) : (
              <>
                <Text align="center" color="mutedForeground">
                  {everyone
                    ? "Everyone who writes to you lands here by themselves. You can also add people."
                    : q
                      ? `Nobody found for “${typed.trim()}”.`
                      : "Nobody has this tag yet."}
                </Text>
                {everyone
                  ? choices.map((c, i) => (
                      <Button
                        key={c.title}
                        label={c.title}
                        kind={i ? "outline" : "primary"}
                        onPress={c.onPress}
                      />
                    ))
                  : null}
              </>
            )}
          </View>
        }
      />
    </>
  );
}
