import { google } from "googleapis";
import { getOpsDb } from "@/lib/supabase/ops-service";

export const OPS_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "openid",
  "email",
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

export function getOpsAuthUrl(): string {
  const oauth2 = createOAuthClient();
  return oauth2.generateAuthUrl({
    access_type: "offline",
    scope: OPS_SCOPES,
    prompt: "consent",
  });
}

export async function exchangeOpsCode(code: string) {
  const oauth2 = createOAuthClient();
  const { tokens } = await oauth2.getToken(code);
  return tokens;
}

export async function saveOpsTokens(tokens: {
  access_token?: string | null;
  refresh_token?: string | null;
  expiry_date?: number | null;
  scope?: string | null;
}) {
  const db = getOpsDb();
  const expiry = new Date(tokens.expiry_date ?? Date.now() + 3600 * 1000).toISOString();
  const scopes = tokens.scope?.split(" ") ?? OPS_SCOPES;

  const { data: existing } = await db.from("ops_google_tokens").select("id").limit(1).single();
  if (existing) {
    await db.from("ops_google_tokens").update({
      access_token: tokens.access_token!,
      ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
      token_expiry: expiry,
      scopes,
    }).eq("id", existing.id);
  } else {
    await db.from("ops_google_tokens").insert({
      access_token: tokens.access_token!,
      refresh_token: tokens.refresh_token!,
      token_expiry: expiry,
      scopes,
    });
  }
}

export async function getValidOpsToken(): Promise<string> {
  const db = getOpsDb();
  const { data, error } = await db.from("ops_google_tokens").select("*").limit(1).single();
  if (error || !data) throw new Error("Google account not connected. Please connect at /agents");

  const expiresAt = new Date(data.token_expiry).getTime();
  const bufferMs = 5 * 60 * 1000;
  if (Date.now() < expiresAt - bufferMs) return data.access_token;

  // Refresh
  const oauth2 = createOAuthClient();
  oauth2.setCredentials({ refresh_token: data.refresh_token });
  const { credentials } = await oauth2.refreshAccessToken();
  await db.from("ops_google_tokens").update({
    access_token: credentials.access_token!,
    token_expiry: new Date(credentials.expiry_date ?? Date.now() + 3600 * 1000).toISOString(),
  }).eq("id", data.id);
  return credentials.access_token!;
}

export async function isOpsGoogleConnected(): Promise<boolean> {
  const db = getOpsDb();
  const { data } = await db.from("ops_google_tokens").select("id").limit(1).single();
  return !!data;
}
