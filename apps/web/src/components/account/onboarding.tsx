"use client";

import { websiteAddress, websiteFromEmail } from "@relay/core/learn";
import { FieldGroup } from "@relay/ui/components/field";
import { Form, FormError, FormField, useZodForm } from "@relay/ui/components/form";
import { TextInput } from "@relay/ui/components/text-input";
import { Button } from "@relay/ui/ui/button";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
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
    <AuthFrame panel="onboarding">
      {setup ? (
        <SetupForm
          setup={setup}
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

function SetupForm({ setup, onDone }: { setup: Setup; onDone: () => void }) {
  // What's made stays made: after an error, Continue carries on from there instead of making it twice.
  const [hasBusiness, setHasBusiness] = useState(!!setup.business);
  const form = useZodForm(schema, {
    defaultValues: {
      person: setup.name,
      name: setup.business?.name ?? "",
      website: websiteFromEmail(setup.email),
    },
  });

  return (
    <>
      <AuthHeading
        title="Tell us about your business"
        description="Mira, your AI agent, reads your website and is ready to try in about a minute."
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
    </>
  );
}
