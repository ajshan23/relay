import { router, Stack } from "expo-router";
import { useBranch } from "@/lib/me";

/** Over the chats, in the phone's own header: a new chat, and which branch is on screen when there are more. */
export function ListMenu() {
  const { branch, branches, choose } = useBranch();
  if (!branch) return null;
  return (
    <Stack.Toolbar placement="right">
      {branches.length > 1 ? (
        <Stack.Toolbar.Menu title="Branch" accessibilityLabel={`Branch: ${branch.name}. Change`}>
          <Stack.Toolbar.Label>{branch.name}</Stack.Toolbar.Label>
          {branches.map((b) => (
            <Stack.Toolbar.MenuAction key={b.id} isOn={b.id === branch.id} onPress={() => choose(b.id)}>
              {b.name}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      ) : null}
      {branch.permissions.includes("chats.start") ? (
        <Stack.Toolbar.Button
          icon="square.and.pencil"
          accessibilityLabel="New chat"
          onPress={() => router.push("/new-chat")}
        />
      ) : null}
    </Stack.Toolbar>
  );
}
