import { Stack } from "expo-router";
import { useBranch } from "@/lib/me";
import type { AddChoice } from "./list-menu";

/** Over a list, in the phone's own header: adding something, and which branch is on screen when there are more. */
export function ListMenu({
  label,
  icon,
  choices,
}: {
  label: string;
  icon: "write" | "add";
  choices: AddChoice[];
}) {
  const { branch, branches, choose } = useBranch();
  if (!branch) return null;
  const sf = icon === "write" ? "square.and.pencil" : "plus";
  const only = choices.length === 1 ? choices[0] : undefined;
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
      {only ? <Stack.Toolbar.Button icon={sf} accessibilityLabel={label} onPress={only.onPress} /> : null}
      {choices.length > 1 ? (
        <Stack.Toolbar.Menu icon={sf} accessibilityLabel={label}>
          {choices.map((c) => (
            <Stack.Toolbar.MenuAction key={c.title} icon={c.sf} onPress={c.onPress}>
              {c.title}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      ) : null}
    </Stack.Toolbar>
  );
}
