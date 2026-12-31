"use client";

import { Button } from "@relay/ui/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@relay/ui/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui/ui/popover";
// Icons: imported from lucide-react until the shared Icon component lands.
import { ChevronDown, CircleHelp, LogOut, Menu, Search, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ContactsNav } from "@/components/contacts/contacts-nav";
import { InboxNav } from "@/components/inbox/inbox-nav";
import { useCounts } from "@/components/inbox/queries";
import { UnreadBadge } from "@/components/inbox/unread-badge";
import { signOut } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { useBranch } from "./branch-context";
import { currentSubTopic, HELP_LINK, type Section, sectionForPath, sections } from "./nav-config";
import { SubTopicLinksFromUrl, useSwitchBranch } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";
import { useSectionAccess } from "./use-sections";

/** Rows big enough for a thumb (44 px). */
const row = (active: boolean) =>
  cn(
    "flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
    active ? "bg-nav-active font-medium text-nav-foreground" : "text-foreground hover:bg-nav-active",
  );

/** "Teach" inside AI agent, "Overview" inside Insights: the page of the section you're on. */
function CurrentPage({ section }: { section: Section }) {
  const label = currentSubTopic(section, useSearchParams().get("view"))?.label;
  // "All" and "Everything" say nothing next to the section's name.
  return label && ![section.label, "All", "Everything"].includes(label) ? (
    <span className="truncate font-normal text-nav-muted">{label}</span>
  ) : null;
}

/**
 * The section's name in the top bar, and the way to its other pages: what the second column of the
 * sidebar shows on a wide screen (Mira's pages, the reports, the inbox's views and channels).
 */
function SectionPages({ section }: { section: Section }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${section.label}: choose a page`}
          className="flex h-11 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-sm font-semibold outline-none hover:bg-nav-active focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0">{section.label}</span>
          {/* Conversations and Contacts name the current view on the page itself. */}
          {section.id === "conversations" || section.id === "contacts" ? null : (
            <Suspense fallback={null}>
              <CurrentPage section={section} />
            </Suspense>
          )}
          <ChevronDown className="size-4 shrink-0 text-nav-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="scroll-thin max-h-(--radix-popover-content-available-height) w-64 overflow-y-auto p-2"
        // Picking a page closes the list.
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) setOpen(false);
        }}
      >
        <nav aria-label={`${section.label} pages`} className="flex flex-col">
          <Suspense fallback={null}>
            {section.id === "conversations" ? (
              <InboxNav section={section} itemClass={row} />
            ) : section.id === "contacts" ? (
              <ContactsNav itemClass={row} />
            ) : (
              <SubTopicLinksFromUrl section={section} itemClass={row} />
            )}
          </Suspense>
        </nav>
      </PopoverContent>
    </Popover>
  );
}

/** The top bar below the md breakpoint, where the sidebar is hidden. */
export function MobileNav({ onOpenPalette }: { onOpenPalette: () => void }) {
  const pathname = usePathname();
  const current = sectionForPath(pathname);
  const allowed = useSectionAccess();
  const router = useRouter();
  const { branches, branch } = useBranch();
  const switchBranch = useSwitchBranch();
  const unread = useCounts(branch.id).data?.unread ?? 0;
  const leave = async () => {
    await signOut();
    router.replace("/sign-in");
  };
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-nav-border bg-nav px-2 text-nav-foreground md:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={unread ? `Open menu, ${unread} unread chats` : "Open menu"}
            className="relative size-11 text-nav-foreground hover:bg-nav-active hover:text-nav-foreground"
          >
            <Menu />
            <UnreadBadge
              count={unread}
              className="absolute top-0.5 right-0 h-4 min-w-4 px-1 text-[10px] ring-2 ring-nav"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-60 [&_[role^=menuitem]]:min-h-11">
          {sections
            .filter((s) => allowed(s.id))
            .map((s) => (
              <DropdownMenuItem key={s.id} asChild>
                <Link href={s.href} aria-current={current?.id === s.id ? "page" : undefined}>
                  <s.icon />
                  <span className="flex-1">{s.label}</span>
                  {s.id === "conversations" ? <UnreadBadge count={unread} label="unread chats" /> : null}
                </Link>
              </DropdownMenuItem>
            ))}
          <DropdownMenuSeparator />
          {branches.length > 1 ? (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                Branch
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup value={branch.id} onValueChange={switchBranch}>
                {branches.map((b) => (
                  <DropdownMenuRadioItem key={b.id} value={b.id}>
                    <span className="truncate">{b.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem asChild>
            <Link href="/settings/branches">
              <Settings />
              Settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={HELP_LINK}>
              <CircleHelp />
              Email us for help
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={leave}>
            <LogOut />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="flex min-w-0 flex-1">
        {current ? (
          <SectionPages section={current} />
        ) : (
          <span className="truncate px-1.5 text-sm font-semibold">
            {pathname.startsWith("/settings") ? "Settings" : "Relay"}
          </span>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Search or jump to"
        onClick={onOpenPalette}
        className="size-11 text-nav-muted hover:bg-nav-active hover:text-nav-foreground"
      >
        <Search />
      </Button>
      <ThemeToggle side="bottom" className="size-11" />
    </header>
  );
}
