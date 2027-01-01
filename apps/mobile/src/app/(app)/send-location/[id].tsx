import type { Pin } from "@relay/core/places";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Platform, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { ModalScreen } from "@/components/modal-screen";
import { PinCard } from "@/components/pin-card";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useChat, useSend } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { type Found, whereAmI } from "@/lib/phone-place";
import { locationProblem, roughly } from "@/lib/places";
import { useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chats"));

/** Sends a place as a map pin: the business's own, or where this phone is now. */
export default function SendLocation() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const d = useChat(id).data;
  const me = useMe().data;
  const { branches } = useBranch();
  const send = useSend(id, { email: false, myName: me?.user.name ?? "" });
  const [here, setHere] = useState<Found | null>(null);
  const [looking, setLooking] = useState(false);
  if (!d)
    return (
      <ModalScreen title="Send a location">
        <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
      </ModalScreen>
    );
  const home = branches.find((b) => b.id === d.branch?.id);
  const place = home?.place ?? null;
  const canSet = !!home?.permissions.includes("branches.edit");
  const go = (pin: Pin) => {
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    send.mutate({ text: "", uploads: [], pin }, { onSuccess: back });
  };
  const off = here ? roughly(here.within) : null;
  return (
    <ModalScreen title="Send a location" detail={`To ${d.conversation.title}`}>
      <ScrollView
        contentContainerStyle={{ gap: 28, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 30 }}
      >
        {send.error ? (
          <Text size="small" color="destructive" accessibilityRole="alert">
            Not sent. {errorText(send.error)}
          </Text>
        ) : null}
        <View style={{ gap: 12 }}>
          {place ? (
            <>
              <PinCard name={place.name} address={place.address} point={place} />
              <Button label={`Send ${place.name}`} loading={send.isPending} onPress={() => go(place)} />
            </>
          ) : canSet && home ? (
            <>
              <Text color="mutedForeground">
                Save where {home.name} is once, then your team sends it with one press.
              </Text>
              <Button
                label="Add your business's place"
                onPress={() => router.push({ pathname: "/place", params: { branch: home.id } })}
              />
            </>
          ) : (
            <Text color="mutedForeground">
              Your business's place isn't saved yet. Somebody who manages the branch can add it in the You
              tab.
            </Text>
          )}
        </View>
        <View style={{ gap: 12 }}>
          {here ? (
            <>
              <PinCard
                name="Where you are now"
                address={here.address}
                point={here}
                note={off ? `Only known to about ${off}.` : null}
              />
              <Button
                label="Send where I am"
                kind="outline"
                disabled={send.isPending}
                onPress={() =>
                  go({
                    name: null,
                    address: here.address?.slice(0, 300) ?? null,
                    latitude: here.latitude,
                    longitude: here.longitude,
                  })
                }
              />
            </>
          ) : (
            <Button
              label="Where I am now"
              kind="outline"
              loading={looking}
              onPress={() => {
                setLooking(true);
                whereAmI()
                  .then(setHere, locationProblem)
                  .finally(() => setLooking(false));
              }}
            />
          )}
          <Text size="small" color="mutedForeground">
            You see it first, and nothing goes out until you press send.
          </Text>
        </View>
      </ScrollView>
    </ModalScreen>
  );
}
