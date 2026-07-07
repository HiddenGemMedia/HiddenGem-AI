import { google } from "googleapis";
import { getValidOpsToken } from "./oauth";

async function getGmail(asUser?: string | null) {
  const token = await getValidOpsToken(asUser);
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: token });
  return google.gmail({ version: "v1", auth });
}

function buildRawEmail(to: string, subject: string, body: string): string {
  const email = [
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    body,
  ].join("\r\n");
  return Buffer.from(email).toString("base64url");
}

export async function sendOpsEmail(to: string, subject: string, body: string, asUser?: string | null) {
  const gmail = await getGmail(asUser);
  const raw = buildRawEmail(to, subject, body);
  const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
  return res.data;
}

export async function searchOpsEmails(query: string, maxResults = 10, asUser?: string | null) {
  const gmail = await getGmail(asUser);
  const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults });
  const messages = list.data.messages ?? [];
  if (!messages.length) return [];

  const details = await Promise.all(
    messages.slice(0, 5).map(async (m) => {
      const msg = await gmail.users.messages.get({
        userId: "me",
        id: m.id!,
        format: "metadata",
        metadataHeaders: ["Subject", "From", "Date"],
      });
      const headers = msg.data.payload?.headers ?? [];
      const get = (name: string) => headers.find((h) => h.name === name)?.value ?? "";
      return {
        id: m.id,
        subject: get("Subject"),
        from: get("From"),
        date: get("Date"),
        snippet: msg.data.snippet,
      };
    })
  );
  return details;
}
