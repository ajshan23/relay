import { HStack, Image, Link, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  containerBackground,
  font,
  foregroundStyle,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";
import { nobody, type WaitingProps } from "@/lib/waiting";

/**
 * Who waits for an answer, on the home and the lock screen. This function runs by itself in the widget: it can use
 * Expo's SwiftUI pieces and what it's given, and nothing else of this file or the app, so its helpers live inside.
 */
const Waiting = (p: WaitingProps, env: WidgetEnvironment) => {
  "widget";
  const dark = env.colorScheme === "dark";
  const ink = dark ? "#f5f5f5" : "#100f0f";
  const quiet = dark ? "#a8a6b0" : "#656565";
  const purple = dark ? "#9f78ff" : "#6941c6";
  const now = env.date ? new Date(env.date).getTime() : p.at;
  const ago = (since: number) => {
    const m = Math.max(0, Math.floor((now - since) / 60000));
    if (m < 1) return "now";
    if (m < 60) return `${m} min`;
    return m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
  };
  // Hours without news from Relay: it doesn't pretend to know.
  const old = p.signedIn && now - p.at > 3 * 3600000;
  const first = p.chats[0];
  const count = p.signedIn ? String(p.waiting) : "–";
  const line = !p.signedIn
    ? "Open Relay to sign in"
    : old
      ? "Open Relay to update"
      : p.waiting === 0
        ? "All answered"
        : first
          ? `Longest ${ago(first.since)}`
          : "waiting";

  if (env.widgetFamily === "accessoryInline")
    return (
      <Text>{p.signedIn ? (p.waiting ? `${p.waiting} waiting in Relay` : "Nobody waits") : "Relay"}</Text>
    );
  if (env.widgetFamily === "accessoryCircular")
    return (
      <VStack spacing={0} modifiers={[containerBackground("clear", "widget"), widgetURL("relay://")]}>
        <Text modifiers={[font({ size: 24, weight: "bold", design: "rounded" }), minimumScaleFactor(0.5)]}>
          {count}
        </Text>
        <Text modifiers={[font({ size: 9, weight: "medium" })]}>waiting</Text>
      </VStack>
    );
  if (env.widgetFamily === "accessoryRectangular")
    return (
      <VStack
        alignment="leading"
        spacing={1}
        modifiers={[containerBackground("clear", "widget"), widgetURL("relay://")]}
      >
        <Text modifiers={[font({ size: 15, weight: "semibold" }), lineLimit(1)]}>
          {p.signedIn ? `${p.waiting} waiting` : "Relay"}
        </Text>
        <Text modifiers={[font({ size: 13 }), lineLimit(1)]}>
          {first?.name && !old ? `${first.name}, ${ago(first.since)}` : line}
        </Text>
      </VStack>
    );

  const number = (
    <VStack alignment="leading" spacing={0}>
      <Image systemName="bubble.left.and.text.bubble.right.fill" size={19} color={purple} />
      <Spacer />
      <Text
        modifiers={[
          font({ size: 46, weight: "bold", design: "rounded" }),
          foregroundStyle(p.waiting > 0 ? purple : ink),
          monospacedDigit(),
          minimumScaleFactor(0.5),
          lineLimit(1),
        ]}
      >
        {count}
      </Text>
      <Text modifiers={[font({ size: 15, weight: "semibold" }), foregroundStyle(ink), lineLimit(1)]}>
        {p.waiting === 1 ? "customer waits" : "customers wait"}
      </Text>
      <Text modifiers={[font({ size: 13 }), foregroundStyle(quiet), lineLimit(1), minimumScaleFactor(0.8)]}>
        {line}
      </Text>
    </VStack>
  );
  const ground = containerBackground(dark ? "#171717" : "#ffffff", "widget");
  const named = p.chats.filter((c) => c.name);
  if (env.widgetFamily !== "systemMedium" || !named.length || old)
    return (
      <HStack modifiers={[ground, widgetURL("relay://")]}>
        {number}
        <Spacer />
      </HStack>
    );
  return (
    <HStack spacing={18} modifiers={[ground, widgetURL("relay://")]}>
      {number}
      <VStack alignment="leading" spacing={9}>
        {named.map((c) => (
          <Link key={c.id} destination={`relay://chat/${c.id}`}>
            <HStack spacing={8}>
              <Text modifiers={[font({ size: 15, weight: "medium" }), foregroundStyle(ink), lineLimit(1)]}>
                {c.name}
              </Text>
              <Spacer />
              <Text modifiers={[font({ size: 13 }), foregroundStyle(quiet), monospacedDigit(), lineLimit(1)]}>
                {ago(c.since)}
              </Text>
            </HStack>
          </Link>
        ))}
      </VStack>
    </HStack>
  );
};

/** The name is the one in app.json. */
export default createWidget<WaitingProps>("RelayWaiting", Waiting, nobody);
