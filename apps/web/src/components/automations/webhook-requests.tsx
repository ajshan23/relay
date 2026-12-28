"use client";

import { createDataTableColumns, DataTable } from "@relay/ui/components/data-table";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { ModalActions } from "@relay/ui/components/modal";
import { SidePanel } from "@relay/ui/components/side-panel";
import { Tag } from "@relay/ui/components/tag";
import { Button } from "@relay/ui/ui/button";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useWebhookRequest, useWebhookRequests, type WebhookRequestRow } from "./queries";
import { webhookResultWords, when } from "./words";

const col = createDataTableColumns<WebhookRequestRow>();
const who = (c: WebhookRequestRow["contact"]) => c?.name ?? (c?.phone ? `+${c.phone}` : null);

/** What came in on the automation's link, newest first, and what became of each. */
export function WebhookRequests({ id }: { id: string }) {
  const list = useWebhookRequests(id);
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = useMemo(() => (list.data?.pages ?? []).flatMap((p) => p.requests), [list.data]);
  const columns = useMemo(
    () => [
      col.display({
        id: "result",
        header: "What happened",
        cell: ({ row }) => (
          <button
            type="button"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-left"
            onClick={() => setOpenId(row.original.id)}
          >
            <Tag size="sm" tone={webhookResultWords[row.original.result].tone}>
              {webhookResultWords[row.original.result].label}
            </Tag>
            {row.original.waitName ? (
              <span className="text-[13px] text-muted-foreground">for “{row.original.waitName}”</span>
            ) : null}
          </button>
        ),
      }),
      col.display({
        id: "contact",
        header: "Contact",
        cell: ({ row }) => {
          const c = row.original.contact;
          return who(c) ? (
            <span className="flex flex-col">
              <span className="font-medium">{who(c)}</span>
              {c?.name && c.phone ? <span className="text-xs text-muted-foreground">+{c.phone}</span> : null}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      }),
      col.accessor("receivedAt", {
        header: "Arrived",
        cell: ({ row }) => <span className="text-muted-foreground">{when(row.original.receivedAt)}</span>,
      }),
      col.display({
        id: "open",
        header: () => <span className="sr-only">Details</span>,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => setOpenId(row.original.id)}>
              Details
            </Button>
          </div>
        ),
      }),
    ],
    [],
  );
  const open = rows.find((r) => r.id === openId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
      <p className="text-sm text-muted-foreground">
        Everything other systems sent to this automation in the last {list.data?.pages[0]?.keepDays ?? 7}{" "}
        days.
      </p>
      <DataTable
        aria-label="Requests"
        columns={columns}
        data={rows}
        loading={list.isPending}
        getRowId={(r) => r.id}
        empty={
          <EmptyState
            icon={<Icon name="integrations" />}
            title="Nothing has arrived yet"
            description="Copy the address from the trigger or the waiting step into your other system. What it sends shows up here."
          />
        }
      />
      {list.hasNextPage ? (
        <Button
          variant="outline"
          className="self-center"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? "Loading…" : "Show older"}
        </Button>
      ) : null}
      <RequestPanel id={id} request={open} onClose={() => setOpenId(null)} />
    </div>
  );
}

function RequestPanel({
  id,
  request,
  onClose,
}: {
  id: string;
  request: WebhookRequestRow | null;
  onClose: () => void;
}) {
  const detail = useWebhookRequest(id, request?.id ?? null);
  const words = request ? webhookResultWords[request.result] : null;
  return (
    <SidePanel
      open={!!request}
      onOpenChange={(o) => !o && onClose()}
      title={words?.label ?? "Request"}
      description={request ? `Arrived ${new Date(request.receivedAt).toLocaleString()}` : undefined}
      width="lg"
      footer={
        request?.runId ? (
          <ModalActions>
            <Button asChild variant="outline">
              <Link href={`/automations/${id}?tab=runs&run=${request.runId}`}>See the run</Link>
            </Button>
          </ModalActions>
        ) : null
      }
    >
      <div className="flex flex-col gap-5 px-6 pb-6">
        <p className="text-sm">{words?.help}</p>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">What it sent</h3>
          {detail.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : detail.data?.data == null ? (
            <p className="text-sm text-muted-foreground">
              {request && ["wrong_header", "unreadable", "too_big"].includes(request.result)
                ? "Not kept, because Relay didn't take it."
                : "Not kept any more: Relay keeps the data of the newest requests only."}
            </p>
          ) : (
            <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-[12px] break-all whitespace-pre-wrap">
              {JSON.stringify(detail.data.data, null, 2)}
            </pre>
          )}
        </section>
      </div>
    </SidePanel>
  );
}
