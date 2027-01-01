import { phoneCountries, showPhone } from "@relay/core/phone";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { Check, ChevronDown, CircleCheck, Contact, TriangleAlert } from "lucide-react-native";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  View,
} from "react-native";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { ModalScreen } from "@/components/modal-screen";
import { Row } from "@/components/rows";
import { SearchBox } from "@/components/search-box";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { ApiError, errorText, Unreachable } from "@/lib/api";
import { useBusinessPhone, useImportPeople } from "@/lib/contacts";
import { useBranch } from "@/lib/me";
import { askContacts, contactsAccess, readContacts, shareMoreContacts } from "@/lib/phone-contacts";
import { countryName, flagOf, homeCountry, needsCountry, type Person, toPeople } from "@/lib/phone-people";
import { useColors } from "@/lib/theme";

const close = () => (router.canGoBack() ? router.back() : router.replace("/contacts"));
const many = (n: number, one: string, more: string) => `${n.toLocaleString()} ${n === 1 ? one : more}`;

/** Adds people from the phone's own contacts: only those who are picked leave the phone. */
export default function ImportContacts() {
  const { branch } = useLocalSearchParams<{ branch: string }>();
  const colors = useColors();
  const place = useBranch().branches.find((b) => b.id === branch)?.name;
  const access = useQuery({ queryKey: ["phone-contacts", "access"], queryFn: contactsAccess, staleTime: 0 });
  const may = access.data === "all" || access.data === "some";
  // Nothing of the phone's contacts is kept once this screen is gone.
  const entries = useQuery({
    queryKey: ["phone-contacts", "entries"],
    queryFn: readContacts,
    enabled: may,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const again = () => Promise.all([access.refetch(), ...(may ? [entries.refetch()] : [])]);
  // It can be allowed in the phone's settings while Relay waits in the background.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asks whatever is current when it comes back
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void access.refetch();
    });
    return () => sub.remove();
  }, []);

  if (access.data === "ask" || access.data === "denied")
    return (
      <Message
        icon={<Contact size={40} color={colors.primary} />}
        title={access.data === "ask" ? "Pick customers from your phone" : "Relay can't see your contacts"}
        words={
          access.data === "ask"
            ? `Your phone asks next if Relay may see your contacts. Then you pick who to add${place ? ` to ${place}` : ""}. Only the people you pick are sent to Relay, and your team will see them.`
            : "Allow Contacts for Relay in your phone's settings, then come back here."
        }
      >
        {access.data === "ask" ? (
          <Button label="Continue" onPress={() => void askContacts().then(() => access.refetch())} />
        ) : (
          <Button label="Open settings" onPress={() => void Linking.openSettings()} />
        )}
      </Message>
    );
  if (!entries.data)
    return (
      <ModalScreen title="Import from this phone" detail={place}>
        {entries.error || access.error ? (
          <View style={{ gap: 16, padding: 24 }}>
            <Text color="mutedForeground">The phone's contacts can't be read right now.</Text>
            <Button label="Try again" kind="outline" onPress={() => void again()} />
          </View>
        ) : (
          <ActivityIndicator style={{ padding: 40 }} />
        )}
      </ModalScreen>
    );
  return (
    <Picker
      branch={branch}
      place={place}
      entries={entries.data}
      onMore={
        access.data === "some" ? () => void shareMoreContacts().then(() => entries.refetch()) : undefined
      }
    />
  );
}

