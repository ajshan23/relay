"use client";

import { Icon } from "@relay/ui/components/icon";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

type Details = {
  recordingRequested: boolean;
  recording: { attachmentId: string; status: "pending" | "stored" | "failed" } | null;
  transcript: {
    text: string;
    language: string | null;
    durationSec: number | null;
    lines: { speaker: "business" | "customer"; start: number; end: number; text: string }[];
  } | null;
  summary: { text: string; nextSteps: string[] } | null;
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * What was kept of a recorded call: WhatsApp's recording (played from Relay's copy), the AI summary
 * with next steps, and the transcript as a back-and-forth. `teamName` stands in for "Business".
 */
export function CallDetails({
  callId,
  teamName,
  customerName,
}: {
  callId: string;
  teamName: string;
  customerName: string;
}) {
  const details = useQuery({
    queryKey: ["calls", callId, "details"],
    queryFn: () => api<Details>(`/calls/${callId}/details`),
    // WhatsApp sends the files about a minute after the call: look again until both are here.
    refetchInterval: (q) => {
      const d = q.state.data;
      // Done when the audio is in (or was never asked for) and the transcript and summary are here.
      const audioDone = d && (d.recording ? d.recording.status !== "pending" : !d.recordingRequested);
      return d && audioDone && d.transcript && (d.summary || !d.transcript.lines.length) ? false : 15_000;
    },
  });
  const d = details.data;
  if (details.isPending) return <p className="px-3 py-2 text-xs text-muted-foreground">Loading the call…</p>;
  if (!d) return <p className="px-3 py-2 text-xs text-muted-foreground">Couldn't load this call.</p>;

  const copy = async () => {
    const text = (d.transcript?.lines ?? [])
      .map((l) => `${l.speaker === "business" ? teamName : customerName}: ${l.text}`)
      .join("\n");
    await navigator.clipboard.writeText(text).catch(() => {});
    notify.success("Transcript copied");
  };

  return (
    <div className="mx-auto mt-1 flex w-full max-w-xl flex-col gap-3 rounded-lg border bg-card p-3 text-sm">
      {d.recording?.status === "stored" ? (
        // biome-ignore lint/a11y/useMediaCaption: the transcript below is the call's text
        <audio
          controls
          preload="metadata"
          className="w-full"
          src={`/api/attachments/${d.recording.attachmentId}`}
        />
      ) : d.recording || d.recordingRequested ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Icon name={d.recording?.status === "failed" ? "alert" : "loading"} size="xs" />
          {d.recording?.status === "failed"
            ? "The recording couldn't be downloaded."
            : "Getting the recording from WhatsApp (about a minute after the call)…"}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">This call wasn't recorded.</p>
      )}
      {d.summary ? (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground">Summary</p>
          <p>{d.summary.text}</p>
          {d.summary.nextSteps.length ? (
            <ul className="list-disc pl-5 text-muted-foreground">
              {d.summary.nextSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {d.transcript ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Transcript</p>
            {d.transcript.lines.length ? (
              <Button variant="ghost" size="sm" onClick={() => void copy()}>
                <Icon name="copy" size="xs" /> Copy
              </Button>
            ) : null}
          </div>
          {d.transcript.lines.length ? (
            <ol className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
              {d.transcript.lines.map((l) => (
                <li key={`${l.start}-${l.speaker}`} className="flex gap-2">
                  <span className="w-10 shrink-0 text-xs text-muted-foreground tabular-nums">
                    {clock(l.start)}
                  </span>
                  <span>
                    <span className="font-medium">
                      {l.speaker === "business" ? teamName : customerName}:{" "}
                    </span>
                    {l.text}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">Nothing could be transcribed in this call.</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">The transcript arrives about a minute after the call.</p>
      )}
    </div>
  );
}
