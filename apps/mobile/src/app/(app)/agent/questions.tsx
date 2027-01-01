import { listTime } from "@relay/core/inbox-format";
import { router } from "expo-router";
import { CircleCheck } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { Page } from "@/components/page";
import { Text } from "@/components/text";
import { type Gap, type Lesson, useAgents, useGaps, useLessons, useSkip } from "@/lib/agent";
import { errorText } from "@/lib/api";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";

/** What customers asked and the agent couldn't answer, and answers the team gives again and again. */
export default function AgentQuestions() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { branch } = useBranch();
  const id = branch?.id ?? "";
  const allowed = !!branch?.permissions.includes("agent.view");
  const agents = useAgents(id, allowed);
  const gaps = useGaps(id, allowed);
  const lessons = useLessons(id, allowed);
  const [refreshing, setRefreshing] = useState(false);
  const canManage = !!agents.data?.canManage;
  const nothing = gaps.data && !gaps.data.length && !lessons.data?.length;
  return (
    <Page title="Questions to answer">
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          gap: 12,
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
              await Promise.all([gaps.refetch(), lessons.refetch()]);
              setRefreshing(false);
            }}
          />
        }
      >
        {gaps.data?.length ? (
          <>
            <Title words="Customers asked, and it didn't know" />
            {gaps.data.map((g) => (
              <GapCard key={g.id} gap={g} branch={id} canManage={canManage} />
            ))}
          </>
        ) : null}
        {lessons.data?.length ? (
          <>
            <Title words="Your team often says this" top={!!gaps.data?.length} />
            {lessons.data.map((l) => (
              <LessonCard key={l.id} lesson={l} branch={id} canManage={canManage} />
            ))}
          </>
        ) : null}
        {nothing || !gaps.data ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 24 }}>
            {nothing ? (
              <>
                <CircleCheck size={38} color={colors.good} />
                <Text align="center" color="mutedForeground">
                  Nothing to answer. When a customer asks something the AI agent doesn't know, it shows up
                  here.
                </Text>
              </>
            ) : gaps.error ? (
              <>
                <Text align="center" color="mutedForeground">
                  {errorText(gaps.error)}
                </Text>
                <Button label="Try again" kind="outline" onPress={() => void gaps.refetch()} />
              </>
            ) : (
              <ActivityIndicator color={colors.mutedForeground} />
            )}
          </View>
        ) : null}
      </ScrollView>
    </Page>
  );
}

const Title = ({ words, top = false }: { words: string; top?: boolean }) => (
  <Text
    size="caption"
    weight="medium"
    color="mutedForeground"
    accessibilityRole="header"
    style={{ paddingHorizontal: 18, marginTop: top ? 16 : 0 }}
  >
    {words}
  </Text>
);

function Card({
  question,
  children,
  from,
  id,
  branch,
  canManage,
  answer,
}: {
  question: string;
  children?: ReactNode;
  from: "gap" | "lesson";
  id: string;
  branch: string;
  canManage: boolean;
  /** The suggested one, to start from. */
  answer?: string;
}) {
  const colors = useColors();
  const skip = useSkip(branch);
  return (
    <View
      style={{
        gap: 10,
        padding: 18,
        borderRadius: radius.xl,
        borderCurve: "continuous",
        backgroundColor: colors.muted,
      }}
    >
      <Text weight="semibold" selectable>
        {question}
      </Text>
      {children}
      {canManage ? (
        <View style={{ flexDirection: "row", gap: 10, paddingTop: 2 }}>
          <View style={{ flex: 1 }}>
            <Button
              label="Leave it"
              kind="outline"
              loading={skip.isPending}
              onPress={() =>
                skip.mutate(
                  { from, id },
                  { onError: (err) => Alert.alert("That didn't work", errorText(err)) },
                )
              }
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              label={from === "gap" ? "Answer" : "Use this"}
              disabled={skip.isPending}
              onPress={() =>
                router.push({
                  pathname: "/teach",
                  params: { branch, from, id, question, ...(answer ? { answer } : {}) },
                })
              }
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function GapCard({ gap: g, branch, canManage }: { gap: Gap; branch: string; canManage: boolean }) {
  const chat = g.conversationId;
  return (
    <Card question={g.question} from="gap" id={g.id} branch={branch} canManage={canManage}>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Text size="small" color="mutedForeground">
          {listTime(g.createdAt)}
        </Text>
        {chat ? (
          <>
            <Text size="small" color="mutedForeground">
              ·
            </Text>
            <Pressable
              accessibilityRole="link"
              hitSlop={8}
              onPress={() => router.push({ pathname: "/chat/[id]", params: { id: chat } })}
            >
              <Text size="small" weight="medium" color="primary">
                Open the chat
              </Text>
            </Pressable>
          </>
        ) : null}
      </View>
    </Card>
  );
}

function LessonCard({
  lesson: l,
  branch,
  canManage,
}: {
  lesson: Lesson;
  branch: string;
  canManage: boolean;
}) {
  const notes = [
    `Said in ${l.chats} chats.`,
    l.flags.includes("varies") ? "Your team gave different answers; this is the newest." : null,
    l.flags.includes("old") ? "Last said over 3 months ago. Is it still right?" : null,
    l.agentAnswer ? `The AI agent says now: “${l.agentAnswer}”` : null,
  ].filter(Boolean);
  return (
    <Card
      question={l.question}
      from="lesson"
      id={l.id}
      branch={branch}
      canManage={canManage}
      answer={l.answer}
    >
      <Text selectable>{l.answer}</Text>
      <Text size="small" color="mutedForeground">
        {notes.join(" ")}
      </Text>
    </Card>
  );
}
