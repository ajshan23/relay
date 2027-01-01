import { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { errorText } from "@/lib/api";
import { type Tag, useAddTag } from "@/lib/contacts";
import { Button } from "./button";
import { Sheet } from "./sheet";
import { TagPill } from "./tag-pill";
import { Text } from "./text";
import { TextField } from "./text-field";

/** Chooses somebody's tags. Nothing changes until Done: a tag can set an automation going. */
export function TagSheet({
  open,
  onClose,
  branch,
  tags,
  canAdd,
  selected,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  branch: string;
  tags: Tag[];
  /** May make new tags for the business. */
  canAdd: boolean;
  selected: string[];
  onDone: (ids: string[]) => void;
}) {
  const [ids, setIds] = useState(selected);
  const [name, setName] = useState("");
  const add = useAddTag(branch);
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts from what they have each time it opens
  useEffect(() => {
    if (open) {
      setIds(selected);
      setName("");
    }
  }, [open]);
  const same = ids.length === selected.length && ids.every((i) => selected.includes(i));
  return (
    <Sheet title="Tags" open={open} onClose={onClose}>
      <View style={{ gap: 18, paddingHorizontal: 20, paddingTop: 4 }}>
        {tags.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {tags.map((t) => (
              <TagPill
                key={t.id}
                name={t.name}
                colour={t.colour}
                selected={ids.includes(t.id)}
                onPress={() =>
                  setIds((all) => (all.includes(t.id) ? all.filter((i) => i !== t.id) : [...all, t.id]))
                }
              />
            ))}
          </View>
        ) : (
          <Text color="mutedForeground">
            {canAdd ? "There are no tags yet." : "There are no tags yet. An owner or admin can add them."}
          </Text>
        )}
        {canAdd ? (
          <View style={{ gap: 10 }}>
            <TextField
              label="New tag"
              placeholder="VIP"
              maxLength={60}
              value={name}
              onChangeText={setName}
              returnKeyType="done"
            />
            {name.trim() ? (
              <Button
                label={`Add “${name.trim()}”`}
                kind="outline"
                loading={add.isPending}
                onPress={() =>
                  add.mutate(name.trim(), {
                    onSuccess: (t) => {
                      setIds((all) => [...all, t.id]);
                      setName("");
                    },
                    onError: (err) => Alert.alert("The tag isn't added", errorText(err)),
                  })
                }
              />
            ) : null}
          </View>
        ) : null}
        <Button
          label="Done"
          onPress={() => {
            if (!same) onDone(ids);
            onClose();
          }}
        />
      </View>
    </Sheet>
  );
}
