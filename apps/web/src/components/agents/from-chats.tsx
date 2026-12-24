"use client";

import { lessonLimits } from "@relay/core/chat-lessons";
import { Icon, type IconName } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { Panel, Section } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { TextArea, TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useState } from "react";
import { errorText } from "@/lib/api";
import { type Agent, type Lesson, type Lessons, readingChats, useLessonActions, useLessons } from "./queries";

/*
 * Learning from the team's own WhatsApp chats: agree to have them read, then keep, change or skip each
 * answer that was found. The agent learns nothing by itself. Shows nothing to people who can't see
 * every chat, or while there are too few chats to learn from.
 */

type Data = Extract<Lessons, { allowed: true }>;
const months = Math.round(lessonLimits.days / 30);
const chatsWord = (n: number) => `${n.toLocaleString()} ${n === 1 ? "chat" : "chats"}`;

export function FromChats({ agent }: { agent: Agent }) {
  const { data } = useLessons();
  const [asking, setAsking] = useState(false);
  // Extra help on this page: when it can't be loaded, the rest of the page still works.
  if (!data?.allowed) return null;
  const { run, lessons, known, importing } = data;
  if (!run && !data.enough && importing === null) return null;
  const again = () => setAsking(true);
  return (
    <Section
      title="From your own chats"
      description={
        lessons.length
          ? `What customers asked most in ${chatsWord(run?.chats ?? 0)}, and what your team usually answers. ${agent.name} only learns what you keep.`
          : undefined
      }
      actions={
        run?.status === "ready" && data.enough ? (
          <Button size="sm" variant="ghost" onClick={again}>
            <Icon name="refresh" size="sm" />
            Read again
          </Button>
        ) : null
      }
    >
      {readingChats(data) ? (
        <Reading data={data} agent={agent} />
      ) : (
        <>
          {run?.status === "failed" ? (
            <Panel className="flex flex-wrap items-center gap-3">
              <Icon name="alert" className="text-destructive" />
              <p className="min-w-0 flex-1 basis-56 text-sm">{run.error ?? "That didn't work."}</p>
              {data.enough ? (
                <Button size="sm" variant="outline" onClick={again}>
                  Try again
                </Button>
              ) : null}
            </Panel>
          ) : !run ? (
            <Offer data={data} agent={agent} onStart={again} />
          ) : null}
          {lessons.length ? (
            <ul className="flex flex-col gap-3">
              {lessons.map((l) => (
                <LessonRow key={l.id} lesson={l} agent={agent} />
              ))}
            </ul>
          ) : run?.status === "ready" ? (
            <Panel className="flex items-start gap-3 text-sm">
              <Icon name="success" className="mt-0.5 text-good" />
              <p>
                {known.length
                  ? `Nothing left to decide. ${agent.name} already knows the answers your team gives most.`
                  : `Nothing left to decide. We looked through ${chatsWord(run.chats)}.`}
              </p>
            </Panel>
          ) : null}
          {known.length && lessons.length ? (
            <p className="text-[13px] text-muted-foreground">
              {agent.name} already gives the same answer to{" "}
              {known.length === 1 ? "one more question" : `${known.length} more questions`} customers often
              ask: {known.map((k) => k.question).join(" · ")}
            </p>
          ) : null}
        </>
      )}
      <Agree open={asking} onClose={() => setAsking(false)} data={data} agent={agent} />
    </Section>
  );
}

function Offer({ data, agent, onStart }: { data: Data; agent: Agent; onStart: () => void }) {
  const copying = data.importing !== null;
  return (
    <Panel padding="lg" className="flex flex-wrap items-center gap-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-medium">
          {copying
            ? "Your old chats are still being copied from your phone"
            : `${agent.name} can learn from ${chatsWord(data.chats)} your team answered`}
        </p>
        <p className="text-[13px] text-muted-foreground">
          {copying
            ? `${data.importing}% done. When they're all here, ${agent.name} can learn from them.`
            : "We find the questions customers ask most and what your team answers. You keep the ones that are right."}
        </p>
      </div>
      {copying ? null : (
        <Button onClick={onStart}>
          <Icon name="sparkles" />
          Learn from our chats
        </Button>
      )}
    </Panel>
  );
}

