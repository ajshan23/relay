import { type ReactNode, Suspense } from "react";
import { AuthFrame } from "@/components/account/auth-frame";
import { AuthGuide } from "@/components/account/auth-guide";

/** Signed-out screens: sign in, create an account, confirm email, reset a password, accept an invitation. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <AuthFrame
      guide={
        // The path of an invitation is only known at request time.
        <Suspense>
          <AuthGuide />
        </Suspense>
      }
    >
      {children}
    </AuthFrame>
  );
}
