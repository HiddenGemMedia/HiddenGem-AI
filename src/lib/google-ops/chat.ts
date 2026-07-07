import { google } from "googleapis";
import { getValidOpsToken } from "./oauth";

async function getChat(asUser?: string | null) {
  const token = await getValidOpsToken(asUser);
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: token });
  return google.chat({ version: "v1", auth });
}

/** Spaces (rooms + DMs) the user is a member of. */
export async function listChatSpaces(maxResults = 50, asUser?: string | null) {
  const chat = await getChat(asUser);
  const res = await chat.spaces.list({ pageSize: maxResults });
  return (res.data.spaces ?? []).map((s) => ({
    name: s.name, // "spaces/AAAA..." - the ID other calls need
    display_name: s.displayName || "(Direct message)",
    type: s.spaceType,
  }));
}

/** Recent messages in a space, newest first. spaceName is "spaces/...". */
export async function listChatMessages(spaceName: string, maxResults = 25, asUser?: string | null) {
  const chat = await getChat(asUser);
  const res = await chat.spaces.messages.list({
    parent: spaceName,
    pageSize: maxResults,
    orderBy: "createTime desc",
  });
  return (res.data.messages ?? []).map((m) => ({
    sender: m.sender?.name,
    text: m.text ?? m.formattedText ?? "",
    time: m.createTime,
    thread: m.thread?.name,
  }));
}

/** Send a message to a space as the connected user. */
export async function sendChatMessage(spaceName: string, text: string, asUser?: string | null) {
  const chat = await getChat(asUser);
  const res = await chat.spaces.messages.create({
    parent: spaceName,
    requestBody: { text },
  });
  return res.data;
}
