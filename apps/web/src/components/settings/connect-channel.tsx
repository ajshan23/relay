"use client";

import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import Link from "next/link";
import { useMe } from "@/lib/me";

/**
 * The way out of a screen that needs a channel first: one button to where channels are connected. People
 * who can't connect one are told who can.
 */
export function ConnectChannel({ size }: { size?: "sm" }) {
  const { can } = useMe();
  if (!can("numbers.manage"))
    return <p className="text-sm text-muted-foreground">Ask an owner or admin to connect one.</p>;
  return (
    <Button asChild size={size}>
      <Link href="/settings/channels">
        <Icon name="add" />
        Connect a channel
      </Link>
    </Button>
  );
}
