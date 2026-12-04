import { redirect } from "next/navigation";

import { AuthForm } from "@/components/auth-form";
import { getPasswordHash } from "@/lib/auth";
import { setupPasswordAction } from "@/server/auth";
import { AuthSplit } from "@/components/auth-split";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  if (getPasswordHash()) redirect("/login");
  return (
    <AuthSplit>
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Welcome to Rolo</h1>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Choose the password that protects your Rolo. Make it long — it is the only key.
        </p>
        <p className="text-xs text-muted-foreground">
          Running your own copy? A forgotten password is reset on the server with{" "}
          <code className="font-mono">npm run reset-password</code>.
        </p>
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
                  autoFocus: true,
                  hint: "The code this server was started with — it proves this Rolo is yours to set up.",
                },
              ]
            : []),
          {
            name: "password",
            label: "Password",
            autoFocus: !process.env.ROLO_SETUP_TOKEN,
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
