"use client";

import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { TextArea } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useState } from "react";
import { errorText } from "@/components/agents/agents-page";
import { type KnowledgeSource, useKnowledge, useKnowledgeActions } from "@/components/agents/queries";
import { inBranch } from "@/components/contacts/queries";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";

/*
 * What Mira couldn't find. One line from the owner, and the same question is asked again in the chat:
 * the moment people see she learns.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function TeachMissing({
  questions,
  busy,
  onAsk,
}: {
  questions: string[];
  /** Mira is answering something: asking again waits. */
  busy: boolean;
  onAsk: (question: string) => void;
}) {
  const known = useKnowledge().data ?? [];
  const taught = (q: string) => known.some((s) => s.kind === "qa" && s.qa?.question === q);
  const left = questions.filter((q) => !taught(q));
  if (!questions.length) return null;
  return (
    <Section
      title={left.length ? "What she couldn't find" : "She knows all of this now"}
      description={
        left.length ? "Customers will ask. Answer once and she remembers." : "Tap one to hear her answer."
      }
    >
      <Panel padding="none">
        <ul className="divide-y">
          {questions.map((q) => (
            <Missing key={q} question={q} taught={taught(q)} busy={busy} onAsk={onAsk} />
          ))}
        </ul>
      </Panel>
    </Section>
  );
}

function Missing({
  question,
  taught,
  busy,
  onAsk,
}: {
  question: string;
  taught: boolean;
  busy: boolean;
  onAsk: (question: string) => void;
}) {
  const branch = useBranch().branch.id;
  const { add } = useKnowledgeActions();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [learning, setLearning] = useState(false);

  async function teach() {
    setLearning(true);
    try {
      const { source } = await add.mutateAsync({ kind: "qa", question, answer: answer.trim() });
      // It takes a second or two to be searchable; asking before that would show the old answer.
      for (let i = 0; i < 20; i++) {
        await wait(700);
        const { sources } = await api<{ sources: KnowledgeSource[] }>(inBranch("/agents/knowledge", branch));
        const now = sources.find((s) => s.id === source.id);
        if (!now || now.status === "ready" || now.status === "failed") break;
      }
      setOpen(false);
      onAsk(question);
    } catch (err) {
      notify.error("Not saved", { description: errorText(err) });
    } finally {
      setLearning(false);
    }
  }

  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <Icon
          name={taught ? "success" : "help"}
          size="sm"
          className={taught ? "text-good" : "text-muted-foreground"}
        />
        <span className="min-w-0 flex-1 text-sm">{question}</span>
        {taught ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAsk(question)}>
            Ask her
          </Button>
        ) : open ? null : (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            Answer
          </Button>
        )}
      </div>
      {open && !taught ? (
        <form
          className="flex flex-col gap-2 pl-6.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim()) void teach();
          }}
        >
          <TextArea
            autoFocus
            aria-label={`Answer to: ${question}`}
            placeholder="Answer as you would to a customer"
            minRows={2}
            maxLength={4000}
            disabled={learning}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={learning}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!answer.trim() || learning}>
              {learning ? "Learning…" : "Save and ask her"}
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
