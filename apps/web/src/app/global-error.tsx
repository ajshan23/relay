"use client";

import { ErrorScreen } from "@/components/errors/error-screen";
import "./globals.css";

/** The last resort: the whole page failed, theme and all, so this brings its own document. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en" className="h-full antialiased">
      <title>Relay</title>
      <body className="flex min-h-full flex-col justify-center bg-background font-sans text-foreground">
        <ErrorScreen error={error} retry={retry} area="whole app" />
      </body>
    </html>
  );
}
