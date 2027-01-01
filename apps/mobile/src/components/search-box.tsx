import { Search } from "lucide-react-native";
import type { ReactNode } from "react";
import { TextInput, type TextInputProps, View } from "react-native";
import { fonts, radius, useColors } from "@/lib/theme";

/** A field to look for something, where the phone's own search field has no place. */
export function SearchBox({
  placeholder,
  end,
  ...input
}: TextInputProps & { placeholder: string; end?: ReactNode }) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 14,
        height: 46,
        borderRadius: radius.full,
        backgroundColor: colors.muted,
      }}
    >
      <Search size={17} color={colors.mutedForeground} />
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        selectionColor={colors.primary}
        autoCapitalize="none"
        autoCorrect={false}
        {...input}
        style={{
          flex: 1,
          minWidth: 0,
          height: 46,
          outlineWidth: 0,
          fontFamily: fonts.regular,
          fontSize: 16,
          color: colors.foreground,
        }}
      />
      {end}
    </View>
  );
}
