"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Bell,
  Bookmark,
  Copy,
  FolderTree,
  Globe2,
  HeartHandshake,
  History,
  Import,
  Send,
  Settings,
  Sparkles,
  Sun,
  Tags,
  Users,
  X,
} from "lucide-react";

import { reorderViewsAction, setViewPinnedAction } from "@/server/views";

// Thirteen destinations in one flat list read as thirteen equal things.
// They are not: four are used every day, the rest are for looking around,
// for reaching new people, and for housekeeping. The grouping says so.
const GROUPS: { label: string | null; items: { href: string; label: string; icon: typeof Sun }[] }[] = [
  {
    label: null,
    items: [
      { href: "/today", label: "Today", icon: Sun },
      { href: "/contacts", label: "Contacts", icon: Users },
      { href: "/keep-in-touch", label: "Keep in touch", icon: HeartHandshake },
      { href: "/reminders", label: "Reminders", icon: Bell },
    ],
  },
  {
    label: "Look around",
    items: [
      { href: "/timeline", label: "Timeline", icon: History },
      { href: "/map", label: "Map", icon: Globe2 },
      { href: "/groups", label: "Groups", icon: FolderTree },
      { href: "/tags", label: "Tags", icon: Tags },
    ],
  },
  {
    label: "Reach out",
    items: [
      { href: "/outreach", label: "Outreach", icon: Send },
      { href: "/ai", label: "AI", icon: Sparkles },
    ],
  },
  {
    label: "Your data",
    items: [
      { href: "/imports", label: "Imports", icon: Import },
      { href: "/duplicates", label: "Duplicates", icon: Copy },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

type ViewLink = { id: number; name: string };

export function SidebarNav({
  dueCount,
  duplicateCount,
  views,
}: {
  dueCount: number;
  duplicateCount: number;
  views: ViewLink[];
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [dragId, setDragId] = useState<number | null>(null);
  const activeViewId = Number(search.get("view"));

  return (
    <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="Main">
      {GROUPS.map((group, g) => (
        <div key={group.label ?? "main"} className={g === 0 ? "space-y-0.5" : "space-y-0.5 pt-4"}>
          {group.label ? (
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground/80">
              {group.label}
            </p>
          ) : null}
          {group.items.map(({ href, label, icon: Icon }) => {
            const active =
              pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors [&_svg]:size-4 ${
                  active
                    ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border [&_svg]:text-primary"
                    : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                }`}
              >
                <Icon />
                <span className="flex-1">{label}</span>
                {(href === "/today" && dueCount > 0) ||
                (href === "/duplicates" && duplicateCount > 0) ? (
                  <span
                    className={`rounded-full px-1.5 py-px text-xs font-semibold tabular-nums ${
                      href === "/today"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {href === "/today" ? dueCount : duplicateCount}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}

      {/* Saved views the owner pinned, below the fixed destinations. */}
      {views.length > 0 && (
        <div className="space-y-0.5 pt-4">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground/80">
            Saved views
          </p>
          {views.map((v) => {
            const active =
              pathname === "/contacts" && activeViewId === v.id;
            return (
              <Link
                key={v.id}
                href={`/contacts?view=${v.id}`}
                draggable
                onDragStart={() => setDragId(v.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragId === null || dragId === v.id) return;
                  const ids = views.map((x) => x.id);
                  const from = ids.indexOf(dragId);
                  const to = ids.indexOf(v.id);
                  ids.splice(from, 1);
                  ids.splice(to, 0, dragId);
                  setDragId(null);
                  startTransition(async () => {
                    await reorderViewsAction(ids);
                    router.refresh();
                  });
                }}
                className={`group flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors [&_svg]:size-4 ${
                  active
                    ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border [&_svg]:text-primary"
                    : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                }`}
              >
                <Bookmark />
                <span className="min-w-0 flex-1 truncate">{v.name}</span>
                <button
                  aria-label={`Unpin view ${v.name}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    startTransition(async () => {
                      await setViewPinnedAction(v.id, false);
                      router.refresh();
                    });
                  }}
                  className="opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
                >
                  <X className="size-3" />
                </button>
              </Link>
            );
          })}
        </div>
      )}
    </nav>
  );
}
