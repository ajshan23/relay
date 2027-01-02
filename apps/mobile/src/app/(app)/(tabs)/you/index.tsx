import Constants from "expo-constants";
import { router, Stack } from "expo-router";
import { Check, ChevronRight } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Alert, Linking, Platform, RefreshControl, ScrollView, View } from "react-native";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { LockSheet } from "@/components/lock-sheet";
import { Row, Rows } from "@/components/rows";
import { Tag } from "@/components/tag";
import { Text } from "@/components/text";
import { useAgents } from "@/lib/agent";
import { doing, STATUS } from "@/lib/agent-words";
import { errorText } from "@/lib/api";
import { signOut } from "@/lib/auth";
import { useDemo } from "@/lib/demo";
import { useLock } from "@/lib/lock";
import { LOCK_AFTER } from "@/lib/lock-rules";
import { useBranch, useMe } from "@/lib/me";
import { usePush } from "@/lib/push";
import { HELP_EMAIL, IS_LIVE, SERVER_URL, SITE_URL } from "@/lib/server";
import { radius, useColors } from "@/lib/theme";

const LINKS = [
  { title: "Get help", url: `mailto:${HELP_EMAIL}` },
  { title: "Privacy Policy", url: `${SITE_URL}/privacy` },
  { title: "Terms", url: `${SITE_URL}/terms` },
  { title: "Delete your account", url: `${SITE_URL}/data-deletion` },
];

/** Who's signed in, their business, and which branch is on screen. */
export default function You() {
  const colors = useColors();
  const me = useMe();
  const push = usePush();
  const { branch, branches, choose } = useBranch();
  const agents = useAgents(branch?.id ?? "", !!branch?.permissions.includes("agent.view")).data?.agents;
  // The one that answers customers, when a branch has more.
  const agent = agents?.find((a) => a.status === "live") ?? agents?.[0];
  const lock = useLock();
  const demo = useDemo();
  const [locking, setLocking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const user = me.data?.user;
  const role = branch?.role;
  return (
    <>
      <Stack.Screen options={{ title: "You" }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          gap: 30,
          paddingHorizontal: 18,
          paddingTop: 10,
          paddingBottom: Platform.OS === "web" ? 120 : 24,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await me.refetch();
              setRefreshing(false);
            }}
          />
        }
      >
        {demo ? (
          <View
            style={{
              gap: 3,
              padding: 16,
              borderRadius: radius.xl,
              borderCurve: "continuous",
              backgroundColor: colors.warningSoft,
            }}
          >
            <Text weight="semibold" color="warning">
              This is sample data
            </Text>
            <Text size="small" color="warning">
              Try everything. Nothing is sent to anyone, and it starts fresh when you open the app again.
            </Text>
          </View>
        ) : null}
        {me.isPending ? <ActivityIndicator color={colors.mutedForeground} /> : null}
        {me.isError && !me.data ? (
          <View style={{ gap: 14 }}>
            <Text color="mutedForeground">{errorText(me.error)}</Text>
            <Button label="Try again" kind="outline" onPress={() => void me.refetch()} />
          </View>
        ) : null}

        {user ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
            <Avatar name={user.name || user.email} size={68} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text size="title" weight="semibold" numberOfLines={1}>
                {user.name || user.email}
              </Text>
              <Text size="small" color="mutedForeground" numberOfLines={1}>
                {user.email}
              </Text>
            </View>
          </View>
        ) : null}

        {me.data?.organization ? (
          <Rows title="Business">
            <Row
              title={me.data.organization.name}
              detail={branches.length === 1 ? branch?.name : null}
              end={
                role ? (
                  <Text size="small" color="mutedForeground">
                    {role}
                  </Text>
                ) : null
              }
            />
            {branch?.permissions.includes("branches.edit") ? (
              <Row
                title="Your place"
                detail={
                  branch.place ? (branch.place.address ?? branch.place.name) : "To send customers the way"
                }
                onPress={() => router.push({ pathname: "/place", params: { branch: branch.id } })}
                end={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {branch.place ? null : <Text color="mutedForeground">Add</Text>}
                    <ChevronRight size={18} color={colors.mutedForeground} />
                  </View>
                }
              />
            ) : null}
          </Rows>
        ) : me.data ? (
          <Text color="mutedForeground">
            This account isn't part of a business yet. Set one up on the Relay website, or ask your team to
            invite you, then pull down to refresh.
          </Text>
        ) : null}

        {branches.length > 1 ? (
          <Rows title="Branch on this phone">
            {branches.map((b) => (
              <Row
                key={b.id}
                title={b.name}
                selected={b.id === branch?.id}
                onPress={() => choose(b.id)}
                end={
                  b.id === branch?.id ? <Check size={20} color={colors.primary} strokeWidth={2.5} /> : null
                }
              />
            ))}
          </Rows>
        ) : null}

        {agent ? (
          <Rows title="AI agent">
            <Row
              title={agent.name}
              detail={doing(agent)}
              onPress={() => router.push("/agent")}
              end={
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Tag {...STATUS[agent.status]} />
                  <ChevronRight size={18} color={colors.mutedForeground} />
                </View>
              }
            />
          </Rows>
        ) : null}

        <Rows title="Chats">
          <Row
            title="Calls"
            onPress={() => router.push("/calls")}
            end={<ChevronRight size={18} color={colors.mutedForeground} />}
          />
          <Row
            title="Starred messages"
            onPress={() => router.push("/starred")}
            end={<ChevronRight size={18} color={colors.mutedForeground} />}
          />
          <Row
            title="Quick replies"
            onPress={() => router.push("/quick-replies")}
            end={<ChevronRight size={18} color={colors.mutedForeground} />}
          />
        </Rows>

        <Rows title="This phone">
          <Row
            title="Notifications"
            onPress={() => router.push("/you/notifications")}
            end={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text size="small" color="mutedForeground">
                  {push.settings === undefined
                    ? ""
                    : push.allowed !== "granted" || !push.settings || push.settings.when === "off"
                      ? "Off"
                      : push.settings.when === "all"
                        ? "Every message"
                        : "When needed"}
                </Text>
                <ChevronRight size={18} color={colors.mutedForeground} />
              </View>
            }
          />
          <Row
            title="Lock"
            detail={lock.setting ? "Only you can open Relay here" : null}
            onPress={() => setLocking(true)}
            end={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text color="mutedForeground">
                  {LOCK_AFTER.find((x) => x.seconds === lock.setting?.after)?.label ?? "Off"}
                </Text>
                <ChevronRight size={18} color={colors.mutedForeground} />
              </View>
            }
          />
        </Rows>

        <Rows title="Relay">
          {LINKS.map(({ title, url }) => (
            <Row
              key={title}
              title={title}
              onPress={() =>
                void Linking.openURL(url).catch(() => Alert.alert(title, url.replace(/^mailto:/, "")))
              }
              end={<ChevronRight size={18} color={colors.mutedForeground} />}
            />
          ))}
        </Rows>

        <View style={{ gap: 14, marginTop: "auto" }}>
          <Button
            label={demo ? "Leave the sample data" : "Sign out"}
            kind="quiet"
            tone="danger"
            loading={leaving}
            onPress={async () => {
              setLeaving(true);
              await signOut();
              setLeaving(false);
            }}
          />
          <Text size="caption" color="mutedForeground" align="center">
            Relay {Constants.expoConfig?.version}
            {demo ? " · Sample data" : IS_LIVE ? "" : ` · ${SERVER_URL}`}
          </Text>
        </View>
      </ScrollView>
      <LockSheet open={locking} onClose={() => setLocking(false)} />
    </>
  );
}
