import { bookingTimeLabel } from "@relay/core/bookings";
import { count, percent } from "@relay/core/numbers";
import { router, Stack } from "expo-router";
import {
  AtSign,
  CalendarDays,
  ChevronRight,
  CircleCheck,
  type LucideIcon,
  MessageCircleQuestion,
  Sparkles,
} from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { ListMenu } from "@/components/list-menu";
import { OfflinePill } from "@/components/offline-pill";
import { PushPrompt } from "@/components/push-prompt";
import { Row, Rows } from "@/components/rows";
import { Tag } from "@/components/tag";
import { Text } from "@/components/text";
import { TodayChatRow } from "@/components/today-chat";
import { errorText } from "@/lib/api";
import { useBranch, useMe } from "@/lib/me";
import { type Colors, radius, useColors } from "@/lib/theme";
import { type TodayBooking, type TodayBroadcast, useToday } from "@/lib/today";
import { greeting, listCount } from "@/lib/today-words";

const openChat = (id: string) => router.push({ pathname: "/chat/[id]", params: { id } });
const openList = (list: "waiting" | "handling" | "handled") =>
  router.push({ pathname: "/today/[list]", params: { list } });

/** How many of a long list show before "Show all". */
const FIRST = 5;

/** The first screen: who waits for the team, what the AI agent does, and what's planned today. */
export default function Today() {
  const colors = useColors();
  const me = useMe();
  const user = me.data?.user;
  const { branch } = useBranch();
  const today = useToday(branch?.id ?? "");
  const [refreshing, setRefreshing] = useState(false);
  const d = today.data;
  const error = me.error ?? today.error;
  const now = new Date();
  const manages = !!branch?.permissions.includes("agent.manage");
  return (
    <>
      <Stack.Screen options={{ title: "Today" }} />
      <ListMenu label="" icon="add" choices={[]} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          gap: 26,
          paddingTop: 2,
          paddingBottom: Platform.OS === "web" ? 120 : 24,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([me.refetch(), today.refetch()]);
              setRefreshing(false);
            }}
          />
        }
      >
        <View style={{ gap: 12 }}>
          <Text color="mutedForeground" style={{ paddingHorizontal: 20 }}>
            {greeting(user?.name, now.getHours())} ·{" "}
            {now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}
          </Text>
          <OfflinePill behind={today.isRefetchError} />
          <PushPrompt />
        </View>

        {d ? (
          <>
            <View style={{ gap: 10, paddingHorizontal: 18 }}>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Tile
                  icon={MessageCircleQuestion}
                  value={listCount(d.counts.waiting)}
                  label="Waiting for you"
                  tone={d.counts.waiting ? "warning" : undefined}
                  onPress={() => openList("waiting")}
                />
                <Tile
                  icon={Sparkles}
                  value={listCount(d.counts.handling)}
                  label="AI agent answering"
                  tone={d.counts.handling ? "ai" : undefined}
                  onPress={() => openList("handling")}
                />
              </View>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Tile
                  icon={CircleCheck}
                  value={listCount(d.counts.handled)}
                  label="Done today"
                  onPress={() => openList("handled")}
                />
                {d.counts.mentions || !branch?.permissions.includes("bookings.view") ? (
                  <Tile
                    icon={AtSign}
                    value={count(d.counts.mentions)}
                    label="Notes that mention you"
                    onPress={() =>
                      router.navigate({
                        pathname: "/chats",
                        params: { view: "mentions", at: String(Date.now()) },
                      })
                    }
                  />
                ) : (
                  <Tile icon={CalendarDays} value={count(d.counts.bookings)} label="Bookings today" />
                )}
              </View>
            </View>

            <Section
              title="Waiting longest"
              more={
                d.waiting.length > FIRST
                  ? { label: `See all ${listCount(d.waiting.length)}`, onPress: () => openList("waiting") }
                  : undefined
              }
            >
              {d.waiting.length ? (
                lines(
                  d.waiting
                    .slice(0, FIRST)
                    .map((c) => (
                      <TodayChatRow
                        key={c.id}
                        chat={c}
                        list="waiting"
                        me={user}
                        onPress={() => openChat(c.id)}
                      />
                    )),
                  75,
                  colors,
                )
              ) : (
                <Nothing
                  icon={CircleCheck}
                  title="No one is waiting"
                  words="Every customer has had an answer."
                />
              )}
            </Section>

            {branch?.permissions.includes("bookings.view") ? (
              <Bookings bookings={d.bookings} timezone={d.timezone} now={now} />
            ) : null}

            {d.mira.chats || d.counts.handling ? (
              <Rows title="AI agent today" inset>
                <Figure label="Chats it answered" value={count(d.mira.chats)} />
                <Figure
                  label="Answered without a person"
                  value={percent(d.mira.aiOnly, d.mira.chats)}
                  hint={d.mira.chats ? `${d.mira.aiOnly} of ${d.mira.chats}` : undefined}
                />
                <Figure label="Handed to your team" value={count(d.mira.handedOver)} />
                <Row
                  title="Questions it couldn't answer"
                  onPress={d.mira.questions && manages ? () => router.push("/agent/questions") : undefined}
                  end={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text weight="semibold" style={{ fontVariant: ["tabular-nums"] }}>
                        {count(d.mira.questions)}
                      </Text>
                      {d.mira.questions && manages ? (
                        <ChevronRight size={18} color={colors.mutedForeground} />
                      ) : null}
                    </View>
                  }
                />
                {d.mira.bookings ? <Figure label="Bookings it made" value={count(d.mira.bookings)} /> : null}
                {manages ? (
                  <Row
                    title="Pause or teach it"
                    onPress={() => router.push("/agent")}
                    end={<ChevronRight size={18} color={colors.mutedForeground} />}
                  />
                ) : null}
              </Rows>
            ) : null}

            {d.broadcasts.length ? (
              <Section title="Broadcasts">
                {lines(
                  d.broadcasts.map((b) => <Broadcast key={b.id} broadcast={b} />),
                  18,
                  colors,
                )}
              </Section>
            ) : null}

            {d.canSeeReports ? (
              <Rows title="Look back" inset>
                {(["yesterday", "week"] as const).map((period) => (
                  <Row
                    key={period}
                    title={period === "week" ? "This week" : "Yesterday"}
                    onPress={() => router.push({ pathname: "/look-back", params: { period } })}
                    end={<ChevronRight size={18} color={colors.mutedForeground} />}
                  />
                ))}
              </Rows>
            ) : null}
          </>
        ) : (
          <View style={{ flex: 1, justifyContent: "center", gap: 18, padding: 40 }}>
            {error ? (
              <>
                <Text align="center" color="mutedForeground">
                  {errorText(error)}
                </Text>
                <Button
                  label="Try again"
                  kind="outline"
                  onPress={() => void (me.error ? me.refetch() : today.refetch())}
                />
              </>
            ) : me.data && !branch ? (
              <Text align="center" color="mutedForeground">
                You aren't in a branch yet. Ask your team to add you, then pull down to refresh.
              </Text>
            ) : (
              <ActivityIndicator color={colors.mutedForeground} />
            )}
          </View>
        )}
      </ScrollView>
    </>
  );
}

