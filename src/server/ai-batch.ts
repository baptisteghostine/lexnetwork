import "server-only";

import { and, desc, eq, inArray, isNull, notInArray } from "drizzle-orm";

import { db } from "@/db/client";
import {
  aiSuggestions,
  contactTags,
  contacts,
  tags,
  workHistory,
} from "@/db/schema";
import {
  buildAutoTagPrompt,
  buildAutoTagSystem,
  autoTagFormat,
  parseTagSuggestions,
  type AutoTagContact,
} from "@/lib/ai/prompts";
import { aiEnabled, callAi } from "@/server/ai-client";
import { isRateLimitError } from "@/lib/ai/call";

// The ai_batch_tag job (SPEC §11): batched auto-tag calls whose output
// lands in the ai_suggestions queue — never applied directly. Runs
// through the scheduler so a big batch survives restarts and retries.

const BATCH_SIZE = 8;

export type AiBatchTagPayload = { contactIds: number[] };

export type AiBatchTagStats = {
  contactsProcessed: number;
  suggestionsAdded: number;
  batchErrors: number;
};

/** Contacts with no tags at all — the "all untagged" selection. */
export function untaggedContactIds(): number[] {
  const tagged = [
    ...new Set(
      db
        .select({ id: contactTags.contactId })
        .from(contactTags)
        .all()
        .map((r) => r.id)
    ),
  ];
  return db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      tagged.length > 0
        ? and(isNull(contacts.archivedAt), notInArray(contacts.id, tagged))
        : isNull(contacts.archivedAt)
    )
    .all()
    .map((r) => r.id);
}

function loadAutoTagContacts(ids: number[]): AutoTagContact[] {
  if (ids.length === 0) return [];
  const rows = db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      title: contacts.title,
      company: contacts.company,
      location: contacts.location,
      bio: contacts.bio,
    })
    .from(contacts)
    .where(inArray(contacts.id, ids))
    .all();
  const history = db
    .select({
      contactId: workHistory.contactId,
      company: workHistory.company,
    })
    .from(workHistory)
    .where(inArray(workHistory.contactId, ids))
    .orderBy(desc(workHistory.isCurrent))
    .all();
  const tagRows = db
    .select({
      contactId: contactTags.contactId,
      name: tags.name,
    })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(inArray(contactTags.contactId, ids))
    .all();

  const historyBy = new Map<number, string[]>();
  for (const h of history) {
    const list = historyBy.get(h.contactId) ?? [];
    if (!list.includes(h.company)) list.push(h.company);
    historyBy.set(h.contactId, list);
  }
  const tagsBy = new Map<number, string[]>();
  for (const t of tagRows) {
    const list = tagsBy.get(t.contactId) ?? [];
    list.push(t.name);
    tagsBy.set(t.contactId, list);
  }
  return rows.map((r) => ({
    ...r,
    workHistory: (historyBy.get(r.id) ?? []).slice(0, 6),
    existingTags: tagsBy.get(r.id) ?? [],
  }));
}

/** How long to wait after the provider says "too fast", before each further try of the same batch. */
const RATE_LIMIT_WAITS_MS = [20_000, 60_000, 120_000];

/**
 * One batch job run. Each chunk is one logged model call.
 *
 * On a free tier (30 requests a minute) "Tag everyone" runs into the
 * limit as a matter of course. A refused batch is waited out and tried
 * again; if the provider is still refusing, the run stops there rather
 * than burning the rest of the list against a closed door. Whatever
 * failed is said: a run that tagged 300 of 2,000 used to finish as a
 * success.
 */
export async function runAiBatchTag(
  payloadJson: string | null,
  opts: { sleep?: (ms: number) => Promise<void> } = {}
): Promise<AiBatchTagStats> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  if (!aiEnabled()) {
    throw new Error("AI is not configured — the batch cannot run.");
  }
  let payload: AiBatchTagPayload;
  try {
    payload = JSON.parse(payloadJson ?? "") as AiBatchTagPayload;
  } catch {
    throw new Error("ai_batch_tag job has no valid payload.");
  }
  const ids = [...new Set(payload.contactIds)].filter(
    (n) => Number.isInteger(n) && n > 0
  );
  const allTags = db.select({ name: tags.name }).from(tags).all().map((t) => t.name);
  const system = buildAutoTagSystem(allTags);

  const stats: AiBatchTagStats = {
    contactsProcessed: 0,
    suggestionsAdded: 0,
    batchErrors: 0,
  };
  let lastError = "";
  let stoppedAt: number | null = null;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = loadAutoTagContacts(ids.slice(i, i + BATCH_SIZE));
    if (chunk.length === 0) continue;
    const ask = () =>
      callAi({
        feature: "auto_tag",
        system,
        prompt: buildAutoTagPrompt(chunk),
        maxTokens: 2048,
        outputFormat: autoTagFormat(),
      });
    let result = await ask();
    for (const wait of RATE_LIMIT_WAITS_MS) {
      if (result.ok || !isRateLimitError(result.error)) break;
      await sleep(wait);
      result = await ask();
    }
    if (!result.ok) {
      stats.batchErrors += 1;
      lastError = result.error;
      if (isRateLimitError(result.error)) {
        stoppedAt = i;
        break;
      }
      continue;
    }
    const suggestions = parseTagSuggestions(result.text, chunk, allTags);
    if (suggestions === null) {
      stats.batchErrors += 1;
      lastError = "the model's answer could not be read";
      continue;
    }
    stats.contactsProcessed += chunk.length;
    const now = Date.now();
    for (const s of suggestions) {
      // Re-running a batch before the queue is reviewed must not stack
      // duplicate pending rows for the same contact+tag.
      const pendingDup = db
        .select({ id: aiSuggestions.id, payloadJson: aiSuggestions.payloadJson })
        .from(aiSuggestions)
        .where(
          and(
            eq(aiSuggestions.contactId, s.contactId),
            eq(aiSuggestions.status, "pending"),
            eq(aiSuggestions.kind, "tag")
          )
        )
        .all()
        .some((row) => {
          try {
            const p = JSON.parse(row.payloadJson) as { tagName?: string };
            return p.tagName?.toLowerCase() === s.tagName.toLowerCase();
          } catch {
            return false;
          }
        });
      if (pendingDup) continue;
      db.insert(aiSuggestions)
        .values({
          kind: "tag",
          contactId: s.contactId,
          payloadJson: JSON.stringify({
            tagName: s.tagName,
            isNewTag: s.isNewTag,
            confidence: s.confidence,
            rationale: s.rationale,
          }),
          aiCallId: result.callId,
          status: "pending",
          createdAt: now,
        })
        .run();
      stats.suggestionsAdded += 1;
    }
  }
  if (stats.batchErrors > 0) {
    const left = ids.length - stats.contactsProcessed;
    throw new Error(
      `Tagging got through ${stats.contactsProcessed} of ${ids.length} people` +
        (stats.suggestionsAdded > 0 ? ` (${stats.suggestionsAdded} suggestions are waiting for review)` : "") +
        `; ${left} were not done` +
        (stoppedAt !== null ? " because the AI provider kept refusing for being asked too fast" : "") +
        `: ${lastError}. Run it again later for the rest — people already done are not asked about twice.`
    );
  }
  return stats;
}
