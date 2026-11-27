"use client";

import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Input } from "@relay/ui/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@relay/ui/ui/select";
import { Switch } from "@relay/ui/ui/switch";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { keys } from "@/components/inbox/queries";
import type { ChannelSummary } from "@/components/inbox/types";
import { ApiError, api } from "@/lib/api";
import { PlanLock, usePlanFeature } from "./plan";

/** Languages WhatsApp can announce a recording in (kept in step with @relay/channels). */
const languages = [
  { code: "en", label: "English" },
  { code: "en_IN", label: "English (India)" },
  { code: "en_GB", label: "English (UK)" },
  { code: "en_US", label: "English (US)" },
  { code: "hi", label: "Hindi" },
  { code: "kn", label: "Kannada" },
  { code: "te", label: "Telugu" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "es", label: "Spanish" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "vi", label: "Vietnamese" },
];

type Recording = { enabled: boolean; purpose: string; language: string };
const fallback: Recording = { enabled: false, purpose: "quality and training", language: "en" };

/**
 * "Record and transcribe calls" for one WhatsApp number. WhatsApp tells both sides first ("This call
 * will be recorded for <reason>"), records and transcribes, and Relay keeps the audio, the transcript
 * and an AI summary on the call in the chat.
 */
export function CallRecordingRow({ channel, canManage }: { channel: ChannelSummary; canManage: boolean }) {
  const qc = useQueryClient();
  const saved = { ...fallback, ...channel.settings?.callRecording };
  const [purpose, setPurpose] = useState(saved.purpose);
  const [language, setLanguage] = useState(saved.language);
  const [busy, setBusy] = useState(false);
  const plan = usePlanFeature("callRecording");
  const changed = purpose.trim() !== saved.purpose || language !== saved.language;

  const save = async (next: Recording, done: string) => {
    setBusy(true);
    try {
      await api(`/channels/${channel.id}`, { method: "PATCH", json: { settings: { callRecording: next } } });
      qc.setQueryData<ChannelSummary[]>(keys.channels(), (list) =>
        list?.map((c) =>
          c.id === channel.id ? { ...c, settings: { ...c.settings, callRecording: next } } : c,
        ),
      );
      notify.success(done, { description: channel.displayName });
    } catch (err) {
      notify.error("Couldn't save that", { description: err instanceof ApiError ? err.message : undefined });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex w-full flex-col gap-3">
      <label className="flex w-full items-center justify-between gap-4">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
            Record and transcribe calls
            <PlanLock feature="callRecording" />
          </span>
          <span className="block text-xs text-muted-foreground">
            {saved.enabled
              ? `WhatsApp tells both sides the call is recorded for "${saved.purpose}". The recording, transcript and a summary appear on the call in the chat.`
              : "WhatsApp announces it first, then records and transcribes. Recordings count toward your storage."}
          </span>
        </span>
        <Switch
          checked={saved.enabled}
          disabled={!canManage || busy || !purpose.trim() || (!plan.on && !saved.enabled)}
          onCheckedChange={(v) =>
            void save(
              { enabled: v, purpose: purpose.trim() || fallback.purpose, language },
              v ? "Calls on this number will be recorded and transcribed" : "Call recording turned off",
            )
          }
          aria-label={`Record and transcribe calls on ${channel.displayName}`}
        />
      </label>
      {saved.enabled ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-56 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            <span id={`purpose-${channel.id}`}>Reason customers hear</span>
            <Input
              value={purpose}
              maxLength={250}
              disabled={!canManage || busy}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="quality and training"
              aria-labelledby={`purpose-${channel.id}`}
            />
          </div>
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>Announcement language</span>
            <Select value={language} onValueChange={setLanguage} disabled={!canManage || busy}>
              <SelectTrigger className="w-44" aria-label="Announcement language">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {languages.map((l) => (
                  <SelectItem key={l.code} value={l.code}>
                    {l.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {changed ? (
            <Button
              size="sm"
              disabled={!canManage || busy || !purpose.trim()}
              onClick={() => void save({ enabled: true, purpose: purpose.trim(), language }, "Saved")}
            >
              Save
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
