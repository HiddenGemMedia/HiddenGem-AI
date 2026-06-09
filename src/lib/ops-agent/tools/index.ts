import { manageTasksTool, executeManageTasks } from "./manage-tasks";
import { listCalendarEventsTool, createCalendarEventTool, executeListCalendarEvents, executeCreateCalendarEvent } from "./google-calendar";
import { sendEmailTool, searchEmailsTool, executeSendEmail, executeSearchEmails } from "./google-mail";
import { searchDriveTool, executeSearchDrive } from "./google-drive";
import { saveMemoryTool, executeSaveMemory } from "./save-memory";
import { searchWebTool, executeSearchWeb } from "./search-web";
import { teamWorkloadTool, executeTeamWorkload } from "./team-workload";
import { clientHealthTool, executeClientHealth } from "./client-health";
import { checkWebsiteTool, executeCheckWebsite, checkDomainTool, executeCheckDomain } from "./monitoring";

export const OPS_TOOLS = [
  manageTasksTool,
  teamWorkloadTool,
  clientHealthTool,
  checkWebsiteTool,
  checkDomainTool,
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
    case "team_workload":          return executeTeamWorkload();
    case "client_health":          return executeClientHealth(input);
    case "check_website":          return executeCheckWebsite(input);
    case "check_domain":           return executeCheckDomain(input);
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