function Agree({
  open,
  onClose,
  data,
  agent,
}: {
  open: boolean;
  onClose: () => void;
  data: Data;
  agent: Agent;
}) {
  const { start } = useLessonActions();
  const points: [IconName, string][] = [
    [
      "conversations",
      `We read this branch's WhatsApp chats from the last ${months} months that your team answered: about ${chatsWord(data.chats)}.`,
    ],
    [
      "lock",
      "Phone numbers, emails, private links and the names of your contacts and team are taken out first. Only then does our AI provider get the questions and answers.",
    ],
    ["eye", `You see every answer before ${agent.name} uses it. Nothing is sent to customers.`],
  ];
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Read your team's chats?"
      size="sm"
      footer={
        <ModalActions>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={start.isPending}
            onClick={() =>
              start.mutate(agent.id, {
                onSuccess: onClose,
                onError: (err) => notify.error("Not started", { description: errorText(err) }),
              })
            }
          >
            {start.isPending ? "Starting…" : "Agree and start"}
          </Button>
        </ModalActions>
      }
    >
      <ul className="flex flex-col gap-3 text-sm">
        {points.map(([icon, text]) => (
          <li key={icon} className="flex items-start gap-3">
            <Icon name={icon} className="mt-0.5 text-muted-foreground" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function Reading({ data, agent }: { data: Data; agent: Agent }) {
  const { stop } = useLessonActions();
  const { run } = data;
  return (
    <Panel className="flex flex-wrap items-center gap-3" role="status">
      <Icon name="loading" className="animate-spin text-muted-foreground" />
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm font-medium">
          {run?.status === "thinking"
            ? `Finding the answers your team gives most in ${run.questions.toLocaleString()} answered questions`
            : run?.chats
              ? `Reading your chats: ${run.chats.toLocaleString()} so far`
              : "Reading your chats"}
        </p>
        <p className="text-[13px] text-muted-foreground">
          Usually about a minute. You can leave this page; {agent.name} keeps going.
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>
        Stop
      </Button>
    </Panel>
  );
}

function LessonRow({ lesson, agent }: { lesson: Lesson; agent: Agent }) {
  const { decide } = useLessonActions();
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState(lesson.question);
  const [answer, setAnswer] = useState(lesson.answer);
  const failed = (err: unknown) => notify.error("Not saved", { description: errorText(err) });
  // Awaited here, not passed to mutate(): a decided row is gone by then, and its callbacks with it.
  const keep = () =>
    decide
      .mutateAsync({ id: lesson.id, action: "keep", question: question.trim(), answer: answer.trim() })
      .then(() => notify.success(`${agent.name} knows this now`), failed);
  const undo = () => decide.mutateAsync({ id: lesson.id, action: "undo" }).catch(failed);
  const skip = () =>
    decide.mutateAsync({ id: lesson.id, action: "skip" }).then(
      () =>
        notify.info("Skipped", {
          description: "It won't be suggested again.",
          action: { label: "Undo", onClick: undo },
        }),
      failed,
    );
  const notes = [
    lesson.flags.includes("varies") ? "Your team gave different answers. This is the newest one." : null,
    lesson.flags.includes("old") ? "Your team last said this over 3 months ago. Is it still right?" : null,
  ].filter((n) => n !== null);
  return (
    <li>
      <Panel className="flex flex-col gap-3">
        {editing ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void keep();
            }}
          >
            <TextInput
              aria-label="Question"
              value={question}
              maxLength={500}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <TextArea
              aria-label="Answer"
              autoFocus
              value={answer}
              minRows={3}
              maxLength={4000}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setQuestion(lesson.question);
                  setAnswer(lesson.answer);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={decide.isPending || !answer.trim() || question.trim().length < 3}
              >
                {decide.isPending ? "Saving…" : "Keep this"}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
              <p className="min-w-0 flex-1 basis-56 font-medium">{lesson.question}</p>
              <Tag size="sm">Asked in {chatsWord(lesson.chats)}</Tag>
            </div>
            <div className="text-sm">
              <p className="text-[13px] text-muted-foreground">Your team usually says</p>
              <p className="whitespace-pre-wrap wrap-break-word">{lesson.answer}</p>
            </div>
            {lesson.agentAnswer ? (
              <div className="rounded-md bg-warning-soft px-3 py-2 text-sm">
                <p className="flex items-center gap-1.5 font-medium">
                  <Icon name="warning" size="sm" className="text-warning" />
                  {agent.name} says something else today
                </p>
                <p className="mt-0.5 wrap-break-word">{lesson.agentAnswer}</p>
                <p className="mt-1 text-[13px] text-muted-foreground">
                  Keep your team's answer and she uses that one from now on.
                </p>
              </div>
            ) : null}
            {notes.map((n) => (
              <p key={n} className="flex items-start gap-1.5 text-[13px]">
                <Icon name="warning" size="sm" className="mt-0.5 text-warning" />
                {n}
              </p>
            ))}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={skip}>
                Skip
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={decide.isPending}
                onClick={() => setEditing(true)}
              >
                Edit
              </Button>
              <Button size="sm" disabled={decide.isPending} onClick={keep}>
                Keep
              </Button>
            </div>
          </>
        )}
      </Panel>
    </li>
  );
}
