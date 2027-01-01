import { change, count, duration, percent, periodLabel } from "@relay/core/numbers";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Platform, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { Row, Rows } from "@/components/rows";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";
import { type Digest, type Period, useDigest } from "@/lib/today";

/** How yesterday or this week went, against the same time before. */
export default function LookBack() {
  const colors = useColors();
  const { period: asked } = useLocalSearchParams<{ period?: string }>();
  const [period, setPeriod] = useState<Period>(asked === "week" ? "week" : "yesterday");
  const { branch } = useBranch();
  const digest = useDigest(branch?.id ?? "", period);
  const d = digest.data;
  return (
    <>
      <Stack.Screen options={{ title: "Look back" }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ flexGrow: 1, gap: 24, paddingBottom: Platform.OS === "web" ? 120 : 24 }}
      >
        <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 18, paddingTop: 6 }}>
          <Chip label="Yesterday" selected={period === "yesterday"} onPress={() => setPeriod("yesterday")} />
          <Chip label="This week" selected={period === "week"} onPress={() => setPeriod("week")} />
        </View>
        {d ? (
          <Report digest={d} before={period === "week" ? "last week" : "the day before"} />
        ) : digest.error ? (
          <View style={{ gap: 18, padding: 40 }}>
            <Text align="center" color="mutedForeground">
              {errorText(digest.error)}
            </Text>
            <Button label="Try again" kind="outline" onPress={() => void digest.refetch()} />
          </View>
        ) : (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
        )}
      </ScrollView>
    </>
  );
}

function Report({ digest: d, before }: { digest: Digest; before: string }) {
  const t = d.totals;
  const p = d.previous;
  const note = (now: number | null, then: number | null, better: "up" | "down" = "up") => {
    const c = change(now, then, { better });
    return c && { words: c.note.replace("the period before", before), trend: c.trend };
  };
  const alone = (x: typeof t) => (x.conversations ? x.aiOnly / x.conversations : 0);
  const figures = [
    { label: "Chats", value: count(t.conversations), note: note(t.conversations, p.conversations) },
    {
      label: "Answered by the AI agent alone",
      value: percent(t.aiOnly, t.conversations),
      note: note(alone(t), alone(p)),
    },
    {
      label: "Usual time to reply",
      value: duration(t.replyMedianSec),
      note: note(t.replyMedianSec, p.replyMedianSec, "down"),
    },
    { label: "New contacts", value: count(t.newContacts), note: note(t.newContacts, p.newContacts) },
    { label: "Bookings made", value: count(t.bookings), note: note(t.bookings, p.bookings) },
    { label: "Handed to your team", value: count(t.handoffs), note: note(t.handoffs, p.handoffs, "down") },
    { label: "Chats closed", value: count(t.closed), note: note(t.closed, p.closed) },
    {
      label: "Replies to broadcasts",
      value: count(d.broadcasts.replied),
      note: {
        words: d.broadcasts.sent ? `${count(d.broadcasts.sent)} sent` : "None went out",
        trend: "flat" as const,
      },
    },
  ];
  return (
    <>
      <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, marginTop: -8 }}>
        {periodLabel(d.period.from, d.period.to)}, against{" "}
        {periodLabel(d.previousPeriod.from, d.previousPeriod.to)}
      </Text>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-between",
          rowGap: 10,
          paddingHorizontal: 18,
        }}
      >
        {figures.map((f) => (
          <Figure key={f.label} {...f} />
        ))}
      </View>
      <Rows title="Why chats were handed over" inset>
        {d.reasons.length ? (
          d.reasons.map((r) => (
            <Row
              key={r.reason}
              title={r.reason.charAt(0).toUpperCase() + r.reason.slice(1)}
              end={<Text weight="semibold">{count(r.count)}</Text>}
            />
          ))
        ) : (
          <Row title="No chats were handed over" />
        )}
      </Rows>
      <Rows title="Questions the AI agent couldn't answer" inset>
        {d.questions.length ? (
          d.questions.map((q) => (
            <Row
              key={q.question}
              title={q.question}
              end={
                q.count > 1 ? (
                  <Text size="caption" color="mutedForeground">
                    {q.count} times
                  </Text>
                ) : undefined
              }
            />
          ))
        ) : (
          <Row title="It found an answer every time" />
        )}
      </Rows>
    </>
  );
}

function Figure({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: { words: string; trend: "up" | "down" | "flat" } | null;
}) {
  const colors = useColors();
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}${note ? `. ${note.words}` : ""}`}
      style={{
        width: "48.6%",
        gap: 3,
        padding: 15,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: colors.muted,
      }}
    >
      <Text size="title" weight="semibold" style={{ fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
      <Text size="small" color="mutedForeground">
        {label}
      </Text>
      {note ? (
        <Text
          size="caption"
          weight="medium"
          color={note.trend === "up" ? "good" : note.trend === "down" ? "warning" : "mutedForeground"}
        >
          {note.words}
        </Text>
      ) : null}
    </View>
  );
}
