"use client";

import { detailLabel } from "@relay/core/templates";
import { Icon } from "@relay/ui/components/icon";
import { useId, useState } from "react";

/*
 * What's missing or wrong on the template form, and how the person gets to it. A problem's `key` names
 * one control (see TemplateIssue in @relay/core/templates, plus "channels"), and that control's id is
 * made from it, so a problem can be shown at the control, listed, and jumped to.
 *
 * Something typed wrongly is said when the person leaves the control. What's still empty is said only
 * once they try to send: nobody wants a blank form full of errors.
 */

export type Problem = { key: string; message: string };

/** Where a problem is, as the form's own headings say it. */
function place(key: string) {
  const button = /^button\.(\d+)\./.exec(key);
  if (button) return `Button ${Number(button[1]) + 1}`;
  if (key.startsWith("example.")) return `Example: ${detailLabel(key.slice(8))}`;
  const places: Record<string, string> = {
    name: "Template name",
    header: "Header",
    body: "Message",
    footer: "Footer",
    buttons: "Buttons",
    channels: "Send to",
    "auth.expires": "Code expires after",
    "auth.button": "Copy button label",
  };
  return places[key] ?? key;
}

export function useProblems(problems: Problem[]) {
  const base = useId();
  const [tried, setTried] = useState(false);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const idOf = (key: string) => `${base}-${key}`;

  function goTo(key: string) {
    // After the errors have rendered, so the control is measured where it ends up.
    requestAnimationFrame(() => {
      const el = document.getElementById(idOf(key));
      if (!el) return;
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    });
  }

  return {
    idOf,
    goTo,
    /** They tried to send: every problem shows from now on. */
    tried,
    /** The error text for a control, or undefined while there's nothing to say about it. */
    errorFor(key: string) {
      if (!tried && !left.has(key)) return undefined;
      const mine = problems.filter((p) => p.key === key).map((p) => p.message);
      return mine.length ? mine.join(" ") : undefined;
    },
    /** Put on the form: leaving a control with something typed in it checks that control. */
    onBlur(e: React.FocusEvent<HTMLElement>) {
      const el = e.target;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
      if (!el.id.startsWith(`${base}-`) || !el.value.trim()) return;
      const key = el.id.slice(base.length + 1);
      setLeft((s) => (s.has(key) ? s : new Set(s).add(key)));
    },
    /** Shows one control's problem and goes there. */
    show(key: string) {
      setLeft((s) => new Set(s).add(key));
      goTo(key);
    },
    /** Shows every problem and goes to the first. */
    showAll() {
      setTried(true);
      if (problems[0]) goTo(problems[0].key);
    },
  };
}

/** Everything left to fix, next to the Send button. Each line takes the person to its control. */
export function ProblemList({ problems, onGo }: { problems: Problem[]; onGo: (key: string) => void }) {
  return (
    <div role="status" className="w-full">
      {problems.length ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-destructive">
            <Icon name="alert" size="sm" />
            {problems.length === 1
              ? "1 thing to fix before you can send it"
              : `${problems.length} things to fix before you can send it`}
          </p>
          <ul className="flex max-h-48 flex-col overflow-y-auto">
            {problems.map((p) => (
              <li key={`${p.key}:${p.message}`}>
                <button
                  type="button"
                  onClick={() => onGo(p.key)}
                  className="group flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-[13px] outline-none hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{place(p.key)}</span>
                    <span className="text-muted-foreground"> · {p.message}</span>
                  </span>
                  <Icon
                    name="chevronRight"
                    size="sm"
                    className="mt-0.5 text-muted-foreground group-hover:text-foreground"
                  />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-[13px] text-good">
          <Icon name="check" size="sm" />
          All fixed. You can send it now.
        </p>
      )}
    </div>
  );
}
