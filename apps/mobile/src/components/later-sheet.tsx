import { CalendarClock, Check, Clock, LayoutTemplate } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { laterChoices, laterDays } from "@/lib/later";
import type { Later } from "@/lib/planned";
import { whenLabel } from "@/lib/snooze";
import { useColors } from "@/lib/theme";
import { Chip } from "./chip";
import { Choice } from "./choice";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** When a message goes out. Offers only times at which WhatsApp will still take it. */
export function LaterSheet({
  open,
  until,
  askSilent,
  onClose,
  onPick,
  onTemplate,
}: {
  open: boolean;
  /** When the reply window ends; null when this message can go at any time. */
  until: Date | null;
  /** Offer to keep it back when they write first. */
  askSilent: boolean;
  onClose: () => void;
  onPick: (later: Later) => void;
  /** Plan a template instead: that goes at any time. */
  onTemplate?: () => void;
}) {
  const colors = useColors();
  const [page, setPage] = useState<"quick" | "time">("quick");
  const [day, setDay] = useState(0);
  const [onlyIfSilent, setOnlyIfSilent] = useState(false);
  const end = until?.getTime() ?? null;
  const { quick, days } = useMemo(() => {
    const last = end === null ? null : new Date(end);
    return open ? { quick: laterChoices(last), days: laterDays(last) } : { quick: [], days: [] };
  }, [open, end]);
  useEffect(() => {
    if (!open) return;
    setPage("quick");
    setDay(0);
    setOnlyIfSilent(false);
  }, [open]);
  const pick = (at: Date) => onPick({ at, onlyIfSilent });

  return (
    <Sheet open={open} onClose={onClose} title={page === "quick" ? "Send later" : "Pick a time"}>
      {until ? (
        <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, paddingBottom: 6 }}>
          {quick.length || days.length
            ? `WhatsApp takes it until ${whenLabel(until.toISOString())}, 24 hours after they last wrote.`
            : "WhatsApp's 24 hours are nearly over, so there's no later time for this message."}
        </Text>
      ) : null}
      {page === "quick" ? (
        <>
          {quick.map((c) => (
            <Choice key={c.label} icon={Clock} title={c.label} detail={c.detail} onPress={() => pick(c.at)} />
          ))}
          {days.length ? (
            <Choice icon={CalendarClock} title="Another time" onPress={() => setPage("time")} />
          ) : null}
          {until && onTemplate ? (
            <Choice
              icon={LayoutTemplate}
              title="Later than that"
              detail="Plan a template. It can go at any time"
              onPress={onTemplate}
            />
          ) : null}
        </>
      ) : (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingHorizontal: 20, paddingVertical: 8 }}
          >
            {days.map((d, i) => (
              <Chip key={d.label} label={d.label} selected={i === day} onPress={() => setDay(i)} />
            ))}
          </ScrollView>
          {days[day]?.times.map((t) => (
            <Row key={t.label} title={t.label} onPress={() => pick(t.at)} />
          ))}
        </>
      )}
      {askSilent && page === "quick" && (quick.length || days.length) ? (
        <View style={{ marginTop: 6, borderTopWidth: 1, borderTopColor: colors.border }}>
          <Row
            title="Only if they haven't written"
            detail="If they write first, it stays here"
            selected={onlyIfSilent}
            onPress={() => setOnlyIfSilent((on) => !on)}
            end={
              <View
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 13,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: onlyIfSilent ? 0 : 2,
                  borderColor: colors.input,
                  backgroundColor: onlyIfSilent ? colors.primary : "transparent",
                }}
              >
                {onlyIfSilent ? <Check size={16} strokeWidth={3} color={colors.primaryForeground} /> : null}
              </View>
            }
          />
        </View>
      ) : null}
    </Sheet>
  );
}
