import { manageTasksTool, executeManageTasks } from "./manage-tasks";
import { listCalendarEventsTool, createCalendarEventTool, executeListCalendarEvents, executeCreateCalendarEvent } from "./google-calendar";
import { sendEmailTool, searchEmailsTool, executeSendEmail, executeSearchEmails } from "./google-mail";
import { searchDriveTool, executeSearchDrive } from "./google-drive";
import { saveMemoryTool, executeSaveMemory } from "./save-memory";
import { searchWebTool, executeSearchWeb } from "./search-web";

export const OPS_TOOLS = [
  manageTasksTool,
  listCalendarEventsTool,
  createCalendarEventTool,
  sendEmailTool,
  searchEmailsTool,
  searchDriveTool,
  saveMemoryTool,
  searchWebTool,
];

export async function executeOpsTool(name: string, input: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "manage_tasks":           return executeManageTasks(input);
    case "list_calendar_events":   return executeListCalendarEvents(input);
    case "create_calendar_event":  return executeCreateCalendarEvent(input);
    case "send_email":             return executeSendEmail(input);
    case "search_emails":          return executeSearchEmails(input);
    case "search_drive":           return executeSearchDrive(input);
    case "save_memory":            return executeSaveMemory(input);
    case "search_web":             return executeSearchWeb(input);
    default:                       throw new Error(`Unknown ops tool: ${name}`);
  }
}
