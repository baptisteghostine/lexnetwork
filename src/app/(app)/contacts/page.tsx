import Link from "next/link";
import { eq } from "drizzle-orm";
import { Plus, SearchX, Upload, Users } from "lucide-react";

import { AiSearch } from "@/components/ai-search";
import { SearchTrigger } from "@/components/command-palette";
import { ContactsList } from "@/components/contacts-list";
import { aiEnabled } from "@/server/ai-client";
import { FilterBar } from "@/components/filter-bar";
import { Button } from "@/components/ui/button";
import { db } from "@/db/client";
import {
  contactSocials,
  contactTags,
  tags as tagsTable,
  views,
} from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { decodeFilterParam } from "@/lib/filters/encode";
import {
  emptyFilterSet,
  parseFilterSet,
  type FilterSet,
  type SortSpec,
} from "@/lib/filters/types";
import { now as currentTime } from "@/lib/time";
import { executeFilter, listGroups, listTags } from "@/server/queries";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const dynamic = "force-dynamic";

// Render cap — a real LinkedIn import lands thousands of contacts, and an
// unbounded server-rendered table makes the page unusable long before the
// Phase 11 virtualization pass. The header still shows the true total.
const PAGE_LIMIT = 500;

const SORTS: { key: string; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "company", label: "Company" },
  { key: "recent", label: "Recently added" },
];

function sortSpec(param: string): SortSpec {
  if (param === "company") return { key: "company", dir: "asc" };
  if (param === "recent") return { key: "recent", dir: "desc" };
  return { key: "name", dir: "asc" };
}

