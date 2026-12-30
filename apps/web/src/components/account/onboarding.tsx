"use client";

import { websiteAddress, websiteFromEmail } from "@relay/core/learn";
import { FieldGroup } from "@relay/ui/components/field";
import { Form, FormError, FormField, useZodForm } from "@relay/ui/components/form";
import { type MiraMood, MiraSays } from "@relay/ui/components/mira";
import { TextInput } from "@relay/ui/components/text-input";
import { Button } from "@relay/ui/ui/button";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { inBranch } from "@/components/contacts/queries";
import { ApiError, api, type Me } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { AuthFrame, AuthHeading, AuthLoading, authButton, authControl } from "./auth-frame";
import { authErrorMessage } from "./auth-helpers";

/** Who is signing up, and what is already there from an earlier try. */
type Setup = {
  /** Their name; empty while it's only the placeholder taken from the email. */
  name: string;
  email: string;
  business: { id: string; name: string } | null;
};

/**
 * First run after sign-up, on one screen: your name, the business and its website. It makes the
 * business and its first branch, sets Mira reading the website, and opens /start where she can be
 * tried. People who already have a business and a branch go to Today.
 */
export function Onboarding() {
  const router = useRouter();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [says, setSays] = useState<Says>(hello);

  useEffect(() => {
    let cancelled = false;
    loadSetup()
      .then((next) => {
        if (cancelled) return;
        if (next === "sign-in") router.replace("/sign-in?next=%2Fonboarding");
        else if (next === "done") router.replace("/today");
        else setSetup(next);
      })
      .catch(() => {
        if (!cancelled) setSetup({ name: "", email: "", business: null });
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <AuthFrame
      panel="onboarding"
      guide={
        <MiraSays mood={says.mood} once={says.once}>
          {says.text}
        </MiraSays>
      }
    >
      {setup ? (
        <SetupForm
          setup={setup}
          onSays={setSays}
          onDone={() => {
            router.replace("/start");
            router.refresh();
          }}
        />
      ) : (
        <AuthLoading />
      )}
    </AuthFrame>
  );
}

/** What Mira does and says above the form. */
type Says = { mood: MiraMood; once?: boolean; text: string };
const hello: Says = {
  mood: "wave",
  once: true,
  text: "Hi, I'm Mira! I'll be answering your customers. What's your name?",
};

type Values = { person: string; name: string; website: string };

/**
 * Her side of the conversation while someone fills in the form. She talks about the field they're in, and
 * uses what they typed before it, so she never greets half a name.
 */
function guide(
  field: keyof Values | null,
  v: Values,
  state: { sending: boolean; wrong: boolean; failed: boolean },
): Says {
  if (state.sending) return { mood: "thinking", text: "Setting things up for you…" };
  if (state.failed)
    return { mood: "worried", once: true, text: "Oh no, that didn't work. The reason is above the button." };
  if (state.wrong)
    return { mood: "worried", once: true, text: "Almost! Have a look at the part marked in red." };
  const first = v.person.trim().split(/\s+/)[0] ?? "";
  const site = v.website.trim() ? websiteAddress(v.website) : null;
  if (field === "website")
    return site
      ? {
          mood: "excited",
          once: true,
          text: `I'll read ${new URL(site).hostname.replace(/^www\./, "")} and be ready to try in about a minute.`,
        }
      : {
          mood: "listening",
          text: "Do you have a website? I'll read it, so I know your prices and opening hours.",
        };
  if (field === "name")
    return first
      ? { mood: "happy", once: true, text: `Nice to meet you, ${first}! What's your business called?` }
      : { mood: "listening", text: "What's your business called?" };
  return hello;
}

/** Works out where to start from `/api/me`. */
async function loadSetup(): Promise<"sign-in" | "done" | Setup> {
  let me: Me | null = null;
  try {
    me = await api<Me>("/me");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return "sign-in";
    // /api/me not reachable: fall back to the session so a signed-out visitor still lands on sign-in.
    const { data } = await authClient.getSession();
    if (!data) return "sign-in";
  }
  if (me?.organization && me.branches.length > 0) return "done";
  const email = me?.user.email ?? "";
  const name = me?.user.name ?? "";
  const setup = { name: name === email.split("@")[0] ? "" : name, email };
  if (me?.organization) return { ...setup, business: me.organization };

  // A business may exist without being the active one on this session (for example after signing in again).
  const { data: orgs } = await authClient.organization.list();
  const first = orgs?.[0];
  if (!first) return { ...setup, business: null };
  await authClient.organization.setActive({ organizationId: first.id });
  return { ...setup, business: { id: first.id, name: first.name } };
}

/** "Rosa's Bakery" gives "rosas-bakery". */
function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "business";
}

const slugTaken = new Set(["ORGANIZATION_ALREADY_EXISTS", "ORGANIZATION_SLUG_ALREADY_TAKEN"]);

const schema = z.object({
  person: z.string().trim().min(1, "Enter your name.").max(80, "Keep it under 80 characters."),
  name: z.string().trim().min(1, "Enter your business name.").max(80, "Keep it under 80 characters."),
  website: z
    .string()
    .trim()
    .refine((v) => !v || websiteAddress(v) !== null, "Enter it like lumendental.com, or leave it empty."),
});

/** Makes the business, trying another address for it when that one is taken. */
async function createBusiness(name: string): Promise<void> {
  const base = slugify(name);
  for (let attempt = 0; attempt < 4; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
    const { data, error } = await authClient.organization.create({ name, slug });
    if (data) {
      // New businesses become active automatically; make sure of it before adding a branch.
      await authClient.organization.setActive({ organizationId: data.id });
      return;
    }
    if (!error?.code || !slugTaken.has(error.code)) throw new Error(authErrorMessage(error));
  }
  throw new Error("Couldn't save that name. Try a slightly different one.");
}

function SetupForm({
  setup,
  onDone,
  onSays,
}: {
  setup: Setup;
  onDone: () => void;
  onSays: (says: Says) => void;
}) {
  // What's made stays made: after an error, Continue carries on from there instead of making it twice.
  const [hasBusiness, setHasBusiness] = useState(!!setup.business);
  const form = useZodForm(schema, {
    defaultValues: {
      person: setup.name,
      name: setup.business?.name ?? "",
      website: websiteFromEmail(setup.email),
    },
  });

  const [field, setField] = useState<keyof Values | null>(setup.name ? "name" : null);
  const values = form.watch() as Values;
  const { isSubmitting, submitCount, errors } = form.formState;
  const says = guide(field, values, {
    sending: isSubmitting,
    wrong: submitCount > 0 && Object.keys(errors).some((k) => k !== "root"),
    failed: !!errors.root,
  });
  const latest = useRef(says);
  latest.current = says;
  // Only when her words change, not on every key.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `latest` is what the words belong to
  useEffect(() => onSays(latest.current), [says.text, onSays]);

  return (
    <div
      className="contents"
      onFocusCapture={(e) => {
        const name = (e.target as HTMLInputElement).name;
        if (name === "person" || name === "name" || name === "website") setField(name);
      }}
    >
      <AuthHeading
        title="Tell us about your business"
        description="Mira is your AI agent. Three quick questions, and you can try her."
      />
      <Form
        form={form}
        onSubmit={async ({ person, name, website }) => {
          if (person !== setup.name) {
            const { error } = await authClient.updateUser({ name: person });
            if (error) throw new Error(authErrorMessage(error));
          }
          if (!hasBusiness) {
            await createBusiness(name);
            setHasBusiness(true);
          }
          let branchId: string;
          try {
            const { branch } = await api<{ branch: { id: string } }>("/branches", {
              method: "POST",
              json: {
                name: "Main",
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
              },
            });
            branchId = branch.id;
          } catch (err) {
            if (err instanceof ApiError && err.status === 403)
              throw new Error("Only the owner or an admin can set this up. Ask them to add a branch.");
            throw new Error("Couldn't set up your business. Try again.");
          }
          // If this can't start, the next screen offers it again and says why.
          if (website)
            await api(inBranch("/start/learn", branchId), {
              method: "POST",
              json: { kind: "website", url: website },
            }).catch(() => {});
          onDone();
        }}
      >
        <FieldGroup>
          <FormField control={form.control} name="person" label="Your name">
            {({ field, control }) => (
              <TextInput
                {...field}
                {...control}
                className={authControl}
                autoFocus={!setup.name}
                autoComplete="name"
                placeholder="Sara Malik"
              />
            )}
          </FormField>
          <FormField control={form.control} name="name" label="Business name">
            {({ field, control }) => (
              <TextInput
                {...field}
                {...control}
                className={authControl}
                autoFocus={!!setup.name}
                autoComplete="organization"
                placeholder="Lumen Dental"
                disabled={hasBusiness}
              />
            )}
          </FormField>
          <FormField
            control={form.control}
            name="website"
            label="Website"
            hint="No website? Leave it empty. You can use a price list instead."
          >
            {({ field, control }) => (
              <TextInput
                {...field}
                {...control}
                className={authControl}
                inputMode="url"
                autoCapitalize="none"
                autoComplete="url"
                spellCheck={false}
                placeholder="lumendental.com"
              />
            )}
          </FormField>
          <FormError />
          <Button type="submit" className={`mt-1 ${authButton}`}>
            {form.formState.isSubmitting ? "Setting up" : "Continue"}
          </Button>
        </FieldGroup>
      </Form>
    </div>
  );
}
