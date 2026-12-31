import { type ComponentRef, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** A code from an email, one box a digit. It's one real field underneath, so pasting and autofill work. */
export function CodeField({
  length,
  value,
  error,
  disabled,
  onChange,
}: {
  length: number;
  value: string;
  error: string | null;
  disabled: boolean;
  onChange: (digits: string) => void;
}) {
  const colors = useColors();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      <Pressable
        accessible={false}
        onPress={() => input.current?.focus()}
        style={{ flexDirection: "row", gap: 8 }}
      >
        {Array.from({ length }, (_, i) => {
          const next = focused && i === Math.min(value.length, length - 1);
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the boxes never change places
              key={i}
              style={{
                flex: 1,
                height: 60,
                borderRadius: radius.md,
                borderCurve: "continuous",
                borderWidth: 1.5,
                borderColor: error ? colors.destructive : next ? colors.primary : colors.muted,
                backgroundColor: colors.muted,
                alignItems: "center",
                justifyContent: "center",
                opacity: disabled ? 0.6 : 1,
              }}
            >
              <Text size="title" weight="semibold">
                {value[i] ?? ""}
              </Text>
            </View>
          );
        })}
        <TextInput
          ref={input}
          value={value}
          editable={!disabled}
          onChangeText={(text) => onChange(text.replace(/\D/g, "").slice(0, length))}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          accessibilityLabel={`${length}-digit code`}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          autoFocus
          caretHidden
          // Over the boxes but not seen. Not fully clear: iOS ignores what it takes for hidden.
          style={{ position: "absolute", inset: 0, opacity: 0.02, fontSize: 24, color: "transparent" }}
        />
      </Pressable>
      {error ? (
        <Text size="small" color="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
