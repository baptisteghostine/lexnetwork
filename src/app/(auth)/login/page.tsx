import { redirect } from "next/navigation";

import { AuthForm } from "@/components/auth-form";
import { getPasswordHash, isAuthenticated } from "@/lib/auth";
import { loginAction } from "@/server/auth";
import { AuthSplit } from "@/components/auth-split";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (!getPasswordHash()) redirect("/setup");
  if (await isAuthenticated()) redirect("/today");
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
    </div>
    </AuthSplit>
  );
}
