import { NextResponse, type NextRequest } from "next/server";

import { requireAuth } from "@/lib/auth";
import { outboundFetch } from "@/lib/net/fetch";
import { buildProfileUrl } from "@/lib/sync/gmail";
import { exchangeGoogleCode, missingGoogleScopes } from "@/lib/sync/google-auth";
import { ensureSyncJobs } from "@/jobs/scheduler";
import { disconnectAccount, getAccount, googleClientCreds, upsertAccount } from "@/server/sync/accounts";
import { resetGmailBackfill } from "@/server/sync/gmail";
import { verifyOauthState } from "@/server/sync/oauth-state";
import { publicOrigin } from "@/server/sync/request-origin";

function fail(req: NextRequest, code: string): NextResponse {
  return NextResponse.redirect(
    new URL(
      `/settings?tab=integrations&connect_error=${encodeURIComponent(code)}`,
      publicOrigin(req)
    )
  );
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  await requireAuth();
  const origin = publicOrigin(req);
  const params = req.nextUrl.searchParams;
  if (!verifyOauthState(params.get("state"))) return fail(req, "bad-state");
  const code = params.get("code");
  if (!code) return fail(req, params.get("error") ?? "no-code");
  const creds = googleClientCreds();
  if (!creds) return fail(req, "google-creds");

  try {
    const tokens = await exchangeGoogleCode({
      code,
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      redirectUri: new URL("/api/google/callback", origin).toString(),
    });
    const profileRes = await outboundFetch(buildProfileUrl(), {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (!profileRes.ok) {
      return fail(req, `profile-${profileRes.status}`);
    }
    const profile = (await profileRes.json()) as { emailAddress?: string };
    if (!profile.emailAddress) return fail(req, "no-profile-email");

    // Google's consent screen has a tick-box per permission. With one
    // left unticked the connection "worked" and then every sync failed
    // with a permission error nobody could read. Say it now.
    const missing = missingGoogleScopes(tokens.scopes);
    if (missing.length > 0) return fail(req, `missing-permission-${missing.join("-")}`);

    // Reconnecting — after the sign-in expired or was withdrawn — keeps
    // what is there when it is the same mailbox: the place the sync had
    // reached, the other addresses the owner listed as theirs, the
    // calendar. A different mailbox starts clean; the old one's place
    // marks mean nothing in it.
    const existing = getAccount("google");
    const sameMailbox = existing?.accountEmail.toLowerCase() === profile.emailAddress.toLowerCase();
    if (existing && !sameMailbox) {
      resetGmailBackfill();
      disconnectAccount("google");
    }
    upsertAccount({
      provider: "google",
      accountEmail: profile.emailAddress,
      scopes: tokens.scopes,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenExpiresAt: tokens.expiresAt,
      ...(sameMailbox ? {} : { myAddresses: [profile.emailAddress] }),
    });
    ensureSyncJobs(Date.now());
    return NextResponse.redirect(new URL("/settings?tab=integrations&connected=google", origin));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "exchange-failed";
    return fail(req, msg.slice(0, 120));
  }
}
