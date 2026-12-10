import { AiPanel } from "@/components/ai-panel";
import { AskPanel } from "@/components/ask-panel";
import { VoicePanel } from "@/components/voice-panel";
import { requireAuth } from "@/lib/auth";
import { isHosted } from "@/lib/hosted";
import { readAiAudit, readSuggestions, readVoice } from "@/server/ai";
import { aiEnabled } from "@/server/ai-client";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Sparkles } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function AiPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const enabled = aiEnabled();
  const hosted = isHosted();
  // The review queue is the owner's whether or not the in-app AI is on:
  // Claude suggests tags through the connector too (SPEC §17).
  const suggestions = await readSuggestions();
  const voice = enabled ? await readVoice() : null;
  const audit = await readAiAudit();

  return (
    <div>
      <PageHeader
        title="AI"
        meta={suggestions.length > 0 ? `${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"} to review` : null}
        description="Suggestions wait here for your yes or no — nothing an AI proposes is applied by itself — and every call it made is listed."
      />
      {!enabled ? (
        <div className="mx-auto w-full max-w-3xl px-5 pt-5">
          <EmptyState icon={Sparkles} title="AI features are switched off">
            When they are on you can search in plain words (“founders I have not spoken to this
            year”), get tag suggestions to approve, a reason to reach out when someone changes
            job, and a short summary of a long note. Nothing is ever applied without your yes.
          </EmptyState>
          {hosted ? (
            <p className="mt-3 text-xs text-muted-foreground">
              They are not part of this early version of Rolo yet. Suggestions your own Claude makes through the
              connector still arrive here for you to approve.
            </p>
          ) : (
          <details className="mt-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">
              Running your own copy of Rolo? How to switch them on
            </summary>
          <p className="mt-2 leading-relaxed">
            Set <code>OPENAI_API_KEY</code> and{" "}
            <code>OPENAI_MODEL</code>, <code>GEMINI_API_KEY</code> and{" "}
            <code>GEMINI_MODEL</code> (free tier at aistudio.google.com —
            e.g. <code>gemini-3.6-flash</code>), <code>GROQ_API_KEY</code>{" "}
            and <code>GROQ_MODEL</code> (free tier at console.groq.com — e.g.{" "}
            <code>openai/gpt-oss-120b</code>), or{" "}
            <code>ANTHROPIC_API_KEY</code> and <code>ANTHROPIC_MODEL</code>,
            in the server&apos;s environment and restart it.
          </p>
          </details>
          )}
        </div>
      ) : null}
      {enabled && <AskPanel />}
      {voice && (
        <div className="mx-auto w-full max-w-3xl px-5 pb-2">
          <VoicePanel initial={voice} />
        </div>
      )}
      <AiPanel enabled={enabled} suggestions={suggestions} audit={audit} />
    </div>
  );
}
