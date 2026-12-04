import Link from "next/link";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Onboarding } from "@/lib/onboarding";
import { dismissOnboardingAction } from "@/server/settings";

// The getting-started card on Today (SPEC §12a): what to do first, in
// order, with what is already done ticked off. It goes away by itself
// once the essentials are done, or when the owner hides it.

export function GettingStarted({ onboarding }: { onboarding: Onboarding }) {
  const { steps, done, next } = onboarding;
  return (
    <section
      aria-labelledby="getting-started-title"
      data-testid="getting-started"
      className="overflow-hidden rounded-xl border border-primary/20 bg-accent/40"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div>
          <h2 id="getting-started-title" className="text-sm font-semibold">
            Get set up
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Three short steps and Rolo starts telling you who to get back to.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs tabular-nums text-muted-foreground" data-testid="getting-started-progress">
            {done} of {steps.length} done
          </span>
          <form action={dismissOnboardingAction}>
            <Button variant="ghost" size="sm" className="text-muted-foreground">
              Hide
            </Button>
          </form>
        </div>
      </div>
      <div className="mx-4 mt-3 h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${Math.round((done / steps.length) * 100)}%` }}
        />
      </div>
      <ol className="mt-2 divide-y divide-border/70 px-4 pb-2">
        {steps.map((step) => {
          const current = next?.id === step.id;
          return (
            <li key={step.id} className="flex items-start gap-3 py-3" data-done={step.done ? "true" : "false"}>
              <span
                className={
                  step.done
                    ? "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    : "mt-0.5 size-5 shrink-0 rounded-full border-2 border-border bg-background"
                }
                aria-hidden="true"
              >
                {step.done ? <Check className="size-3" strokeWidth={3} /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <p className={`text-[13px] font-medium ${step.done ? "text-muted-foreground line-through" : ""}`}>
                  {step.title}
                  {step.optional && !step.done ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">optional</span>
                  ) : null}
                </p>
                {step.done ? null : (
                  <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{step.body}</p>
                )}
              </div>
              {step.done ? (
                <span className="sr-only">Done</span>
              ) : (
                <Button asChild size="sm" variant={current ? "default" : "outline"} className="shrink-0">
                  <Link href={step.href}>{step.cta}</Link>
                </Button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