/** A number with what it counts. Pressing it shows who is behind it. */
function Tile({
  icon: Icon,
  value,
  label,
  tone,
  onPress,
}: {
  icon: LucideIcon;
  value: string;
  label: string;
  /** Coloured while there is something to look at. */
  tone?: "warning" | "ai";
  onPress?: () => void;
}) {
  const colors = useColors();
  const [background, words]: [keyof Colors, keyof Colors] =
    tone === "warning"
      ? ["warningSoft", "warning"]
      : tone === "ai"
        ? ["ai", "aiForeground"]
        : ["muted", "foreground"];
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={`${label}: ${value}`}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        gap: 8,
        padding: 16,
        borderRadius: radius.xl,
        borderCurve: "continuous",
        backgroundColor: colors[background],
        transform: [{ scale: pressed ? 0.98 : 1 }],
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text size="hero" weight="semibold" color={words} style={{ fontVariant: ["tabular-nums"] }}>
          {value}
        </Text>
        <Icon size={21} color={tone ? colors[words] : colors.mutedForeground} />
      </View>
      <Text size="small" weight="medium" color={tone ? words : "mutedForeground"} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A titled box, with a way to the rest of it. */
function Section({
  title,
  more,
  children,
}: {
  title: string;
  more?: { label: string; onPress: () => void };
  children: ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={{ gap: 8, paddingHorizontal: 18 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12, paddingHorizontal: 18 }}>
        <Text size="caption" weight="medium" color="mutedForeground" accessibilityRole="header">
          {title}
        </Text>
        {more ? (
          <Pressable accessibilityRole="button" hitSlop={10} onPress={more.onPress}>
            <Text size="caption" weight="medium" color="primary">
              {more.label}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View
        style={{
          borderRadius: radius.xl,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: colors.muted,
        }}
      >
        {children}
      </View>
    </View>
  );
}

/** Rows with a line between them. */
const lines = (rows: ReactNode[], indent: number, colors: Colors) =>
  rows.map((row, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: only the lines between the rows; the rows have their own
    <View key={i}>
      {i ? <View style={{ height: 1, marginLeft: indent, backgroundColor: colors.border }} /> : null}
      {row}
    </View>
  ));

function Nothing({ icon: Icon, title, words }: { icon: LucideIcon; title: string; words: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 13, padding: 16 }}>
      <Icon size={24} color={colors.good} />
      <View style={{ flex: 1 }}>
        <Text weight="medium">{title}</Text>
        <Text size="small" color="mutedForeground">
          {words}
        </Text>
      </View>
    </View>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Row
      title={label}
      end={
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          {hint ? (
            <Text size="caption" color="mutedForeground">
              {hint}
            </Text>
          ) : null}
          <Text weight="semibold" style={{ fontVariant: ["tabular-nums"] }}>
            {value}
          </Text>
        </View>
      }
    />
  );
}

const STATUS = {
  booked: { label: "Booked", tone: "ai" },
  confirmed: { label: "Confirmed", tone: "good" },
  arrived: { label: "Arrived", tone: "good" },
  no_show: { label: "Didn't come", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "warning" },
} as const;

/** Today's bookings by time. What's over is quieter; a long day starts at what's next. */
function Bookings({ bookings, timezone, now }: { bookings: TodayBooking[]; timezone: string; now: Date }) {
  const colors = useColors();
  const [all, setAll] = useState(false);
  const over = (b: TodayBooking) => new Date(b.endsAt) < now || b.status === "cancelled";
  const next = bookings.findIndex((b) => !over(b));
  // After the last one, the end of the day.
  const from =
    all || bookings.length <= FIRST
      ? 0
      : Math.min(next < 0 ? bookings.length : next, bookings.length - FIRST);
  const shown = all ? bookings : bookings.slice(from, from + FIRST);
  return (
    <Section
      title="Today's bookings"
      more={
        bookings.length > FIRST
          ? { label: all ? "Show fewer" : `Show all ${bookings.length}`, onPress: () => setAll(!all) }
          : undefined
      }
    >
      {shown.length ? (
        lines(
          shown.map((b) => <Booking key={b.id} booking={b} timezone={timezone} quiet={over(b)} />),
          98,
          colors,
        )
      ) : (
        <View style={{ padding: 16 }}>
          <Text color="mutedForeground">Nothing booked for today.</Text>
        </View>
      )}
    </Section>
  );
}

function Booking({
  booking: b,
  timezone,
  quiet,
}: {
  booking: TodayBooking;
  timezone: string;
  quiet: boolean;
}) {
  const colors = useColors();
  const time = bookingTimeLabel(new Date(b.startsAt), timezone).split(", ").pop();
  const name = b.contactName ?? "Customer";
  const byAgent = b.bookedBy === "ai";
  const chat = b.conversationId;
  return (
    <Pressable
      accessibilityRole={chat ? "button" : "text"}
      accessibilityLabel={`${time}, ${name}, ${b.title}${byAgent ? " by the AI agent" : ""}, ${STATUS[b.status].label}`}
      disabled={!chat}
      onPress={() => chat && openChat(chat)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        backgroundColor: pressed ? colors.border : "transparent",
      })}
    >
      <Text
        size="small"
        weight="semibold"
        color={quiet ? "mutedForeground" : "foreground"}
        style={{ width: 70, fontVariant: ["tabular-nums"] }}
      >
        {time}
      </Text>
      <View style={{ flex: 1 }}>
        <Text weight="medium" color={quiet ? "mutedForeground" : "foreground"} numberOfLines={1}>
          {name}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          {byAgent ? <Sparkles size={13} color={colors.aiForeground} /> : null}
          <Text size="small" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
            {b.title}
          </Text>
        </View>
      </View>
      <Tag tone={STATUS[b.status].tone} label={STATUS[b.status].label} />
    </Pressable>
  );
}

const SENDING: Record<string, string> = {
  sending: "Sending",
  preparing: "Getting ready",
  paused: "Paused",
  scheduled: "Scheduled",
  completed: "Sent",
  stopped: "Stopped",
  failed: "Failed",
};

function Broadcast({ broadcast: b }: { broadcast: TodayBroadcast }) {
  const colors = useColors();
  const part = b.total ? Math.min(1, b.sent / b.total) : 0;
  return (
    <View style={{ gap: 7, paddingHorizontal: 18, paddingVertical: 13 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
        <Text weight="medium" numberOfLines={1} style={{ flex: 1 }}>
          {b.name}
        </Text>
        <Text size="caption" weight="medium" color={b.status === "sending" ? "primary" : "mutedForeground"}>
          {SENDING[b.status] ?? b.status}
        </Text>
      </View>
      {b.total ? (
        <>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
            <View
              style={{
                width: `${part * 100}%`,
                height: 6,
                borderRadius: 3,
                backgroundColor: colors.primary,
              }}
            />
          </View>
          <Text size="caption" color="mutedForeground">
            {count(b.sent)} of {count(b.total)} sent · {count(b.read)} read · {count(b.replied)} replied
          </Text>
        </>
      ) : null}
    </View>
  );
}
