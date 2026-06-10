import { google } from "googleapis";
import { getValidOpsToken } from "./oauth";

export type NewCalendarEvent = {
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
  attendees?: { email: string }[];
};

async function getCalendar(asUser?: string | null) {
  const token = await getValidOpsToken(asUser);
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: token });
  return google.calendar({ version: "v3", auth });
}

export async function listCalendarEvents(timeMin: string, timeMax: string, maxResults = 20, asUser?: string | null) {
  const cal = await getCalendar(asUser);
  const res = await cal.events.list({
    calendarId: "primary",
    timeMin,
    timeMax,
    maxResults,
    singleEvents: true,
    orderBy: "startTime",
  });
  return res.data.items ?? [];
}

export async function createCalendarEvent(event: NewCalendarEvent, asUser?: string | null) {
  const cal = await getCalendar(asUser);
  const res = await cal.events.insert({ calendarId: "primary", requestBody: event });
  return res.data;
}
