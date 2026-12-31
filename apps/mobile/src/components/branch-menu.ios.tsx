import { Stack } from "expo-router";
import { useBranch } from "@/lib/me";

/** Which branch is on screen, as the header's own menu. Nothing with one branch. */
export function BranchMenu() {
  const { branch, branches, choose } = useBranch();
  if (branches.length < 2 || !branch) return null;
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Menu title="Branch" accessibilityLabel={`Branch: ${branch.name}. Change`}>
        <Stack.Toolbar.Label>{branch.name}</Stack.Toolbar.Label>
        {branches.map((b) => (
          <Stack.Toolbar.MenuAction key={b.id} isOn={b.id === branch.id} onPress={() => choose(b.id)}>
            {b.name}
          </Stack.Toolbar.MenuAction>
        ))}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );
}
