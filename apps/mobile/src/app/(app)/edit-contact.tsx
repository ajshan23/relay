import type { ContactFieldDef } from "@relay/core/contacts";
import { coerceFieldValue } from "@relay/core/contacts";
import { readPhone, showPhone } from "@relay/core/phone";
import { router, useLocalSearchParams } from "expo-router";
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { ModalScreen } from "@/components/modal-screen";
import { TagPill } from "@/components/tag-pill";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { typedEmail } from "@/lib/addresses";
import { errorText } from "@/lib/api";
import { dateAsTyped, dateToType, typedDate } from "@/lib/contact-fields";
import {
  type ContactChange,
  type ContactDetail,
  type ContactsMeta,
  useBusinessPhone,
  useContact,
  useContactsMeta,
  useSaveContact,
} from "@/lib/contacts";
import { homeCountry } from "@/lib/phone-people";
import { useColors } from "@/lib/theme";

const close = () => (router.canGoBack() ? router.back() : router.replace("/contacts"));

/** Adds a contact, or changes one. */
export default function EditContact() {
  const { id, branch } = useLocalSearchParams<{ id?: string; branch: string }>();
  const colors = useColors();
  const contact = useContact(branch, id);
  const meta = useContactsMeta(branch);
  const error = meta.error ?? contact.error;
  const ready = meta.data && (!id || contact.data);
  if (!ready || !meta.data)
    return (
      <ModalScreen title={id ? "Edit contact" : "New contact"}>
        {error ? (
          <Text color="mutedForeground" style={{ padding: 24 }}>
            {errorText(error)}
          </Text>
        ) : (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
        )}
      </ModalScreen>
    );
  // The form starts once from what's kept; a refresh in the background doesn't undo typing.
  return <Form id={id} branch={branch} meta={meta.data} contact={contact.data?.contact} />;
}

function Form({
  id,
  branch,
  meta,
  contact: c,
}: {
  id?: string;
  branch: string;
  meta: ContactsMeta;
  contact?: ContactDetail["contact"];
}) {
  const save = useSaveContact(branch);
  const ours = useBusinessPhone(branch).data ?? null;
  const country = homeCountry(ours, [], Intl.DateTimeFormat().resolvedOptions().locale);
  const before = useMemo(
    () => ({ name: c?.name ?? "", phone: c?.phone ? showPhone(c.phone) : "", email: c?.email ?? "" }),
    [c],
  );
  const [name, setName] = useState(before.name);
  const [phone, setPhone] = useState(before.phone);
  const [email, setEmail] = useState(before.email);
  const [tagIds, setTagIds] = useState(c?.tagIds ?? []);
  /** Only the fields that were touched. */
  const [fields, setFields] = useState<Record<string, unknown>>({});
  const [wrong, setWrong] = useState<Record<string, string>>({});

  function submit() {
    const problems: Record<string, string> = {};
    const change: ContactChange = {};
    if (name.trim() !== before.name) change.name = name.trim() || null;
    if (phone.trim() !== before.phone) {
      const digits = phone.trim() ? readPhone(phone, country) : null;
      if (phone.trim() && !digits) problems.phone = "Write it with its country code, like +91 98470 55512.";
      change.phone = digits;
    }
    if (email.trim() !== before.email) {
      const address = email.trim() ? typedEmail(email) : null;
      if (email.trim() && !address) problems.email = "That doesn't look like an email address.";
      change.email = address;
    }
    if ([...tagIds].sort().join() !== [...(c?.tagIds ?? [])].sort().join()) change.tagIds = tagIds;
    for (const f of meta.fields) {
      if (!(f.key in fields)) continue;
      const typed = fields[f.key];
      const value = f.type === "date" && typed ? typedDate(String(typed)) : typed;
      const r =
        typed && value === null
          ? { ok: false as const, message: "Write it as day/month/year, like 14/03/1990." }
          : coerceFieldValue(f, value);
      if (r.ok) change.attributes = { ...change.attributes, [f.key]: r.value };
      else problems[f.key] = r.message.replace(`${f.label}: `, "").replace(/^./, (x) => x.toUpperCase());
    }
    if (!name.trim() && !phone.trim() && !email.trim()) problems.name = "Give a name, a number or an email.";
    setWrong(problems);
    if (Object.keys(problems).length) return;
    if (id && !Object.keys(change).length) return close();
    save.mutate(
      { id, change },
      {
        onSuccess: (saved) => {
          close();
          if (!id) router.push({ pathname: "/contact/[id]", params: { id: saved, branch } });
        },
      },
    );
  }

  return (
    <ModalScreen
      title={id ? "Edit contact" : "New contact"}
      footer={
        <View style={{ gap: 10 }}>
          {save.error ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {errorText(save.error)}
            </Text>
          ) : null}
          <Button label="Save" loading={save.isPending} onPress={submit} />
        </View>
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 18, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 24 }}
      >
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          autoFocus={!id}
          autoCapitalize="words"
          autoComplete="off"
          maxLength={120}
          error={wrong.name}
        />
        <TextField
          label="Phone"
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          autoComplete="off"
          placeholder="+91 98470 55512"
          error={wrong.phone}
        />
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          error={wrong.email}
        />
        {meta.tags.length ? (
          <Choices label="Tags">
            {meta.tags.map((t) => (
              <TagPill
                key={t.id}
                name={t.name}
                colour={t.colour}
                selected={tagIds.includes(t.id)}
                onPress={() =>
                  setTagIds((all) => (all.includes(t.id) ? all.filter((x) => x !== t.id) : [...all, t.id]))
                }
              />
            ))}
          </Choices>
        ) : null}
        {meta.fields.map((f) => (
          <Field
            key={f.key}
            field={f}
            value={
              f.key in fields
                ? fields[f.key]
                : f.type === "date"
                  ? dateToType(c?.attributes[f.key])
                  : c?.attributes[f.key]
            }
            error={wrong[f.key]}
            onChange={(v) => setFields((all) => ({ ...all, [f.key]: v }))}
          />
        ))}
      </ScrollView>
    </ModalScreen>
  );
}

