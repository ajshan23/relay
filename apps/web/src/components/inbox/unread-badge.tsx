import { cn } from "@/lib/utils";

/** The round count of things not looked at yet, as in WhatsApp. Nothing at zero. */
export function UnreadBadge({
  count,
  label,
  className,
}: {
  count: number | undefined;
  /** Said by screen readers after the number: "unread chats". */
  label?: string;
  className?: string;
}) {
  if (!count) return null;
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground tabular-nums",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      {label ? <span className="sr-only"> {label}</span> : null}
    </span>
  );
}
