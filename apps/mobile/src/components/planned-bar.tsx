import { previewLine } from "@relay/core/inbox-format";
import type { ConversationDetail, PlannedMessage } from "@relay/core/inbox-types";
import { ChevronRight, CircleAlert, Clock, Send, Trash2 } from "lucide-react-native";
import { useState } from "react";
import { Alert, Platform, Pressable, View } from "react-native";
import { errorText } from "@/lib/api";
import { ask } from "@/lib/ask";
import { plannedLine } from "@/lib/later";
import { type PlanChange, useChangePlan, usePlanned } from "@/lib/planned";
import { whenLabel } from "@/lib/snooze";
import { radius, useColors } from "@/lib/theme";
import { Choice } from "./choice";
import { Glass } from "./glass";
import { LaterSheet } from "./later-sheet";
import { Sheet } from "./sheet";
import { Text } from "./text";

const words = (p: PlannedMessage) => previewLine({ ...p.preview, direction: "inbound" }, "direct");
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A sheet has to be gone before the next one comes up. */
const SHEET_MS = Platform.OS === "ios" ? 450 : 50;

/** Over the reply box: what goes out later in this chat, for the whole team to see and change. */
export function PlannedBar({ detail: d }: { detail: ConversationDetail }) {
  const colors = useColors();
  const id = d.conversation.id;
  const planned = usePlanned(id, d.canWork).data ?? [];
  const change = useChangePlan(id);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [moving, setMoving] = useState<PlannedMessage | null>(null);
  const line = plannedLine(planned);
  const one = planned.find((p) => p.id === chosen) ?? null;
  if (!line && !open && !moving) return null;

  const anytime = (p: PlannedMessage) => p.template || d.channel.type === "email";
  const ends = d.conversation.windowExpiresAt ? new Date(d.conversation.windowExpiresAt) : new Date(0);

  function apply(what: PlanChange) {
    setOpen(false);
    setMoving(null);
    change.mutate(what, { onError: (err) => Alert.alert("That didn't work", errorText(err)) });
  }

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
      {line ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${line.text}. See planned messages`}
          onPress={() => {
            setChosen(planned.length === 1 ? (planned[0]?.id ?? null) : null);
            setOpen(true);
          }}
        >
          <Glass
            radius={radius.lg}
            interactive
            tint={line.failed ? colors.dangerSoft : undefined}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 42,
              paddingHorizontal: 15,
              paddingVertical: 8,
            }}
          >
            {line.failed ? (
              <CircleAlert size={17} color={colors.destructive} />
            ) : (
              <Clock size={17} color={colors.primary} />
            )}
            <Text
              size="small"
              weight="medium"
              color={line.failed ? "destructive" : "foreground"}
              numberOfLines={1}
              style={{ flex: 1 }}
            >
              {line.text}
            </Text>
            <ChevronRight size={17} color={colors.mutedForeground} />
          </Glass>
        </Pressable>
      ) : null}

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={
          one ? (one.status === "failed" ? "It didn't go" : `Goes out ${whenLabel(one.sendAt)}`) : "Planned"
        }
      >
        {one ? (
          <>
            <View
              style={{
                gap: 4,
                marginHorizontal: 20,
                marginBottom: 8,
                padding: 14,
                borderRadius: radius.lg,
                borderCurve: "continuous",
                backgroundColor: colors.muted,
              }}
            >
              <Text>{words(one)}</Text>
              <Text size="small" color="mutedForeground">
                {[`By ${one.by.name}`, one.onlyIfSilent ? "only if they haven't written" : null]
                  .filter(Boolean)
                  .join(", ")}
              </Text>
              {one.reason ? (
                <Text size="small" color="destructive">
                  {one.reason}
                </Text>
              ) : null}
            </View>
            {anytime(one) || ends > new Date() ? (
              <>
                <Choice
                  icon={Send}
                  title="Send it now"
                  onPress={() => apply({ plan: one.id, change: { now: true } })}
                />
                <Choice
                  icon={Clock}
                  title="Another time"
                  onPress={() => {
                    setOpen(false);
                    setTimeout(() => setMoving(one), SHEET_MS);
                  }}
                />
              </>
            ) : null}
            <Choice
              icon={Trash2}
              title="Delete it"
              detail="It won't be sent"
              onPress={() =>
                ask(
                  "Delete this planned message?",
                  "It won't be sent, and the words are gone.",
                  { yes: "Delete", danger: true },
                  () => apply({ plan: one.id, change: "remove" }),
                )
              }
            />
          </>
        ) : (
          planned.map((p) => (
            <Choice
              key={p.id}
              icon={p.status === "failed" ? CircleAlert : Clock}
              title={p.status === "failed" ? "It didn't go" : capital(whenLabel(p.sendAt))}
              detail={words(p)}
              end={<ChevronRight size={18} color={colors.mutedForeground} />}
              onPress={() => setChosen(p.id)}
            />
          ))
        )}
      </Sheet>
      <LaterSheet
        open={!!moving}
        until={moving && !anytime(moving) ? ends : null}
        askSilent={false}
        onClose={() => setMoving(null)}
        onPick={({ at }) => moving && apply({ plan: moving.id, change: { sendAt: at.toISOString() } })}
      />
    </View>
  );
}
