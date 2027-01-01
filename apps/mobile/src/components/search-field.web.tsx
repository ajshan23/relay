import { View } from "react-native";
import { SearchBox } from "./search-box";

/** `pnpm preview` only: stands in for the phone's own search field. */
export function SearchField({
  placeholder,
  onChange,
}: {
  placeholder: string;
  onChange: (text: string) => void;
  placement?: "automatic" | "stacked";
}) {
  return (
    <View style={{ marginHorizontal: 18, marginBottom: 8 }}>
      <SearchBox placeholder={placeholder} onChangeText={onChange} />
    </View>
  );
}
