import { hoursInShort } from "@relay/core/learn";
import { count } from "@relay/core/numbers";
import { router } from "expo-router";
import { Check, ChevronRight, Sparkles } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Alert, Platform, RefreshControl, ScrollView, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { Choice } from "@/components/choice";
import { Page } from "@/components/page";
import { Row, Rows } from "@/components/rows";
import { Sheet } from "@/components/sheet";
import { Tag } from "@/components/tag";
import { Text } from "@/components/text";
import { type Agent, type Agents, useAgentStatus, useAgents, useGaps, useLessons } from "@/lib/agent";
import { doing, STATUS, WHO, type Who, whoOf } from "@/lib/agent-words";
import { errorText } from "@/lib/api";
import { ask } from "@/lib/ask";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";

/** The branch's AI agent: on or off, who it answers, and teaching it. The rest is on the website. */
export default function AgentPage() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { branch } = useBranch();
  const id = branch?.id ?? "";
  const allowed = !!branch?.permissions.includes("agent.view");
  const agents = useAgents(id, allowed);
  const gaps = useGaps(id, allowed);
  const lessons = useLessons(id, allowed);
  const [refreshing, setRefreshing] = useState(false);
  const d = agents.data;
  const chevron = <ChevronRight size={18} color={colors.mutedForeground} />;
  const open = (gaps.data?.length ?? 0) + (lessons.data?.length ?? 0);
  return (
    <Page title="AI agent">
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          gap: 26,
          paddingHorizontal: 18,
          paddingTop: 6,
          paddingBottom: insets.bottom + 24,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([agents.refetch(), gaps.refetch(), lessons.refetch()]);
              setRefreshing(false);
            }}
          />
        }
      >
        {d?.agents.length ? (
          <>
            {d.agents.map((a) => (
              <AgentCard key={a.id} agent={a} all={d} branch={id} />
            ))}
            <Rows title="Teaching">
              <Row
                title="Questions to answer"
                detail={open ? "Answer once, and it knows next time" : "Nothing open right now"}
                onPress={() => router.push("/agent/questions")}
                end={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {open ? <Text weight="semibold">{count(open)}</Text> : null}
                    {chevron}
                  </View>
                }
              />
              {d.canManage ? (
                <Row
                  title="Teach something new"
                  detail="A question customers ask, and your answer"
                  onPress={() => router.push({ pathname: "/teach", params: { branch: id, from: "new" } })}
                  end={chevron}
                />
              ) : null}
              <Row
                title="Things it knows"
                detail="Answers, files and web pages"
                end={<Text weight="semibold">{count(d.knowledge.ready)}</Text>}
              />
            </Rows>
            <Rows title="This month">
              <Row
                title="Answers left"
                detail={`${count(d.credits.used)} of ${count(d.credits.allowance)} used`}
                end={
                  <Text weight="semibold" color={d.credits.left > 0 ? "foreground" : "destructive"}>
                    {count(Math.max(0, d.credits.left))}
                  </Text>
                }
              />
            </Rows>
            <Text size="small" align="center" color="mutedForeground" style={{ paddingHorizontal: 20 }}>
              Its job, tone and tools are set on the Relay website.
            </Text>
          </>
        ) : (
          <View style={{ flex: 1, justifyContent: "center", gap: 18, padding: 20 }}>
            {agents.error ? (
              <>
                <Text align="center" color="mutedForeground">
                  {errorText(agents.error)}
                </Text>
                <Button label="Try again" kind="outline" onPress={() => void agents.refetch()} />
              </>
            ) : branch && !allowed ? (
              <Text align="center" color="mutedForeground">
                {`You don't have access to the AI agent of ${branch.name}.`}
              </Text>
            ) : d ? (
              <Text align="center" color="mutedForeground">
                This branch has no AI agent yet. Make one on the Relay website; it then shows up here.
              </Text>
            ) : (
              <ActivityIndicator color={colors.mutedForeground} />
            )}
          </View>
        )}
      </ScrollView>
    </Page>
  );
}

/** One agent: what it does now, a switch, and who it answers. */
function AgentCard({ agent: a, all, branch }: { agent: Agent; all: Agents; branch: string }) {
  const colors = useColors();
  const set = useAgentStatus(branch);
  const [choosing, setChoosing] = useState(false);
  const live = a.status === "live";
  // Only one live agent in a branch answers new chats.
  const taken = all.agents.find((x) => x.id !== a.id && x.status === "live" && x.answerUnclaimed);
  const failed = (title: string) => (err: unknown) => Alert.alert(title, errorText(err));

  const pause = () =>
    ask(
      `Pause ${a.name}?`,
      "New messages get no answer from it. Chats it's in now go back to your team when the customer writes again.",
      { yes: "Pause" },
      () => set.mutate({ id: a.id, status: "paused" }, { onError: failed(`${a.name} is still answering`) }),
    );
  const goLive = (who: Who) => {
    setChoosing(false);
    set.mutate(
      { id: a.id, status: "live", answerUnclaimed: who !== "automations", afterHours: who === "closed" },
      { onError: failed(live ? "That isn't saved" : `${a.name} isn't live`) },
    );
  };
  const hours = hoursInShort(all.opening.hours);
  const choices: { who: Who; detail: string }[] = [
    ...(taken
      ? []
      : [
          {
            who: "everyone" as const,
            detail: "When nobody on your team has the chat. It hands over when a person is needed.",
          },
          {
            who: "closed" as const,
            detail: hours ? `Your hours: ${hours}` : "Set your hours on the website first.",
          },
        ]),
    { who: "automations" as const, detail: "Everything else stays with your team." },
  ];

  return (
    <View
      style={{
        gap: 16,
        padding: 18,
        borderRadius: radius.xl,
        borderCurve: "continuous",
        backgroundColor: live ? colors.ai : colors.muted,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <View
          style={{
            width: 52,
            height: 52,
            borderRadius: 26,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: live ? colors.aiForeground : colors.border,
          }}
        >
          <Sparkles size={24} color={live ? colors.ai : colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text size="heading" weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
              {a.name}
            </Text>
            <Tag {...STATUS[a.status]} />
          </View>
          <Text size="small" color="mutedForeground">
            {doing(a)}
          </Text>
        </View>
        {all.canManage && a.status !== "draft" ? (
          <Switch
            value={live}
            disabled={set.isPending}
            onValueChange={(on) => (on ? setChoosing(true) : pause())}
            accessibilityLabel={`${a.name} answers customers`}
            trackColor={{ true: colors.primary, false: colors.input }}
            {...(Platform.OS === "ios" ? {} : { thumbColor: "#ffffff", activeThumbColor: "#ffffff" })}
          />
        ) : null}
      </View>
      {all.canManage && live ? (
        <Button
          label="Change who it answers"
          kind="outline"
          loading={set.isPending}
          onPress={() => setChoosing(true)}
        />
      ) : null}
      <Sheet title={`Who should ${a.name} answer?`} open={choosing} onClose={() => setChoosing(false)}>
        {choices.map((c) => (
          <Choice
            key={c.who}
            icon={Sparkles}
            title={WHO[c.who]}
            detail={c.detail}
            selected={live && whoOf(a) === c.who}
            end={live && whoOf(a) === c.who ? <Check size={20} color={colors.primary} /> : null}
            onPress={() => goLive(c.who)}
          />
        ))}
        {taken ? (
          <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, paddingTop: 8 }}>
            {taken.name} answers new chats in this branch. Pause {taken.name} first to let {a.name} do it.
          </Text>
        ) : null}
      </Sheet>
    </View>
  );
}
