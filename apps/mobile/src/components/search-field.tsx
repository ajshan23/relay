import { Stack } from "expo-router";

/** The phone's own search field. On iOS 26 it grows out of the glass Search button in the tab bar. */
export function SearchField({
  placeholder,
  onChange,
}: {
  placeholder: string;
  onChange: (text: string) => void;
}) {
  return (
    <Stack.SearchBar
      placement="automatic"
      placeholder={placeholder}
      autoCapitalize="none"
      hideWhenScrolling={false}
      onChangeText={(e) => onChange(e.nativeEvent.text)}
      onCancelButtonPress={() => onChange("")}
    />
  );
}
