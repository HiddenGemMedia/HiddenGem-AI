import { google } from "googleapis";
import { getValidOpsToken } from "./oauth";

async function getDrive(asUser?: string | null) {
  const token = await getValidOpsToken(asUser);
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: token });
  return google.drive({ version: "v3", auth });
}

export async function searchOpsFiles(query: string, maxResults = 10, asUser?: string | null) {
  const drive = await getDrive(asUser);
  const res = await drive.files.list({
    q: `fullText contains '${query.replace(/'/g, "\\'")}' and trashed = false`,
    pageSize: maxResults,
    fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
  });
  return res.data.files ?? [];
}

export async function readOpsDriveFile(fileId: string, mimeType: string, asUser?: string | null): Promise<string> {
  const drive = await getDrive(asUser);

  if (mimeType === "application/vnd.google-apps.document") {
    const docs = google.docs({ version: "v1", auth: drive.context._options.auth });
    const res = await docs.documents.get({ documentId: fileId, fields: "body.content" });
    const paragraphs: string[] = [];
    for (const el of res.data.body?.content ?? []) {
      if (el.paragraph) {
        const text = el.paragraph.elements
          ?.map((e) => e.textRun?.content ?? "")
          .join("") ?? "";
        if (text.trim()) paragraphs.push(text.trim());
      }
    }
    return paragraphs.join("\n");
  }

  // Google Sheets → plain text export
  if (mimeType === "application/vnd.google-apps.spreadsheet") {
    const res = await drive.files.export({ fileId, mimeType: "text/plain" }, { responseType: "text" });
    return res.data as string;
  }

  // Binary/text file → media download
  const res = await drive.files.get({ fileId, alt: "media" }, { responseType: "text" });
  return res.data as string;
}
