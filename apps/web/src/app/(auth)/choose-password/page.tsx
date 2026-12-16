import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthLoading } from "@/components/account/auth-frame";
import { ChoosePasswordWithParams } from "@/components/account/password-reset";

export const metadata: Metadata = { title: "Choose your password · Relay" };

export default function ChoosePasswordPage() {
  return (
    <Suspense fallback={<AuthLoading />}>
      <ChoosePasswordWithParams />
    </Suspense>
  );
}
