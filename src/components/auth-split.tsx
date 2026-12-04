import { CalendarCheck, HeartHandshake, ShieldCheck } from "lucide-react";

import { Brand } from "@/components/brand";

// Sign-in and first run: the form on one side, what the product is on the
// other — the first screen a new person ever sees says what they are
// signing in to. Not used by the connector's consent page, which must show
// nothing but the request it is asking about.

const POINTS = [
  {
    icon: HeartHandshake,
    title: "Never lose touch",
    body: "Say how often you want to hear from the people who matter. Rolo tells you when it has been too long.",
  },
  {
    icon: CalendarCheck,
    title: "No data entry",
    body: "Meetings and the emails you send are logged for you, and your contacts come in from a file in one go.",
  },
  {
    icon: ShieldCheck,
    title: "Yours, and private",
    body: "Rolo reads who and when, never the text of your email. Everything you own exports in one download.",
  },
];

export function AuthSplit({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <Brand className="mb-8 text-base" />
          {children}
        </div>
      </div>
      <aside className="hidden flex-col justify-center border-l border-border bg-sidebar px-12 py-12 lg:flex">
        <p className="max-w-md text-2xl font-semibold leading-snug tracking-tight">
          The people who matter, kept close — without the busywork.
        </p>
        <ul className="mt-10 max-w-md space-y-6">
          {POINTS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3.5">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                <Icon className="size-4" />
              </span>
              <div>
                <p className="text-sm font-medium">{title}</p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{body}</p>
              </div>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
