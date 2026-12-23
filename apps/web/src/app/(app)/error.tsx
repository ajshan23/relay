"use client";

import { ErrorScreen } from "@/components/errors/error-screen";

/** A page inside the app failed: the menu around it stays, so people can carry on elsewhere. */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorScreen error={error} retry={retry} area="page" />;
}
