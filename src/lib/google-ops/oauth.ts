import { google } from "googleapis";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { encryptToken, decryptToken } from "@/lib/crypto/credentials";

// Data scopes only - deliberately NO openid/email. The ops connection is a
// permission grant for Calendar/Gmail/Drive/Chat, not a sign-in: Jarvis gets
// the user's identity from their verified app session, never from Google here.
// Requesting openid/email turned this into a Google sign-in to (potentially)
// the same OAuth client the app login uses, which entangled it with the
// Supabase auth session and logged the connector out on return.
export const OPS_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly",
  "https://www.googleapis.com/auth/chat.messages.create",
];

const REDIRECT_URI =
  process.env.OPS_GOOGLE_REDIRECT_URI ??
  "http://localhost:3000/api/v1/agents/google/callback";

export function createOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    REDIRECT_URI
  );
}

const norm = (email?: string | null) => email?.trim().toLowerCase() || null;

export function getOpsAuthUrl(userEmail?: string | null): string {
  const oauth2 = createOAuthClient();
  return oauth2.generateAuthUrl({
    access_type: "offline",
    scope: OPS_SCOPES,
    prompt: "consent",
    // Pre-select the right Google account for the logged-in user
    ...(norm(userEmail) ? { login_hint: norm(userEmail)! } : {}),
  });
}

export async function exchangeOpsCode(code: string) {
  const oauth2 = createOAuthClient();
  const { tokens } = await oauth2.getToken(code);
  return tokens;
}

/** Store a user's Google connection (one row per login email). */
export async function saveOpsTokens(
  tokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
    scope?: string | null;
  },
  userEmail: string
) {
  const db = getOpsDb();
  const email = norm(userEmail);
  if (!email) throw new Error("saveOpsTokens requires the user's email");
  const expiry = new Date(tokens.expiry_date ?? Date.now() + 3600 * 1000).toISOString();
  const scopes = tokens.scope?.split(" ") ?? OPS_SCOPES;

  const { data: existing } = await db
    .from("ops_google_tokens").select("id, refresh_token").eq("user_email", email).maybeSingle();
  if (existing) {
    await db.from("ops_google_tokens").update({
      access_token: await encryptToken(tokens.access_token!),
      // Google only returns refresh_token on first consent - keep the old one otherwise
      ...(tokens.refresh_token ? { refresh_token: await encryptToken(tokens.refresh_token) } : {}),
      token_expiry: expiry,
      scopes,
    }).eq("id", existing.id);
  } else {
    await db.from("ops_google_tokens").insert({
      user_email: email,
      access_token: await encryptToken(tokens.access_token!),
      refresh_token: await encryptToken(tokens.refresh_token!),
      token_expiry: expiry,
      scopes,
    });
  }
}

// Resolve which connection to act with.
//
// STRICT when a user is named: a request on behalf of a specific person uses
// THAT person's connection or fails with a clear "connect Google" error. It
// must never fall back to someone else's account - that serves one teammate's
// calendar/email/files to another as if they were their own (this actually
// happened: Jarvis read the owner's calendar and told AnhTuan it was his).
//
// The owner-then-anyone fallback survives ONLY for calls with no user at all
// (legacy system flows with no requester context).
const FALLBACK_OWNER = "leshan@hiddengem.media";

async function resolveTokenRow(userEmail?: string | null) {
  const db = getOpsDb();
  const email = norm(userEmail);
  if (email) {
    const { data } = await db.from("ops_google_tokens").select("*").eq("user_email", email).maybeSingle();
    return data ?? null; // strict: no fallback for a named user
  }
  const { data: owner } = await db.from("ops_google_tokens").select("*").eq("user_email", FALLBACK_OWNER).maybeSingle();
  if (owner) return owner;
  const { data } = await db.from("ops_google_tokens").select("*").order("created_at").limit(1).maybeSingle();
  return data ?? null;
}

export async function getValidOpsToken(userEmail?: string | null): Promise<string> {
  const db = getOpsDb();
  const data = await resolveTokenRow(userEmail);
  if (!data) {
    throw new Error(
      userEmail
        ? `Google isn't connected for ${userEmail} - they need to connect Google on the /agents page before I can read or act on their account.`
        : "No Google account connected. Connect Google on the /agents page."
    );
  }

  const expiresAt = new Date(data.token_expiry).getTime();
  const bufferMs = 5 * 60 * 1000;
  if (Date.now() < expiresAt - bufferMs) return await decryptToken(data.access_token);

  // Refresh
  const oauth2 = createOAuthClient();
  oauth2.setCredentials({ refresh_token: await decryptToken(data.refresh_token) });
  const { credentials } = await oauth2.refreshAccessToken();
  await db.from("ops_google_tokens").update({
    access_token: await encryptToken(credentials.access_token!),
    token_expiry: new Date(credentials.expiry_date ?? Date.now() + 3600 * 1000).toISOString(),
  }).eq("id", data.id);
  return credentials.access_token!;
}

/** With an email: is THAT user connected. Without: is anyone connected. */
export async function isOpsGoogleConnected(userEmail?: string | null): Promise<boolean> {
  const db = getOpsDb();
  const email = norm(userEmail);
  let q = db.from("ops_google_tokens").select("id").limit(1);
  if (email) q = q.eq("user_email", email);
  const { data } = await q.maybeSingle();
  return !!data;
}

/** Remove one user's Google connection. */
export async function disconnectOpsGoogle(userEmail: string): Promise<void> {
  const email = norm(userEmail);
  if (!email) return;
  await getOpsDb().from("ops_google_tokens").delete().eq("user_email", email);
}
