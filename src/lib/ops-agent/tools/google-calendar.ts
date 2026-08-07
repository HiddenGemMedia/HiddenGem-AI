import type { Tool } from "@anthropic-ai/sdk/resources";
import { listCalendarEvents, createCalendarEvent } from "@/lib/google-ops/calendar";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";

export const listCalendarEventsTool: Tool = {
  name: "list_calendar_events",
  description: "List upcoming Google Calendar events. Always call this before stating any meeting details.",
  input_schema: {
    type: "object" as const,
    properties: {
      date_from: { type: "string", description: "Start date YYYY-MM-DD. Defaults to today." },
      date_to: { type: "string", description: "End date YYYY-MM-DD. Defaults to 7 days from now." },
      max_results: { type: "number", description: "Max events. Default 20." },
    },
    required: [],
  },
};

export const createCalendarEventTool: Tool = {
  name: "create_calendar_event",
  description: "Schedule a new meeting or event in Google Calendar. Proposed times must fall between 9:00 AM and 5:00 PM Eastern unless the user explicitly requests an outside-hours slot.",
  input_schema: {
    type: "object" as const,
    properties: {
      title: { type: "string" },
      start_datetime: { type: "string", description: "ISO 8601, e.g. 2025-06-10T14:00:00" },
      end_datetime: { type: "string", description: "ISO 8601" },
      description: { type: "string" },
      attendees: { type: "array", items: { type: "string" }, description: "Email addresses" },
      confirmed: { type: "boolean", description: "Set true only after the user has confirmed the booking" },
      location: { type: "string" },
      timezone: { type: "string", description: "e.g. America/New_York. Default UTC." },
    },
    required: ["title", "start_datetime", "end_datetime"],
  },
};

export async function executeListCalendarEvents(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const today = new Date().toISOString().split("T")[0];
  const from = (input.date_from as string) ?? today;
  const toDate = new Date(from);
  toDate.setDate(toDate.getDate() + 7);
  const to = (input.date_to as string) ?? toDate.toISOString().split("T")[0];

  const items = await listCalendarEvents(`${from}T00:00:00Z`, `${to}T23:59:59Z`, (input.max_results as number) ?? 20, ctx.user?.email);
  const events = items.map((e) => ({
    id: e.id,
    title: e.summary ?? "(No title)",
    start: e.start?.dateTime ?? e.start?.date,
    end: e.end?.dateTime ?? e.end?.date,
    description: e.description,
    location: e.location,
    attendees: e.attendees?.map((a) => a.displayName ?? a.email),
  }));
  return { events, count: events.length };
}

export async function executeCreateCalendarEvent(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const tz = (input.timezone as string) ?? "America/New_York";
  // Same write discipline as email/chat/asana: autonomous runs stage for
  // approval, interactive runs draft first and execute only on confirmed=true.
  if (ctx.autonomous) {
    const { data, error } = await getOpsDb()
      .from("ops_approvals")
      .insert({
        action_type: "create_calendar_event",
        payload: { ...input, timezone: tz, confirmed: undefined },
        summary: `Calendar: "${String(input.title).slice(0, 60)}" ${input.start_datetime} - ${input.end_datetime} (${tz})`,
        source: ctx.source ?? "autonomous",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { executed: false, staged_for_approval: true, approval_id: data.id, warning: "NOTHING HAS BEEN BOOKED YET - the event is staged for human approval on the agents page. Do not tell the user it was booked." };
  }
  if (!input.confirmed) {
    return {
      executed: false,
      draft: true,
      title: input.title, start: input.start_datetime, end: input.end_datetime, timezone: tz,
      attendees: input.attendees ?? [],
      warning: "NOTHING HAS BEEN BOOKED YET. This is only a draft - show it, get approval, then call again with confirmed=true. Never report a draft as booked.",
    };
  }
  const event = await createCalendarEvent({
    summary: input.title as string,
    description: input.description as string | undefined,
    location: input.location as string | undefined,
    start: { dateTime: input.start_datetime as string, timeZone: tz },
    end: { dateTime: input.end_datetime as string, timeZone: tz },
    attendees: (input.attendees as string[] | undefined)?.map((email) => ({ email })),
  }, ctx.user?.email);
  return { success: true, event_id: event.id, link: event.htmlLink };
}