export default async function ContactsPage({
  searchParams,
}: PageProps<"/contacts">) {
  // Layouts and pages render in parallel — the layout's requireAuth() alone
  // does not stop this page's data from entering the response stream, so
  // every protected page guards itself.
  await requireAuth();
  const params = await searchParams;
  const explicitSort = ["name", "company", "recent"].includes(
    String(params.sort)
  );
  let sortParam = explicitSort ? String(params.sort) : "name";

  // Filter source of truth: saved view > ?f= > legacy archived toggle.
  let filter: FilterSet | null = null;
  let activeView: { id: number; name: string } | null = null;
  const viewId = Number(params.view);
  if (Number.isInteger(viewId) && viewId > 0) {
    const v = db.select().from(views).where(eq(views.id, viewId)).get();
    if (v) {
      filter = parseFilterSet(v.filterJson);
      activeView = { id: v.id, name: v.name };
      // A view is "filter set + sort + name" (SPEC §7) — its saved sort
      // applies unless the owner clicked an explicit sort in the header.
      if (!explicitSort && v.sortJson) {
        try {
          const saved = JSON.parse(v.sortJson) as { key?: string };
          if (saved.key === "company" || saved.key === "recent") {
            sortParam = saved.key;
          }
        } catch {
          // Unparseable saved sort — keep the default.
        }
      }
    }
  }
  if (!filter && typeof params.f === "string") {
    filter = decodeFilterParam(params.f);
  }
  if (!filter) {
    filter = emptyFilterSet();
    if (params.archived === "1") {
      filter.clauses.push({ dim: "archived", value: true });
    }
  }
  const archivedView = filter.clauses.some(
    (c) => c.dim === "archived" && c.value
  );

  const pageNum = Math.max(1, Math.floor(Number(params.page)) || 1);
  const offset = (pageNum - 1) * PAGE_LIMIT;

  const nowMs = currentTime();
  const { contacts: rows, total, warnings } = executeFilter(filter, {
    now: nowMs,
    sort: sortSpec(sortParam),
    limit: PAGE_LIMIT,
    offset,
  });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  // Pager links keep the whole current context (sort, filter, view,
  // archived); everything else that changes context drops `page`, which
  // correctly lands back on page 1.
  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    if (explicitSort) q.set("sort", sortParam);
    if (typeof params.f === "string") q.set("f", params.f);
    if (activeView) q.set("view", String(activeView.id));
    if (params.archived === "1") q.set("archived", "1");
    if (n > 1) q.set("page", String(n));
    const qs = q.toString();
    return `/contacts${qs ? `?${qs}` : ""}`;
  };
  const pager =
    totalPages > 1 ? (
      <div className="flex items-center justify-between border-b border-border px-5 py-1.5 text-xs text-muted-foreground">
        <span>
          Showing {total === 0 ? 0 : offset + 1}–{offset + rows.length} of{" "}
          {total}
        </span>
        <span className="flex items-center gap-2">
          {pageNum > 1 ? (
            <Link href={pageHref(pageNum - 1)} className="hover:text-foreground">
              ← Previous
            </Link>
          ) : (
            <span className="opacity-40">← Previous</span>
          )}
          <span className="tabular-nums">
            {Math.min(pageNum, totalPages)} / {totalPages}
          </span>
          {pageNum < totalPages ? (
            <Link href={pageHref(pageNum + 1)} className="hover:text-foreground">
              Next →
            </Link>
          ) : (
            <span className="opacity-40">Next →</span>
          )}
        </span>
      </div>
    ) : null;

  const allTags = listTags();
  const allGroups = listGroups();
  const rowIds = new Set(rows.map((r) => r.id));
  const tagRows = db
    .select({
      contactId: contactTags.contactId,
      id: tagsTable.id,
      name: tagsTable.name,
      color: tagsTable.color,
    })
    .from(contactTags)
    .innerJoin(tagsTable, eq(tagsTable.id, contactTags.tagId))
    .all()
    .filter((t) => rowIds.has(t.contactId));
  const tagsByContact = new Map<
    number,
    { id: number; name: string; color: string }[]
  >();
  for (const t of tagRows) {
    const list = tagsByContact.get(t.contactId) ?? [];
    list.push({ id: t.id, name: t.name, color: t.color });
    tagsByContact.set(t.contactId, list);
  }

  // Social links per visible row (same fetch-then-filter shape as tags
  // above). LinkedIn first — it's the one that's almost always there.
  const socialRows = db
    .select({
      contactId: contactSocials.contactId,
      platform: contactSocials.platform,
      url: contactSocials.url,
    })
    .from(contactSocials)
    .all()
    .filter((s) => rowIds.has(s.contactId));
  const linksByContact = new Map<number, { platform: string; url: string }[]>();
  for (const s of socialRows) {
    const list = linksByContact.get(s.contactId) ?? [];
    list.push({ platform: s.platform, url: s.url });
    linksByContact.set(s.contactId, list);
  }
  for (const list of linksByContact.values()) {
    list.sort(
      (a, b) =>
        Number(b.platform === "linkedin") - Number(a.platform === "linkedin")
    );
  }

  const ai = aiEnabled();

  // Sort tabs and the archive switch. On a phone they get a row of their
  // own under the header, so "New contact" is never pushed off the screen.
  const sortLinks = (
    <>
      <span className="pr-1 text-xs text-muted-foreground">Sort</span>
      {SORTS.map((s) => (
        <Link
          key={s.key}
          href={`/contacts?sort=${s.key}${typeof params.f === "string" ? `&f=${params.f}` : ""}${activeView ? `&view=${activeView.id}` : ""}${archivedView ? "&archived=1" : ""}`}
          aria-current={sortParam === s.key ? "true" : undefined}
          className={`whitespace-nowrap rounded px-2 py-1 text-xs ${
            sortParam === s.key
              ? "bg-accent font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {s.label}
        </Link>
      ))}
      <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <Link
        href={archivedView ? "/contacts" : "/contacts?archived=1"}
        className="whitespace-nowrap rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {archivedView ? "Back to active" : "Archived"}
      </Link>
    </>
  );

  return (
    <div>
      <PageHeader
        title={activeView?.name ?? (archivedView ? "Archived" : "Contacts")}
        meta={total.toLocaleString("en-GB")}
        actions={
          <>
            <div className="hidden items-center gap-1 md:flex">{sortLinks}</div>
            <SearchTrigger variant="button" />
            <Button asChild size="sm">
              <Link href="/contacts/new">
                <Plus />
                New contact
              </Link>
            </Button>
          </>
        }
      />
      <div className="flex items-center gap-1 overflow-x-auto border-b border-border px-5 py-1.5 md:hidden">
        {sortLinks}
      </div>

      {ai && <AiSearch />}

      <FilterBar
        filter={filter}
        sortParam={sortParam === "name" ? "" : sortParam}
        warnings={warnings}
        allTags={allTags.map((t) => ({ id: t.id, name: t.name }))}
        allGroups={allGroups.map((g) => ({ id: g.id, name: g.name }))}
        activeView={activeView}
      />

      {rows.length === 0 ? (
        <>
          {pager}
          <div className="px-5 py-8">
            {total > 0 ? (
              <EmptyState icon={SearchX} title="Nothing on this page">
                There are fewer contacts than this page number. Go back to the first page.
              </EmptyState>
            ) : filter.clauses.length > 0 ? (
              <EmptyState icon={SearchX} title="No contacts match this filter">
                Loosen or remove a filter above to see more people.
              </EmptyState>
            ) : archivedView ? (
              <EmptyState icon={Users} title="Nothing archived">
                Archiving hides someone from your lists without deleting anything about them.
              </EmptyState>
            ) : (
              <EmptyState
                icon={Users}
                title="No contacts yet"
                action={
                  <>
                    <Button asChild size="sm">
                      <Link href="/imports">
                        <Upload />
                        Import contacts
                      </Link>
                    </Button>
                    <Button asChild size="sm" variant="outline">
                      <Link href="/contacts/new">
                        <Plus />
                        Add one by hand
                      </Link>
                    </Button>
                  </>
                }
              >
                Bring in the people you already know from a LinkedIn export, a Google or phone
                contacts file, or a spreadsheet — or start with one person.
              </EmptyState>
            )}
          </div>
        </>
      ) : (
        <>
          {pager}
          <ContactsList
            // A new page, sort, filter or view is a new list: ticks made on
            // the old one must not carry over to people no longer shown.
            key={[pageNum, sortParam, typeof params.f === "string" ? params.f : "", activeView?.id ?? "", archivedView ? "a" : ""].join("|")}
            archivedView={archivedView}
            allTags={allTags}
            aiEnabled={ai}
            now={nowMs}
            rows={rows.map((c) => ({
              id: c.id,
              displayName: c.displayName,
              unnamed: !c.firstName?.trim() && !c.lastName?.trim(),
              title: c.title,
              company: c.company,
              starred: c.starred,
              cadenceDays: c.cadenceDays,
              hasPhoto: c.photoPath !== null,
              overdue: c.nextTouchAt !== null && c.nextTouchAt <= nowMs,
              lastInteractionAt: c.lastInteractionAt,
              links: linksByContact.get(c.id) ?? [],
              tags: tagsByContact.get(c.id) ?? [],
            }))}
          />
          {/* Repeated below the list — after 500 rows, Next belongs here. */}
          {pager}
        </>
      )}
    </div>
  );
}
