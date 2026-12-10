import { redirect } from "next/navigation";

import { AuthForm } from "@/components/auth-form";
import { getPasswordHash } from "@/lib/auth";
import { isHosted } from "@/lib/hosted";
import { setupPasswordAction } from "@/server/auth";
import { AuthSplit } from "@/components/auth-split";

export const dynamic = "force-dynamic";

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  if (getPasswordHash()) redirect("/login");
  // The sign-up page sends a new person here with their setup code in
  // the link (SPEC §19), so they only have to choose a password. The code
  // is still checked on the server like one typed by hand.
  const given = (await searchParams).code;
  const code = (Array.isArray(given) ? given[0] : given) ?? "";
  const prefilled = /^[A-Za-z0-9-]{4,64}$/.test(code) ? code : "";
  const hosted = isHosted();
  return (
    <AuthSplit>
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">{hosted ? "Your Rolo is ready" : "Welcome to Rolo"}</h1>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Choose the password that protects your Rolo. Make it long — it is the only key.
        </p>
        {hosted ? (
          <p className="text-xs text-muted-foreground">
            This address is yours alone — bookmark it. Nobody else can sign in here, including whoever invited you.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Running your own copy? A forgotten password is reset on the server with{" "}
            <code className="font-mono">npm run reset-password</code>.
          </p>
        )}
      </div>
      <AuthForm
        action={setupPasswordAction}
        fields={[
          ...(process.env.ROLO_SETUP_TOKEN
            ? [
                {
                  name: "setupCode",
                  label: "Setup code",
                  type: "text" as const,
                  autoComplete: "off" as const,
                  autoFocus: !prefilled,
                  defaultValue: prefilled || undefined,
                  hint: hosted
                    ? "The code you were given when your Rolo was created."
                    : "The code this server was started with — it proves this Rolo is yours to set up.",
                },
              ]
            : []),
          {
            name: "password",
            label: "Password",
            autoFocus: !process.env.ROLO_SETUP_TOKEN || Boolean(prefilled),
            autoComplete: "new-password",
          },
          {
            name: "confirm",
            label: "Confirm password",
            autoComplete: "new-password",
          },
        ]}
        submitLabel="Create password"
      />
    </div>
    </AuthSplit>
  );
}
