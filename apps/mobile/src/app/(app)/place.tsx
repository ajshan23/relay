import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { ModalScreen } from "@/components/modal-screen";
import { PinCard } from "@/components/pin-card";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { errorText } from "@/lib/api";
import { ask } from "@/lib/ask";
import { useBranch, useMe } from "@/lib/me";
import { findAddress, whereAmI } from "@/lib/phone-place";
import { isLink, locationProblem, readLink, roughly, useSavePlace } from "@/lib/places";

const back = () => (router.canGoBack() ? router.back() : router.replace("/you"));

/** Where a branch is, for sending customers the way: from a map link, an address, or by standing there. */
export default function PlaceScreen() {
  const { branch: id } = useLocalSearchParams<{ branch: string }>();
  const { branches } = useBranch();
  const business = useMe().data?.organization?.name;
  const branch = branches.find((b) => b.id === id);
  const was = branch?.place ?? null;
  const save = useSavePlace(id);
  const [name, setName] = useState(was?.name ?? business ?? "");
  const [address, setAddress] = useState(was?.address ?? "");
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null>(was);
  const [off, setOff] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState<"find" | "here" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!branch) return null;

  async function look() {
    setBusy("find");
    setProblem(null);
    try {
      let words = find.trim();
      if (isLink(words)) {
        const read = await readLink(words);
        if (read.name && !address && !read.point) setAddress(read.name);
        if (read.point) {
          setPoint(read.point);
          setOff(null);
          setFind("");
          return;
        }
        // It only names the place: the phone's own map may know it.
        words = read.name ?? "";
      }
      const hit = words ? await findAddress(words).catch(() => null) : null;
      if (!hit)
        return setProblem(
          "Couldn't find the exact spot. In Google Maps, hold your finger on your door, then copy the two numbers it shows and paste them here.",
        );
      setPoint(hit);
      setOff(null);
      if (!address) setAddress(words);
      setFind("");
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ModalScreen
      title="Your place"
      detail={branch.name}
      footer={
        <View style={{ gap: 6 }}>
          {save.error ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {errorText(save.error)}
            </Text>
          ) : null}
          <Button
            label="Save"
            disabled={!point || !name.trim()}
            loading={save.isPending}
            onPress={() =>
              point &&
              save.mutate(
                {
                  name: name.trim(),
                  address: address.trim() || null,
                  latitude: point.latitude,
                  longitude: point.longitude,
                },
                { onSuccess: back },
              )
            }
          />
          {was ? (
            <Button
              label="Remove"
              kind="plain"
              tone="danger"
              disabled={save.isPending}
              onPress={() =>
                ask(
                  "Remove this place?",
                  "Your team can't send it any more.",
                  { yes: "Remove", danger: true },
                  () =>
                    save.mutate(null, {
                      onSuccess: back,
                      onError: (err) => Alert.alert("That didn't work", errorText(err)),
                    }),
                )
              }
            />
          ) : null}
        </View>
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 20, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 24 }}
      >
        {point ? (
          <PinCard
            name={name.trim() || "Your place"}
            address={address.trim() || null}
            point={point}
            note={off ? `Only known to about ${off}. Check it on the map.` : null}
          />
        ) : null}
        <View style={{ gap: 12 }}>
          <TextField
            label={point ? "Another spot" : "Find it"}
            placeholder="Map link or address"
            value={find}
            onChangeText={(t) => {
              setFind(t);
              setProblem(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => find.trim() && void look()}
            error={problem}
          />
          {find.trim() ? (
            <Button label="Find" kind="quiet" loading={busy === "find"} onPress={() => void look()} />
          ) : (
            <Button
              label="I'm there now"
              kind="quiet"
              loading={busy === "here"}
              onPress={() => {
                setBusy("here");
                setProblem(null);
                whereAmI()
                  .then((h) => {
                    setPoint(h);
                    setOff(roughly(h.within));
                    if (!address && h.address) setAddress(h.address);
                  }, locationProblem)
                  .finally(() => setBusy(null));
              }}
            />
          )}
        </View>
        <TextField label="Name" value={name} onChangeText={setName} maxLength={100} />
        <TextField
          label="Address"
          placeholder="MG Road, Kochi. Behind the bank"
          value={address}
          onChangeText={setAddress}
          maxLength={300}
          multiline
          style={{ paddingVertical: 14 }}
        />
        <Text size="small" color="mutedForeground">
          Customers see the name and address under the pin. Pressing it shows them the way.
        </Text>
      </ScrollView>
    </ModalScreen>
  );
}
