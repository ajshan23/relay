import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { Check, Package } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { ModalScreen } from "@/components/modal-screen";
import { PrivateImage } from "@/components/private-image";
import { SearchBox } from "@/components/search-box";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { errorText } from "@/lib/api";
import {
  type Item,
  type ItemAction,
  itemPhoto,
  MOST_ITEMS,
  useCategories,
  useItems,
  useSendItems,
} from "@/lib/catalog";
import { useChat } from "@/lib/inbox";
import { radius, useColors } from "@/lib/theme";
import { useSettled } from "@/lib/use-settled";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chats"));

const ACTIONS: { action: ItemAction; label: string }[] = [
  { action: "order", label: "Order" },
  { action: "book", label: "Book" },
  { action: "none", label: "No button" },
];

/** Picks from the catalogue and sends it in this chat, with its photo, price and a button to tap. */
export default function SendItems() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const chat = useChat(id).data;
  const branch = chat?.branch?.id ?? "";
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const [category, setCategory] = useState<string | null>(null);
  const items = useItems(branch, q, category);
  const top = (useCategories(branch).data ?? []).filter((c) => !c.parentId);
  const [picked, setPicked] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const [action, setAction] = useState<ItemAction>("order");
  const send = useSendItems(id);

  const found = items.data ?? [];
  // The picked ones stay in sight while looking for the next.
  const rows = [...picked.filter((p) => !found.some((f) => f.id === p.id)), ...found];
  const toggle = (item: Item) => {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    setPicked((all) =>
      all.some((p) => p.id === item.id)
        ? all.filter((p) => p.id !== item.id)
        : all.length < MOST_ITEMS
          ? [...all, item]
          : all,
    );
  };

  return (
    <ModalScreen
      title="Send items"
      detail={picked.length ? `${picked.length} of ${MOST_ITEMS} picked` : (chat?.conversation.title ?? null)}
      footer={
        picked.length ? (
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text size="small" color="mutedForeground" style={{ flex: 1 }}>
                Button
              </Text>
              {ACTIONS.map((a) => (
                <Chip
                  key={a.action}
                  label={a.label}
                  selected={a.action === action}
                  onPress={() => setAction(a.action)}
                />
              ))}
            </View>
            <TextField
              label="A line to go with it"
              placeholder={picked.length > 1 ? "Here's what I found:" : "Optional"}
              value={text}
              onChangeText={setText}
              maxLength={600}
            />
            {send.error ? (
              <Text size="small" color="destructive" accessibilityRole="alert">
                {errorText(send.error)}
              </Text>
            ) : null}
            <Button
              label={picked.length === 1 ? "Send" : `Send ${picked.length} items`}
              loading={send.isPending}
              onPress={() =>
                send.mutate(
                  { itemIds: picked.map((p) => p.id), text: text.trim() || undefined, action },
                  {
                    onSuccess: () => {
                      if (Platform.OS !== "web")
                        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                      back();
                    },
                  },
                )
              }
            />
          </View>
        ) : null
      }
    >
      <View style={{ gap: 10, paddingBottom: 4 }}>
        <View style={{ paddingHorizontal: 18 }}>
          <SearchBox placeholder="Search your catalogue" value={typed} onChangeText={setTyped} />
        </View>
        {top.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8, paddingHorizontal: 18 }}
          >
            <Chip label="All" selected={!category} onPress={() => setCategory(null)} />
            {top.map((c) => (
              <Chip
                key={c.id}
                label={c.name}
                selected={c.id === category}
                onPress={() => setCategory(c.id === category ? null : c.id)}
              />
            ))}
          </ScrollView>
        ) : null}
      </View>
      <FlatList
        data={rows}
        keyExtractor={(i) => i.id}
        extraData={picked}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingVertical: 6 }}
        renderItem={({ item }) => {
          const on = picked.some((p) => p.id === item.id);
          return (
            <ItemRow
              item={item}
              branch={branch}
              picked={on}
              off={!on && picked.length >= MOST_ITEMS}
              onPress={() => toggle(item)}
            />
          );
        }}
        ListEmptyComponent={
          items.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 30 }} />
          ) : (
            <Text align="center" color="mutedForeground" style={{ padding: 30 }}>
              {items.error
                ? errorText(items.error)
                : q || category
                  ? "Nothing matches."
                  : "Your catalogue is empty. Add items on the Relay website, under AI agent."}
            </Text>
          )
        }
      />
    </ModalScreen>
  );
}

function ItemRow({
  item: i,
  branch,
  picked,
  off,
  onPress,
}: {
  item: Item;
  branch: string;
  picked: boolean;
  off: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const about = [i.priceText ?? "Price on request", i.details[0]].filter(Boolean).join(" · ");
  const photo = { width: 54, height: 54, borderRadius: radius.md, backgroundColor: colors.muted } as const;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={`${i.title}, ${about}`}
      accessibilityState={{ checked: picked, disabled: off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 20,
        paddingVertical: 9,
        opacity: off ? 0.45 : 1,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      {i.primaryMediaId ? (
        <PrivateImage path={itemPhoto(branch, i.primaryMediaId)} contentFit="cover" style={photo} />
      ) : (
        <View style={[photo, { alignItems: "center", justifyContent: "center" }]}>
          <Package size={22} color={colors.mutedForeground} />
        </View>
      )}
      <View style={{ flex: 1, gap: 1 }}>
        <Text weight="medium" numberOfLines={2}>
          {i.title}
        </Text>
        <Text size="small" color="mutedForeground" numberOfLines={1}>
          {about}
        </Text>
      </View>
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          borderWidth: picked ? 0 : 2,
          borderColor: colors.input,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: picked ? colors.primary : "transparent",
        }}
      >
        {picked ? <Check size={16} color={colors.primaryForeground} strokeWidth={3} /> : null}
      </View>
    </Pressable>
  );
}
