import { Search } from "lucide-react-native";
import { TextInput, View } from "react-native";
import { fonts, radius, useColors } from "@/lib/theme";

/** `pnpm preview` only: stands in for the phone's own search field. */
export function SearchField({
  placeholder,
  onChange,
}: {
  placeholder: string;
  onChange: (text: string) => void;
}) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginHorizontal: 18,
        marginBottom: 8,
        paddingHorizontal: 14,
        height: 44,
        borderRadius: radius.full,
        backgroundColor: colors.muted,
      }}
    >
      <Search size={17} color={colors.mutedForeground} />
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        onChangeText={onChange}
        style={{
          flex: 1,
          minWidth: 0,
          height: 44,
          outlineWidth: 0,
          fontFamily: fonts.regular,
          fontSize: 16,
          color: colors.foreground,
        }}
      />
    </View>
  );
}
