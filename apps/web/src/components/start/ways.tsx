"use client";

import { learnLimits, websiteFromEmail } from "@relay/core/learn";
import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Panel } from "@relay/ui/components/section";
import { TextArea, TextInput } from "@relay/ui/components/text-input";
import { cn } from "@relay/ui/lib/utils";
import { Button } from "@relay/ui/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@relay/ui/ui/tabs";
import { useRef, useState } from "react";
import { errorText } from "@/components/agents/agents-page";
import { useMe } from "@/lib/me";
import { useStartActions } from "./queries";

/*
 * The three ways Mira gets to know a business: its website, its files (or a photo of the price list),
 * or a few answers typed in. All end in the same place.
 */

export type Way = "website" | "files" | "tell";

export function Ways({ first = "website", url = "" }: { first?: Way; url?: string }) {
  const [way, setWay] = useState<Way>(first);
  return (
    <Tabs value={way} onValueChange={(v) => setWay(v as Way)} className="gap-4">
      <TabsList className="grid h-auto w-full grid-cols-3">
        <TabsTrigger value="website" className="py-1.5">
          Website
        </TabsTrigger>
        <TabsTrigger value="files" className="py-1.5">
          Price list
        </TabsTrigger>
        <TabsTrigger value="tell" className="py-1.5">
          Tell her
        </TabsTrigger>
      </TabsList>
      <TabsContent value="website">
        <FromWebsite url={url} onOther={setWay} />
      </TabsContent>
      <TabsContent value="files">
        <FromFiles />
      </TabsContent>
      <TabsContent value="tell">
        <FromAnswers />
      </TabsContent>
    </Tabs>
  );
}

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="flex gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-destructive">
      <Icon name="alert" size="sm" className="mt-0.5" />
      <span>{errorText(error)}</span>
    </p>
  );
}

function FromWebsite({ url: given, onOther }: { url: string; onOther: (w: Way) => void }) {
  const { me } = useMe();
  const { learn } = useStartActions();
  const [url, setUrl] = useState(() => given || websiteFromEmail(me.user.email));
  return (
    <Panel padding="lg">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) learn.mutate({ kind: "website", url: url.trim() });
        }}
      >
        <Field label="Your website" hint="She reads up to 15 pages: prices, services, contact and questions.">
          <TextInput
            autoFocus
            inputMode="url"
            autoCapitalize="none"
            autoComplete="url"
            spellCheck={false}
            placeholder="lumendental.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <Problem error={learn.error} />
        <Button type="submit" size="lg" disabled={!url.trim() || learn.isPending}>
          {learn.isPending ? "Starting…" : "Read my website"}
        </Button>
        <p className="text-center text-[13px] text-muted-foreground">
          No website?{" "}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => onOther("files")}
          >
            Use a price list
          </button>{" "}
          or{" "}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => onOther("tell")}
          >
            tell her yourself
          </button>
          .
        </p>
      </form>
    </Panel>
  );
}

function FromFiles() {
  const { files: send } = useStartActions();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const add = (list: FileList | null) =>
    setFiles((cur) => [...cur, ...Array.from(list ?? [])].slice(0, learnLimits.files));
  return (
    <Panel padding="lg" className="flex flex-col gap-4">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(e.dataTransfer.files);
        }}
        className={cn(
          "flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-8 text-center transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
          dragging && "border-primary bg-accent",
        )}
      >
        <Icon name="upload" />
        <span className="text-sm font-medium">Add your price list, menu or brochure</span>
        <span className="text-[13px] text-muted-foreground">
          PDF, Word, text or a photo. Up to {learnLimits.files} files, 20 MB each.
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,.docx,.txt,.csv,image/jpeg,image/png,image/webp"
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
      {files.length ? (
        <ul className="flex flex-col gap-1.5">
          {files.map((f, i) => (
            <li
              key={`${f.name}:${f.size}:${f.lastModified}`}
              className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
            >
              <Icon
                name={f.type.startsWith("image/") ? "image" : "file"}
                size="sm"
                className="text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${f.name}`}
                onClick={() => setFiles((cur) => cur.filter((_, n) => n !== i))}
              >
                <Icon name="close" size="sm" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Problem error={send.error} />
      <Button size="lg" disabled={!files.length || send.isPending} onClick={() => send.mutate(files)}>
        {send.isPending ? "Uploading…" : "Read these"}
      </Button>
    </Panel>
  );
}

const asks = [
  { key: "do", label: "What do you do?", hint: "Family dental clinic in Dubai Marina", rows: 2 },
  {
    key: "prices",
    label: "What do you sell, and for how much?",
    hint: "Cleaning 250 AED\nWhitening 900 AED\nCheck-up free",
    rows: 4,
  },
  { key: "hours", label: "When are you open?", hint: "Saturday to Thursday 9 to 8, Friday closed", rows: 1 },
  { key: "where", label: "Where are you?", hint: "Marina Plaza, 2nd floor, next to the tram", rows: 1 },
  {
    key: "ask",
    label: "What do customers ask most, and what do you answer?",
    hint: "Do you take insurance? Yes, Daman and AXA.",
    rows: 3,
  },
] as const;

function FromAnswers() {
  const { learn } = useStartActions();
  const [values, setValues] = useState<Record<string, string>>({});
  const text = asks
    .map((a) => [a.label, values[a.key]?.trim()] as const)
    .filter(([, v]) => v)
    .map(([label, v]) => `${label}\n${v}`)
    .join("\n\n");
  return (
    <Panel padding="lg">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (text) learn.mutate({ kind: "text", text });
        }}
      >
        <p className="text-[13px] text-muted-foreground">
          Write it the way you'd tell a new colleague. Leave out what you don't need.
        </p>
        {asks.map((a) => (
          <Field key={a.key} label={a.label}>
            <TextArea
              minRows={a.rows}
              maxRows={12}
              maxLength={8000}
              placeholder={a.hint}
              value={values[a.key] ?? ""}
              onChange={(e) => setValues((cur) => ({ ...cur, [a.key]: e.target.value }))}
            />
          </Field>
        ))}
        <Problem error={learn.error} />
        <Button type="submit" size="lg" disabled={text.length < 20 || learn.isPending}>
          {learn.isPending ? "Starting…" : "Teach Mira"}
        </Button>
      </form>
    </Panel>
  );
}
