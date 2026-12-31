import Constants from "expo-constants";
import { Check } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { RelayMark } from "@/components/relay-mark";
import { Row, Rows } from "@/components/rows";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { signOut } from "@/lib/auth";
import { useBranch, useCounts, useMe } from "@/lib/me";
import { IS_LIVE, SERVER_URL } from "@/lib/server";
import { useColors } from "@/lib/theme";

/** The first screen after signing in: the business, its branches, how many chats wait, and the account. */
export default function Home() {
  const colors = useColors();
  const me = useMe();
  const { branch, branches, choose } = useBranch();
  const counts = useCounts(branch?.id);
  const [refreshing, setRefreshing] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function refresh() {
    setRefreshing(true);
    await Promise.all([me.refetch(), branch ? counts.refetch() : null]);
    setRefreshing(false);
  }

  async function leave() {
    setLeaving(true);
    await signOut();
    setLeaving(false);
  }

  const number = (n: number | undefined) =>
    counts.isError ? (
      <Text color="mutedForeground">–</Text>
    ) : n === undefined ? (
      <ActivityIndicator size="small" color={colors.mutedForeground} />
    ) : (
      <Text weight="semibold">{n}</Text>
    );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 28, flexGrow: 1 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.mutedForeground} />
        }
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <RelayMark size={36} />
          <Text size="title" weight="semibold" accessibilityRole="header" style={{ flex: 1 }}>
            {me.data?.organization?.name ?? "Relay"}
          </Text>
        </View>

        {me.isPending ? <ActivityIndicator color={colors.mutedForeground} /> : null}

        {me.isError && !me.data ? (
          <View style={{ gap: 12 }}>
            <Text color="destructive">{errorText(me.error)}</Text>
            <Button label="Try again" kind="outline" onPress={() => void me.refetch()} />
          </View>
        ) : null}

        {me.data && !me.data.organization ? (
          <Text color="mutedForeground">
            This account isn't part of a business yet. Set one up on the Relay website, or ask your team to
            invite you, then pull down to refresh.
          </Text>
        ) : null}

        {branches.length > 1 ? (
          <Rows title="Branch">
            {branches.map((b) => (
              <Row
                key={b.id}
                title={b.name}
                detail={b.role}
                selected={b.id === branch?.id}
                onPress={() => choose(b.id)}
                end={b.id === branch?.id ? <Check size={20} color={colors.primary} /> : null}
              />
            ))}
          </Rows>
        ) : null}

        {branch ? (
          <Rows title={branches.length > 1 ? `Chats in ${branch.name}` : "Chats"}>
            <Row title="Unread" end={number(counts.data?.unread)} />
            <Row title="Needs you" end={number(counts.data?.needs_you)} />
            <Row title="Yours" end={number(counts.data?.mine)} />
            <Row title="Open" end={number(counts.data?.open)} />
          </Rows>
        ) : null}
        {branch && counts.isError ? (
          <Text size="small" color="destructive" style={{ marginTop: -16 }}>
            {errorText(counts.error)}
          </Text>
        ) : null}

        <View style={{ gap: 12 }}>
          {me.data ? (
            <Rows title="Signed in as">
              <Row title={me.data.user.name || me.data.user.email} detail={me.data.user.email} />
            </Rows>
          ) : null}
          <Button
            label="Sign out"
            kind="outline"
            tone="danger"
            loading={leaving}
            onPress={() => void leave()}
          />
        </View>

        <Text size="small" color="mutedForeground" align="center" style={{ marginTop: "auto" }}>
          Version {Constants.expoConfig?.version}
          {IS_LIVE ? "" : ` · ${SERVER_URL}`}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}
