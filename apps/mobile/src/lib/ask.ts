import { Alert } from "react-native";

/** Asks before something that can't be taken back, or shouldn't happen by accident, in the phone's own box. */
export function ask(
  title: string,
  words: string | undefined,
  { yes, danger = false }: { yes: string; danger?: boolean },
  then: () => void,
) {
  Alert.alert(title, words, [
    { text: "Cancel", style: "cancel" },
    { text: yes, style: danger ? "destructive" : "default", onPress: then },
  ]);
}