function Picker({
  branch,
  place,
  entries,
  onMore,
}: {
  branch: string;
  place?: string;
  entries: Awaited<ReturnType<typeof readContacts>>;
  /** The phone shared only some of its contacts: share others. */
  onMore?: () => void;
}) {
  const colors = useColors();
  const ours = useBusinessPhone(branch).data ?? null;
  const guess = useMemo(
    () => homeCountry(ours, entries, Intl.DateTimeFormat().resolvedOptions().locale),
    [ours, entries],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const country = chosen ?? guess;
  const { people, without } = useMemo(() => toPeople(entries, country), [entries, country]);
  const short = useMemo(() => needsCountry(entries), [entries]);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [rename, setRename] = useState(false);
  const [asking, setAsking] = useState(false);
  const { run, part } = useImportPeople(branch);

  const q = typed.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  const shown = q
    ? people.filter(
        (p) =>
          p.name?.toLowerCase().includes(q) ||
          p.email?.includes(q) ||
          (digits.length >= 3 && p.phone?.includes(digits)),
      )
    : people;
  const all = shown.length > 0 && shown.every((p) => picked.has(p.id));
  // Another country can make a number unreadable, and its person go.
  const going = people.filter((p) => picked.has(p.id));

  const pick = (ids: string[], on: boolean) => {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    setPicked((now) => {
      const next = new Set(now);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  };

  if (run.data) {
    const r = run.data;
    const added = r.created;
    const why = r.errors.find((e) => e.reason)?.reason;
    return (
      <Message
        icon={
          r.status === "done" ? (
            <CircleCheck size={44} color={colors.good} />
          ) : (
            <TriangleAlert size={40} color={colors.warning} />
          )
        }
        title={
          added
            ? many(added, "person added", "people added")
            : r.status === "done"
              ? "They were all there already"
              : "Not everybody was added"
        }
        words={[
          r.skipped ? `${many(r.skipped, "was", "were")} in Relay already and stayed as they are.` : null,
          r.updated ? `${many(r.updated, "was", "were")} in Relay already and got the phone's name.` : null,
          r.failed ? `${many(r.failed, "couldn't", "couldn't")} be added. ${why ?? ""}` : null,
          r.status === "failed" ? "It stopped before the end. Try again: nobody is added twice." : null,
          "Nobody got a message.",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <Button label="See contacts" onPress={close} />
        <Button
          label="Add more"
          kind="plain"
          onPress={() => {
            setPicked(new Set());
            run.reset();
          }}
        />
      </Message>
    );
  }

  const error = run.error
    ? run.error instanceof ApiError || run.error instanceof Unreachable
      ? errorText(run.error)
      : "They couldn't be added. Try again: nobody is added twice."
    : null;
  return (
    <ModalScreen
      title="Import from this phone"
      detail={place ? `To ${place}` : null}
      footer={
        <View style={{ gap: 10 }}>
          {error ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          {going.length && !run.isPending ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Text size="small" color="mutedForeground" style={{ flex: 1 }}>
                Use the phone's names for people who are in Relay already
              </Text>
              <Switch
                value={rename}
                onValueChange={setRename}
                accessibilityLabel="Use the phone's names for people who are in Relay already"
                trackColor={{ true: colors.primary, false: colors.input }}
                {...(Platform.OS === "ios" ? {} : { thumbColor: "#ffffff", activeThumbColor: "#ffffff" })}
              />
            </View>
          ) : null}
          <Button
            label={
              run.isPending
                ? part
                  ? `Adding… ${Math.round(part * 100)}%`
                  : "Adding…"
                : going.length
                  ? `Add ${many(going.length, "person", "people")}`
                  : "Pick who to add"
            }
            disabled={!going.length}
            loading={run.isPending}
            onPress={() => run.mutate({ people: going, rename })}
          />
        </View>
      }
    >
      <View pointerEvents={run.isPending ? "none" : "auto"} style={{ flex: 1 }}>
        <View style={{ gap: 10, paddingHorizontal: 18, paddingBottom: 4 }}>
          <SearchBox placeholder="Name or number" value={typed} onChangeText={setTyped} />
          <View
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
          >
            {short ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Numbers without a country code are from ${country ? countryName(country) : "nowhere yet"}. Change`}
                hitSlop={6}
                onPress={() => setAsking(true)}
                style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}
              >
                <Text size="small" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {country ? `Without a code: ${flagOf(country)} ${countryName(country)}` : "Pick a country"}
                </Text>
                <ChevronDown size={15} color={colors.mutedForeground} />
              </Pressable>
            ) : (
              <View />
            )}
            {shown.length ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={() =>
                  pick(
                    shown.map((p) => p.id),
                    !all,
                  )
                }
              >
                <Text size="small" weight="medium" color="primary">
                  {all ? "Clear" : `Select all ${shown.length.toLocaleString()}`}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {onMore ? (
            <Pressable accessibilityRole="button" hitSlop={6} onPress={onMore}>
              <Text size="small" color="mutedForeground">
                You shared only some contacts with Relay.{" "}
                <Text size="small" weight="medium" color="primary">
                  Share more
                </Text>
              </Text>
            </Pressable>
          ) : null}
        </View>
        <FlatList
          data={shown}
          keyExtractor={(p) => p.id}
          extraData={picked}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingVertical: 6 }}
          renderItem={({ item }) => (
            <PersonRow
              person={item}
              picked={picked.has(item.id)}
              onPress={() => pick([item.id], !picked.has(item.id))}
            />
          )}
          ListEmptyComponent={
            <Text align="center" color="mutedForeground" style={{ padding: 30 }}>
              {q ? `Nobody found for “${typed.trim()}”.` : "There's nobody with a number or an email here."}
            </Text>
          }
          ListFooterComponent={
            !q && without && people.length ? (
              <Text size="caption" align="center" color="mutedForeground" style={{ padding: 20 }}>
                {many(without, "contact has", "contacts have")} no number Relay can use.
              </Text>
            ) : undefined
          }
        />
      </View>
      <CountrySheet
        open={asking}
        country={country}
        onClose={() => setAsking(false)}
        onPick={(iso) => {
          setChosen(iso);
          setAsking(false);
        }}
      />
    </ModalScreen>
  );
}

function PersonRow({ person: p, picked, onPress }: { person: Person; picked: boolean; onPress: () => void }) {
  const colors = useColors();
  const reach = p.phone ? showPhone(p.phone) : (p.email ?? "");
  const name = p.name ?? reach;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={name === reach ? name : `${name}, ${reach}`}
      accessibilityState={{ checked: picked }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 20,
        paddingVertical: 8,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      <Avatar name={name} size={42} />
      <View style={{ flex: 1 }}>
        <Text weight="medium" numberOfLines={1}>
          {name}
        </Text>
        {name === reach ? null : (
          <Text size="small" color="mutedForeground" numberOfLines={1}>
            {reach}
          </Text>
        )}
      </View>
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          borderWidth: picked ? 0 : 2,
          borderColor: colors.input,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: picked ? colors.primary : "transparent",
        }}
      >
        {picked ? <Check size={16} color={colors.primaryForeground} strokeWidth={3} /> : null}
      </View>
    </Pressable>
  );
}

/** Which country numbers without a code are from. */
function CountrySheet({
  open,
  country,
  onClose,
  onPick,
}: {
  open: boolean;
  country: string | null;
  onClose: () => void;
  onPick: (iso: string) => void;
}) {
  const colors = useColors();
  const [typed, setTyped] = useState("");
  const all = useMemo(
    () =>
      open
        ? phoneCountries()
            .map((c) => ({ ...c, name: countryName(c.iso) }))
            .sort((a, b) => a.name.localeCompare(b.name))
        : [],
    [open],
  );
  const q = typed.trim().toLowerCase().replace(/^\+/, "");
  const found = q
    ? all.filter((c) => c.name.toLowerCase().includes(q) || c.iso.toLowerCase() === q || c.code.startsWith(q))
    : all;
  return (
    <Sheet title="Country of numbers without a code" open={open} onClose={onClose}>
      <View style={{ paddingHorizontal: 18, paddingBottom: 6 }}>
        <SearchBox placeholder="Country or code" value={typed} onChangeText={setTyped} />
      </View>
      {found.map((c) => (
        <Row
          key={c.iso}
          title={`${flagOf(c.iso)}  ${c.name}`}
          selected={c.iso === country}
          onPress={() => onPick(c.iso)}
          end={
            c.iso === country ? (
              <Check size={20} color={colors.primary} />
            ) : (
              <Text color="mutedForeground">+{c.code}</Text>
            )
          }
        />
      ))}
    </Sheet>
  );
}

/** Something to say before or after the list, with what can be done about it. */
function Message({
  icon,
  title,
  words,
  children,
}: {
  icon: ReactNode;
  title: string;
  words: string;
  children: ReactNode;
}) {
  return (
    <ModalScreen title="Import from this phone" footer={<View style={{ gap: 6 }}>{children}</View>}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 30 }}>
        <View style={{ alignItems: "center", gap: 14 }}>
          {icon}
          <Text size="title" weight="semibold" align="center">
            {title}
          </Text>
          <Text align="center" color="mutedForeground">
            {words}
          </Text>
        </View>
      </ScrollView>
    </ModalScreen>
  );
}
