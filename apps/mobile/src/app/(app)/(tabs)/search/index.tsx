import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";
import { ChatList } from "@/components/chat-list";
import { SearchField } from "@/components/search-field";
import { Text } from "@/components/text";
import { useBranch } from "@/lib/me";

/** What was typed, once the typing stops for a moment. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** Finds a chat by name, number or group in every view of the branch, closed ones too. */
export default function Search() {
  const { branch, branches } = useBranch();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  return (
    <>
      <Stack.Screen options={{ title: "Search" }} />
      <SearchField placeholder="Name, number or group" onChange={setTyped} />
      {q ? (
        <ChatList filter={{ view: "all", q }} empty={`Nothing found for “${q}”.`} />
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ flexGrow: 1, alignItems: "center", padding: 40 }}
        >
          <Text align="center" color="mutedForeground">
            {branches.length > 1 && branch
              ? `Find any chat in ${branch.name}, closed ones too.`
              : "Find any chat, closed ones too."}
          </Text>
        </ScrollView>
      )}
    </>
  );
}
