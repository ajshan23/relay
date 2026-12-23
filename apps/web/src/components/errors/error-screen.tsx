"use client";

import { asError, reportError } from "@relay/errors";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import { useEffect, useState } from "react";

const RELOADED = "relay:reloaded-for-update";

/**
 * After an update, a tab that was open before still asks for files that are gone. That's not an error:
 * loading the page again gets the new version.
 */
function isOldVersion(error: Error) {
  return (
    error.name === "ChunkLoadError" || /Loading (CSS )?chunk|dynamically imported module/i.test(error.message)
  );
}

/** Shown in place of a page that failed. Reports the error once and shows its reference. */
export function ErrorScreen({ error, retry, area }: { error: unknown; retry: () => void; area: string }) {
  const [reference, setReference] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    const e = asError(error);
    if (isOldVersion(e)) {
      // Once a minute at most, so a file that's really missing doesn't make it reload for ever.
      const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
      if (Date.now() - last > 60_000) {
        sessionStorage.setItem(RELOADED, String(Date.now()));
        setUpdating(true);
        window.location.reload();
        return;
      }
    }
    const digest = (error as { digest?: unknown } | null)?.digest;
    setReference(reportError(e, { area, ids: { digest: typeof digest === "string" ? digest : null } }));
  }, [error, area]);

  if (updating)
    return (
      <EmptyState className="min-h-[60dvh]" icon={<Icon name="refresh" />} title="Getting the new version" />
    );

  return (
    <EmptyState
      className="min-h-[60dvh]"
      icon={<Icon name="alert" />}
      title="This page ran into a problem"
      description={
        <>
          Nothing you saved is lost. Try again, and if it keeps happening, send us this reference
          {reference ? (
            <>
              : <span className="font-mono text-foreground select-all">{reference}</span>
            </>
          ) : null}
          .
        </>
      }
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => retry()}>Try again</Button>
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        </div>
      }
    />
  );
}
