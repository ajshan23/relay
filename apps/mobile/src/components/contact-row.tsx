import { showPhone } from "@relay/core/phone";
import { memo } from "react";
import { Pressable, View } from "react-native";
import { type ContactRow as Contact, contactName, type Tag } from "@/lib/contacts";
import { radius, useColors } from "@/lib/theme";
import { Avatar } from "./avatar";
import { TagPill } from "./tag-pill";
import { Text } from "./text";

/** One customer in the list: who, how to reach them, and their tags. */
export const ContactRow = memo(function ContactRow({
  contact: c,
  letter,
  tags,
  onPress,
}: {
  contact: Contact;
  /** The first one with this letter says it. */
  letter: string | null;
  tags: Tag[];
  onPress: (id: string) => void;
}) {
  const colors = useColors();
  const name = contactName(c);
  const phone = c.phone ?? c.channels.find((x) => x.phone)?.phone ?? null;
  const reach = phone ? showPhone(phone) : c.email;
  const own = tags.filter((t) => c.tagIds.includes(t.id));
  return (
    <>
      {letter ? (
        <Text
          size="caption"
          weight="semibold"
          color="mutedForeground"
          accessibilityRole="header"
          style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 2 }}
        >
          {letter}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[name, reach === name ? null : reach, ...own.map((t) => t.name)]
          .filter(Boolean)
          .join(", ")}
        onPress={() => onPress(c.id)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          marginHorizontal: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: radius.lg,
          borderCurve: "continuous",
          backgroundColor: pressed ? colors.muted : "transparent",
        })}
      >
        <Avatar name={name} channel={c.channels[0]?.type} size={46} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text weight="semibold" numberOfLines={1} style={{ letterSpacing: -0.2 }}>
            {name}
          </Text>
          {reach && reach !== name ? (
            <Text size="small" color="mutedForeground" numberOfLines={1}>
              {reach}
            </Text>
          ) : null}
          {own.length ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingTop: 3 }}>
              {own.slice(0, 2).map((t) => (
                <TagPill key={t.id} name={t.name} colour={t.colour} />
              ))}
              {own.length > 2 ? (
                <Text size="caption" color="mutedForeground">
                  +{own.length - 2}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </Pressable>
    </>
  );
});
