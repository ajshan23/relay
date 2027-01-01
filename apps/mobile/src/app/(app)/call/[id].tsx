import { clockTime, dayLabel } from "@relay/core/inbox-format";
import { router, useLocalSearchParams } from "expo-router";
import type { ReactNode } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { Page } from "@/components/page";
import { Text } from "@/components/text";
import { VoiceMessage } from "@/components/voice-message";
import { ApiError, errorText } from "@/lib/api";
import { talker, useCall, useKept } from "@/lib/call-log";
import { callLine, type Kept, stillComing } from "@/lib/call-words";
import { callCustomer } from "@/lib/calls";
import { useMe } from "@/lib/me";
import { minutes } from "@/lib/message-words";
import { radius, useBubbles, useColors } from "@/lib/theme";

/** One call: how it went, calling back, and what was kept of it. */
export default function CallPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const me = useMe().data?.user.id;
  const call = useCall(id);
  const kept = useKept(id);
  const c = call.data;
  const line = c && callLine({ ...c, by: talker(c) }, me);
  const gone = call.error instanceof ApiError && call.error.status === 404;
  return (
    <Page>
      <ScrollView
        contentContainerStyle={{ gap: 26, paddingHorizontal: 18, paddingBottom: insets.bottom + 30 }}
      >
        {c && line ? (
          <>
            <View style={{ alignItems: "center", gap: 6 }}>
              <Avatar name={c.contactName} size={92} />
              <Text
                size="title"
                weight="semibold"
                align="center"
                accessibilityRole="header"
                style={{ marginTop: 8 }}
              >
                {c.contactName}
              </Text>
              <Text color={line.missed ? "destructive" : "foreground"}>{line.words}</Text>
              <Text size="small" color="mutedForeground" align="center">
                {[`${dayLabel(c.ringingAt)}, ${clockTime(c.ringingAt)}`, c.channelName]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Button
                  label="Call back"
                  onPress={() => void callCustomer({ conversationId: c.conversationId, name: c.contactName })}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  label="Open chat"
                  kind="outline"
                  onPress={() =>
                    router.push({
                      pathname: "/chat/[id]",
                      params: {
                        id: c.conversationId,
                        ...(c.messageId ? { message: c.messageId, at: String(Date.now()) } : {}),
                      },
                    })
                  }
                />
              </View>
            </View>
            {kept.data && c.status === "ended" ? (
              <WhatWasKept kept={kept.data} them={c.contactName} us={talker(c)?.name ?? "Your team"} />
            ) : null}
          </>
        ) : call.error ? (
          <View style={{ gap: 16, padding: 12 }}>
            <Text color="mutedForeground">
              {gone ? "This call isn't here any more, or you can't open it." : errorText(call.error)}
            </Text>
            {gone ? null : <Button label="Try again" kind="outline" onPress={() => void call.refetch()} />}
          </View>
        ) : (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 60 }} />
        )}
      </ScrollView>
    </Page>
  );
}

function WhatWasKept({ kept: k, them, us }: { kept: Kept; them: string; us: string }) {
  const colors = useColors();
  const bubbles = useBubbles();
  const coming = stillComing(k);
  if (!k.recordingRequested && !k.recording && !k.transcript && !k.summary)
    return (
      <Text size="small" color="mutedForeground" align="center">
        This call wasn't recorded. Recording is a choice for each number: on the website, in Settings,
        Channels.
      </Text>
    );
  return (
    <>
      {k.recording?.status === "stored" ? (
        <Part title="Recording">
          <VoiceMessage
            id={`call-${k.recording.attachmentId}`}
            path={`/api/attachments/${k.recording.attachmentId}`}
            label="the call"
            seconds={k.transcript?.durationSec ?? null}
            wide
            colors={{ ...bubbles.theirs, background: colors.muted }}
          />
        </Part>
      ) : k.recording?.status === "failed" ? (
        <Text size="small" color="mutedForeground">
          The recording couldn't be fetched from WhatsApp.
        </Text>
      ) : null}
      {coming ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <ActivityIndicator size="small" color={colors.mutedForeground} />
          <Text size="small" color="mutedForeground" style={{ flex: 1 }}>
            The rest comes from WhatsApp about a minute after the call.
          </Text>
        </View>
      ) : null}
      {k.summary ? (
        <Part title="Summary" ai>
          <Text>{k.summary.text}</Text>
          {k.summary.nextSteps.map((s) => (
            <View key={s} style={{ flexDirection: "row", gap: 9 }}>
              <Text color="aiForeground">•</Text>
              <Text style={{ flex: 1 }}>{s}</Text>
            </View>
          ))}
        </Part>
      ) : null}
      {k.transcript ? (
        <Part title="What was said">
          {k.transcript.lines.length ? (
            k.transcript.lines.map((l) => (
              <View key={`${l.start}-${l.speaker}`} style={{ gap: 1 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
                  <Text
                    size="small"
                    weight="semibold"
                    color={l.speaker === "business" ? "primary" : "foreground"}
                  >
                    {l.speaker === "business" ? us : them}
                  </Text>
                  <Text size="caption" color="mutedForeground" style={{ fontVariant: ["tabular-nums"] }}>
                    {minutes(l.start)}
                  </Text>
                </View>
                <Text selectable>{l.text}</Text>
              </View>
            ))
          ) : (
            <Text color="mutedForeground">Nothing could be written down from this call.</Text>
          )}
        </Part>
      ) : null}
    </>
  );
}

function Part({ title, ai = false, children }: { title: string; ai?: boolean; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 8 }}>
      <Text
        size="caption"
        weight="medium"
        color="mutedForeground"
        accessibilityRole="header"
        style={{ paddingHorizontal: 16 }}
      >
        {title}
      </Text>
      <View
        style={{
          gap: 12,
          padding: 16,
          borderRadius: radius.xl,
          borderCurve: "continuous",
          backgroundColor: ai ? colors.ai : colors.muted,
        }}
      >
        {children}
      </View>
    </View>
  );
}
