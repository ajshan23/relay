"use client";

import { ErrorScreen } from "@/components/errors/error-screen";

/** Everything outside the signed-in app (signing in, onboarding), and the app's own frame. */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorScreen error={error} retry={retry} area="page frame" />;
}
