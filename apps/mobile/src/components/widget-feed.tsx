import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLock } from "@/lib/lock";
import { useBranch } from "@/lib/me";
import { todayQuery } from "@/lib/today";
import { fromToday, nobody } from "@/lib/waiting";
import { showInWidget } from "@/lib/widget";

/** Keeps the widget on the home screen as Today is, while Relay is in use. */
export function WidgetFeed() {
  const branch = useBranch().branch?.id ?? "";
  // It changes with the live updates; the minutes go on by themselves in the widget.
  const waiting = useQuery(todayQuery(branch)).data?.waiting;
  const locked = !!useLock().setting;
  useEffect(() => {
    if (waiting) void showInWidget(fromToday(branch, waiting, !locked, Date.now())).catch(() => undefined);
  }, [branch, waiting, locked]);
  // Signed out: nothing of the business stays on the home screen.
  useEffect(() => () => void showInWidget(nobody).catch(() => undefined), []);
  return null;
}
