import { redirect } from "next/navigation";

import { AuthForm } from "@/components/auth-form";
import { getPasswordHash, isAuthenticated } from "@/lib/auth";
import { signupUrl } from "@/lib/hosted";
import { loginAction } from "@/server/auth";
import { AuthSplit } from "@/components/auth-split";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (!getPasswordHash()) redirect("/setup");
  if (await isAuthenticated()) redirect("/today");
  const signup = signupUrl();
  return (
    <AuthSplit>
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Welcome back</h1>
        <p className="text-[13px] text-muted-foreground">Enter your password to open Rolo.</p>
      </div>
      <AuthForm
        action={loginAction}
        fields={[{ name: "password", label: "Password", autoFocus: true }]}
        submitLabel="Log in"
      />
      {signup ? (
        <p className="border-t border-border pt-4 text-xs text-muted-foreground">
          This is one person&rsquo;s Rolo. Invited to try it?{" "}
          <a href={signup} className="font-medium text-foreground underline underline-offset-2">
            Get a Rolo of your own
          </a>
          .
        </p>
      ) : null}
    </div>
    </AuthSplit>
  );
}
