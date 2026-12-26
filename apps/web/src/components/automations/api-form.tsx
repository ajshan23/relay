"use client";

import { httpMethods } from "@relay/core/agent-tools";
import {
  type AutomationDefinition,
  apiCallLimits,
  apiCallTexts,
  apiOrigin,
  type CallApiConfig,
  pickNameFor,
  readAnswerPart,
  type SavedApiKey,
  variablesUsed,
} from "@relay/core/automations";
import { CheckboxRow, Segmented } from "@relay/ui/components/choice";
import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Field, FieldGroup } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { SelectField } from "@relay/ui/components/select-field";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useState } from "react";
import { PairRows } from "@/components/connect/pair-rows";
import { errorText } from "@/lib/api";
import { type ApiTestResult, type EditorOptions, useApiKeyActions, useApiTest } from "./queries";
import { savedValues } from "./saved-values";
import { InputWithVariables, TextWithVariables } from "./text-with-variables";

/*
 * "Call an API": the request, a saved key, and which parts of the answer to keep. The easy way is to
 * press Test and tick what's needed; the names can be changed below, and parts added by hand.
 */

type FormProps = {
  config: Record<string, unknown>;
  set: (patch: Partial<CallApiConfig>) => void;
  def: AutomationDefinition;
  options?: EditorOptions;
  readOnly: boolean;
};

const methodWords: Record<CallApiConfig["method"], string> = {
  GET: "Look something up (GET)",
  POST: "Send or create (POST)",
  PUT: "Replace (PUT)",
  PATCH: "Change (PATCH)",
  DELETE: "Delete (DELETE)",
};
const methodOptions = httpMethods.map((m) => ({ value: m, label: methodWords[m] }));
const exampleBody = '{\n  "name": "{{contact.name}}",\n  "phone": "{{contact.phone}}"\n}';
const cleanName = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]/g, "_");

export function ApiForm({ config, set, def, options, readOnly }: FormProps) {
  const c = {
    query: [],
    headers: [],
    form: [],
    pick: [],
    body: "",
    bodyType: "none",
    keyId: "",
    ...config,
  } as unknown as CallApiConfig;
  const pairInput =
    (placeholder: string) => (value: string, onChange: (v: string) => void, label: string) => (
      <InputWithVariables
        aria-label={label}
        value={value}
        onChange={onChange}
        def={def}
        options={options}
        placeholder={placeholder}
      />
    );
  return (
    <>
      <Field label="What to do" hint={methodHint[c.method]}>
        <SelectField
          options={methodOptions}
          value={c.method}
          onValueChange={(method) =>
            set({
              method,
              // Sending data usually means JSON: start with an example instead of an empty box.
              ...(["POST", "PUT", "PATCH"].includes(method) && c.bodyType === "none" && !c.body
                ? { bodyType: "json", body: exampleBody }
                : {}),
            })
          }
        />
      </Field>
      <TextWithVariables
        label="Address"
        mono
        rows={2}
        placeholder="https://shop.example.com/api/orders/{{answers.order}}"
        value={c.url}
        onChange={(url) => set({ url: url.replace(/\s+/g, "") })}
        def={def}
        options={options}
      />
      <KeyPicker config={c} set={set} keys={options?.apiKeys ?? []} readOnly={readOnly} />
      <PairRows
        stacked
        label="Query"
        max={30}
        rows={c.query}
        onChange={(query) => set({ query })}
        keyPlaceholder="phone"
        valuePlaceholder=""
        renderValue={pairInput("{{contact.phone}}")}
      />
      <PairRows
        stacked
        label="Headers"
        max={30}
        hint="Keep keys and passwords out of here: save them as a key above."
        rows={c.headers}
        onChange={(headers) => set({ headers })}
        keyPlaceholder="X-Store"
        valuePlaceholder=""
        renderValue={pairInput("dubai")}
      />
      {c.method === "GET" ? null : (
        <>
          <Field label="Data to send">
            <Segmented
              aria-label="Data to send"
              value={c.bodyType}
              onChange={(bodyType) =>
                set({ bodyType, ...(bodyType === "json" && !c.body ? { body: exampleBody } : {}) })
              }
              options={[
                { value: "none", label: "None" },
                { value: "json", label: "JSON" },
                { value: "form", label: "Form" },
              ]}
            />
          </Field>
          {c.bodyType === "json" ? (
            <TextWithVariables
              label="JSON"
              mono
              rows={7}
              hint='Text goes in quotes: "{{contact.name}}". Numbers go without.'
              value={c.body}
              onChange={(body) => set({ body })}
              def={def}
              options={options}
            />
          ) : c.bodyType === "form" ? (
            <PairRows
              stacked
              label="Form fields"
              max={50}
              rows={c.form}
              onChange={(form) => set({ form })}
              keyPlaceholder="email"
              valuePlaceholder=""
              renderValue={pairInput("{{contact.email}}")}
            />
          ) : null}
        </>
      )}
      <Field
        label="Name of the answer"
        hint={
          <>
            Later steps use{" "}
            <code className="font-mono break-all">{`{{values.${c.saveAs || "name"}.…}}`}</code>
          </>
        }
      >
        <TextInput
          value={c.saveAs}
          maxLength={40}
          onChange={(e) => set({ saveAs: cleanName(e.target.value) })}
        />
      </Field>
      <TestCall config={c} set={set} def={def} options={options} readOnly={readOnly} />
      <Picks config={c} set={set} />
    </>
  );
}