function Choices({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 9 }}>
      <Text size="small" weight="medium">
        {label}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>
      {error ? (
        <Text size="small" color="destructive" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** One of the business's own fields, asked the way its kind is answered. */
function Field({
  field: f,
  value,
  error,
  onChange,
}: {
  field: ContactFieldDef;
  value: unknown;
  error?: string;
  onChange: (v: unknown) => void;
}) {
  if (f.type === "boolean")
    return (
      <Choices label={f.label} error={error}>
        {[true, false].map((v) => (
          <Chip
            key={String(v)}
            label={v ? "Yes" : "No"}
            selected={value === v}
            onPress={() => onChange(value === v ? null : v)}
          />
        ))}
      </Choices>
    );
  if (f.type === "select" || f.type === "multi_select") {
    const many = f.type === "multi_select";
    const chosen = many ? (Array.isArray(value) ? value : []) : value ? [value] : [];
    return (
      <Choices label={f.label} error={error}>
        {f.options.map((o) => {
          const on = chosen.includes(o.value);
          const next = many ? (on ? chosen.filter((x) => x !== o.value) : [...chosen, o.value]) : o.value;
          return (
            <Chip
              key={o.value}
              label={o.label}
              selected={on}
              onPress={() => onChange(!many && on ? null : next)}
            />
          );
        })}
      </Choices>
    );
  }
  const date = f.type === "date";
  const text = value === null || value === undefined ? "" : String(value);
  return (
    <TextField
      label={f.label}
      value={text}
      onChangeText={(t) => onChange(date ? dateAsTyped(t, text) : t)}
      placeholder={date ? "Day/month/year" : f.type === "url" ? "https://" : undefined}
      keyboardType={
        date
          ? "number-pad"
          : f.type === "number"
            ? "numbers-and-punctuation"
            : f.type === "phone"
              ? "phone-pad"
              : f.type === "email"
                ? "email-address"
                : f.type === "url"
                  ? "url"
                  : "default"
      }
      autoCapitalize={f.type === "text" ? "sentences" : "none"}
      autoComplete="off"
      error={error}
    />
  );
}
