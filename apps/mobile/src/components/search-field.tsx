import { Stack } from "expo-router";

/** The phone's own search field. On iOS 26 it grows out of the glass Search button in the tab bar. */
export function SearchField({
  placeholder,
  onChange,
  placement = "automatic",
}: {
  placeholder: string;
  /** "stacked": under the title, for a list with its own search. */
  placement?: "automatic" | "stacked";
  onChange: (text: string) => void;
}) {
  return (
    <Stack.SearchBar
      placement={placement}
      placeholder={placeholder}
      autoCapitalize="none"
      hideWhenScrolling={false}
      onChangeText={(e) => onChange(e.nativeEvent.text)}
      onCancelButtonPress={() => onChange("")}
    />
  );
}