const methodHint: Record<CallApiConfig["method"], string> = {
  GET: "Tried again when their system is slow or down.",
  POST: "Relay never sends it twice by itself.",
  PUT: "Relay never sends it twice by itself.",
  PATCH: "Relay never sends it twice by itself.",
  DELETE: "Relay never sends it twice by itself.",
};

// ---------------------------------------------------------------- what to keep

function Picks({ config: c, set }: { config: CallApiConfig; set: FormProps["set"] }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">Saved from the answer</span>
      {c.pick.length ? (
        c.pick.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and are edited in place
          <div key={i} className="flex flex-col gap-1.5 rounded-md border p-2">
            <div className="flex items-center gap-2">
              <TextInput
                aria-label="Name to save it as"
                className="min-w-0 flex-1 font-mono text-[13px]"
                placeholder="status"
                maxLength={40}
                value={p.name}
                onChange={(e) =>
                  set({
                    pick: c.pick.map((x, j) => (j === i ? { ...x, name: cleanName(e.target.value) } : x)),
                  })
                }
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Don't save ${p.name || "this"}`}
                onClick={() => set({ pick: c.pick.filter((_, j) => j !== i) })}
              >
                <Icon name="close" size="sm" />
              </Button>
            </div>
            <TextInput
              aria-label="Where it is in the answer"
              className="font-mono text-[13px]"
              placeholder="order.status"
              value={p.path}
              onChange={(e) =>
                set({ pick: c.pick.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })
              }
            />
          </div>
        ))
      ) : (
        <p className="text-[13px] text-muted-foreground">
          Nothing yet. Run a test and tick what you need, or add it by hand.
        </p>
      )}
      {c.pick.length < apiCallLimits.picks ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="-ml-2 self-start"
          onClick={() => set({ pick: [...c.pick, { name: "", path: "" }] })}
        >
          <Icon name="add" size="sm" /> Add by hand
        </Button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- test

/** Made-up values for the test, so nobody's real details are sent by accident. */
const samples: Record<string, string> = {
  "contact.name": "Asha Rao",
  "contact.first_name": "Asha",
  "contact.phone": "971500000000",
  "contact.email": "asha@example.com",
};

function TestCall({
  config: c,
  set,
  def,
  options,
  readOnly,
}: Omit<FormProps, "config"> & { config: CallApiConfig }) {
  const test = useApiTest();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ApiTestResult | null>(null);
  const known = savedValues(def, options);
  const paths = [...new Set(variablesUsed(apiCallTexts(c).join("\n")))];
  const sampleOf = (p: string) => typed[p] ?? samples[p] ?? "";
  if (readOnly) return null;
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">Test it</span>
        <span className="text-[13px] text-muted-foreground">
          Really calls your system{c.method === "GET" ? "" : ", so it may create or change something"}.
        </span>
      </div>
      {paths.map((p) => (
        <Field key={p} label={known.find((k) => k.path === p)?.label ?? p}>
          <TextInput
            size="sm"
            value={sampleOf(p)}
            onChange={(e) => setTyped({ ...typed, [p]: e.target.value })}
          />
        </Field>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        disabled={test.isPending || !apiOrigin(c.url)}
        onClick={() =>
          test.mutate(
            // What isn't finished yet (a row without a name) doesn't stop a test.
            {
              config: { ...c, saveAs: c.saveAs || "api", pick: [] },
              values: Object.fromEntries(paths.map((p) => [p, sampleOf(p)])),
            },
            {
              onSuccess: setResult,
              onError: (err) => notify.error("Test didn't run", { description: errorText(err) }),
            },
          )
        }
      >
        <Icon name="play" size="sm" /> {test.isPending ? "Calling…" : "Run test"}
      </Button>
      {result ? <Answer result={result} config={c} set={set} /> : null}
    </div>
  );
}

function Answer({
  result,
  config: c,
  set,
}: {
  result: ApiTestResult;
  config: CallApiConfig;
  set: FormProps["set"];
}) {
  if (!result.ok)
    return (
      <div className="flex flex-col gap-2" role="status">
        <Tag tone="danger" size="sm" className="self-start">
          Didn't work
        </Tag>
        <p className="text-[13px] break-words text-destructive">{result.error}</p>
        {result.request ? (
          <pre className="max-h-32 overflow-auto rounded-md bg-muted p-2 font-mono text-[12px] break-all whitespace-pre-wrap">
            {result.request.method} {result.request.url}
            {result.request.body ? `\n\n${result.request.body}` : ""}
          </pre>
        ) : null}
      </div>
    );
  const parts = result.paths.length ? result.paths : result.answer === null ? [] : ["$"];
  const toggle = (path: string, on: boolean) =>
    set({
      pick: on
        ? [...c.pick, { path, name: pickNameFor(path, new Set(c.pick.map((p) => p.name))) }]
        : c.pick.filter((p) => p.path !== path),
    });
  const full = c.pick.length >= apiCallLimits.picks;
  return (
    <div className="flex flex-col gap-2" role="status">
      <div className="flex items-center gap-2 text-[13px]">
        <Tag tone="good" size="sm">
          Worked
        </Tag>
        <span className="text-muted-foreground">
          {result.status} · {result.ms} ms
        </span>
      </div>
      {parts.length ? (
        <>
          <span className="text-[13px] font-medium">Tick what later steps need</span>
          <div className="flex max-h-72 flex-col overflow-y-auto">
            {parts.map((p) => {
              const on = c.pick.some((x) => x.path === p);
              return (
                <CheckboxRow
                  key={p}
                  className="py-1.5"
                  label={
                    <span className="font-mono text-[13px] break-all">
                      {p === "$" ? "The whole answer" : p}
                    </span>
                  }
                  description={
                    <span className="line-clamp-2 break-all">
                      {String(readAnswerPart(result.answer, p) ?? "empty")}
                    </span>
                  }
                  checked={on}
                  disabled={!on && full}
                  onCheckedChange={(v) => toggle(p, v)}
                />
              );
            })}
          </div>
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">It worked, and sent nothing back.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the key

const ADD = "__add__";
const NONE = "__none__";

function KeyPicker({
  config: c,
  set,
  keys,
  readOnly,
}: {
  config: CallApiConfig;
  set: FormProps["set"];
  keys: SavedApiKey[];
  readOnly: boolean;
}) {
  const origin = apiOrigin(c.url);
  const { remove } = useApiKeyActions();
  const [confirm, confirmElement] = useConfirm();
  const [editing, setEditing] = useState<SavedApiKey | "new" | null>(null);
  const chosen = keys.find((k) => k.id === c.keyId);
  const fitting = keys.filter((k) => k.origin === origin || k.id === c.keyId);
  const host = origin ? new URL(origin).host : "";

  async function onDelete(key: SavedApiKey) {
    const ok = await confirm({
      title: `Delete “${key.name}”?`,
      description: "It can't be brought back. You'd have to paste the key again.",
      confirmLabel: "Delete key",
      tone: "danger",
    });
    if (!ok) return;
    remove.mutate(key.id, {
      onSuccess: () => notify.success("Key deleted"),
      onError: (err) => notify.error("Not deleted", { description: errorText(err) }),
    });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Field
        label="Key"
        optional
        hint={
          origin
            ? `Kept encrypted, and only ever sent to ${host}.`
            : "Fill in the address first: a key belongs to one website."
        }
      >
        <SelectField
          disabled={!origin || readOnly}
          value={c.keyId || NONE}
          onValueChange={(v) => (v === ADD ? setEditing("new") : set({ keyId: v === NONE ? "" : v }))}
          options={[
            { value: NONE, label: "No key" },
            ...fitting.map((k) => ({ value: k.id, label: `${k.name} (ends ${k.hint})` })),
            { value: ADD, label: "Add a key…" },
          ]}
        />
      </Field>
      {readOnly ? null : (
        <div className="flex gap-1">
          {chosen ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="-ml-2"
              onClick={() => setEditing(chosen)}
            >
              Replace the key
            </Button>
          ) : (
            fitting.map((k) => (
              <Button
                key={k.id}
                type="button"
                size="xs"
                variant="ghost"
                className="-ml-2 text-muted-foreground"
                disabled={remove.isPending}
                onClick={() => void onDelete(k)}
              >
                Delete “{k.name}”
              </Button>
            ))
          )}
        </div>
      )}
      {editing ? (
        <KeyModal
          url={c.url}
          host={host}
          existing={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => set({ keyId: id })}
        />
      ) : null}
      {confirmElement}
    </div>
  );
}

type Kind = "bearer" | "header" | "login";

function KeyModal({
  url,
  host,
  existing,
  onClose,
  onSaved,
}: {
  url: string;
  host: string;
  existing: SavedApiKey | null;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { save } = useApiKeyActions();
  const [kind, setKind] = useState<Kind>(
    existing && existing.header !== "Authorization" ? "header" : "bearer",
  );
  const [name, setName] = useState(existing?.name ?? host.replace(/^(www|api)\./, ""));
  const [header, setHeader] = useState(
    existing && existing.header !== "Authorization" ? existing.header : "X-API-Key",
  );
  const [value, setValue] = useState("");
  const [user, setUser] = useState("");

  const submit = () => {
    const v = value.trim();
    const secret =
      kind === "bearer"
        ? { header: "Authorization", value: /^bearer\s/i.test(v) ? v : `Bearer ${v}` }
        : kind === "header"
          ? { header: header.trim(), value: v }
          : { header: "Authorization", value: `Basic ${base64(`${user.trim()}:${value}`)}` };
    save.mutate(
      { id: existing?.id, name: name.trim(), url, ...secret },
      {
        onSuccess: ({ key }) => {
          notify.success(existing ? "Key replaced" : "Key saved");
          onSaved(key.id);
          onClose();
        },
        onError: (err) => notify.error("Not saved", { description: errorText(err) }),
      },
    );
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={existing ? `Replace the key of “${existing.name}”` : "Add a key"}
      description={
        existing
          ? "Every step that uses it gets the new one at once."
          : `For ${host}. Your other steps can use it too.`
      }
      footer={
        <ModalActions>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              save.isPending ||
              !name.trim() ||
              !value.trim() ||
              (kind === "login" && !user.trim()) ||
              !header.trim()
            }
            onClick={submit}
          >
            {save.isPending ? "Saving…" : "Save key"}
          </Button>
        </ModalActions>
      }
    >
      <FieldGroup className="px-6 pb-5">
        <Field label="Name">
          <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="What kind">
          <Segmented
            aria-label="What kind of key"
            value={kind}
            onChange={setKind}
            options={[
              { value: "bearer", label: "Token" },
              { value: "header", label: "Own header" },
              { value: "login", label: "Login" },
            ]}
          />
        </Field>
        {kind === "header" ? (
          <Field label="Header" hint="Their documentation says which one.">
            <TextInput
              className="font-mono text-[13px]"
              value={header}
              onChange={(e) => setHeader(e.target.value)}
            />
          </Field>
        ) : kind === "login" ? (
          <Field label="Username">
            <TextInput autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
          </Field>
        ) : null}
        <Field
          label={kind === "login" ? "Password" : kind === "bearer" ? "Token" : "Key"}
          hint="Kept encrypted. Nobody can read it again, so keep your own copy."
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
      </FieldGroup>
    </Modal>
  );
}

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
