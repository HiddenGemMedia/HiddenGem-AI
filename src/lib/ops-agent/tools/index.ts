import { manageTasksTool, executeManageTasks } from "./manage-tasks";
import { listCalendarEventsTool, createCalendarEventTool, executeListCalendarEvents, executeCreateCalendarEvent } from "./google-calendar";
import { sendEmailTool, searchEmailsTool, executeSendEmail, executeSearchEmails } from "./google-mail";
import { searchDriveTool, executeSearchDrive } from "./google-drive";
import { listChatSpacesTool, readChatMessagesTool, sendChatMessageTool, executeListChatSpaces, executeReadChatMessages, executeSendChatMessage } from "./google-chat";
import { saveMemoryTool, executeSaveMemory } from "./save-memory";
import { searchWebTool, executeSearchWeb } from "./search-web";
import { teamWorkloadTool, executeTeamWorkload } from "./team-workload";
import { clientHealthTool, executeClientHealth } from "./client-health";
import { checkWebsiteTool, executeCheckWebsite, checkDomainTool, executeCheckDomain, checkVendorStatusTool, executeCheckVendorStatus } from "./monitoring";
import { triageTicketTool, executeTriageTicket } from "./triage";
import { checkEmailDeliveryTool, executeCheckEmailDelivery, meetingActionsTool, executeMeetingActions } from "./integrations";
import {
  asanaBrowseTool, executeAsanaBrowse,
  asanaTasksTool, executeAsanaTasks,
  asanaCreateTaskTool, executeAsanaCreateTask,
  asanaUpdateTaskTool, executeAsanaUpdateTask,
  asanaCommentTool, executeAsanaComment,
} from "./asana";
import { ghlConversationsTool, executeGhlConversations } from "./ghl";
import { manageSchedulesTool, executeManageSchedules } from "./manage-schedules";
import { readBrainTool, executeReadBrain } from "./github-brain";
import { siteHealthTool, executeSiteHealth } from "./site-command";
import type { OpsRunContext } from "../agent";

export const OPS_TOOLS = [
  manageTasksTool,
  manageSchedulesTool,
  teamWorkloadTool,
  clientHealthTool,
  ghlConversationsTool,
  triageTicketTool,
  checkWebsiteTool,
  siteHealthTool,
  checkDomainTool,
  checkVendorStatusTool,
  checkEmailDeliveryTool,
  asanaBrowseTool,
  asanaTasksTool,
  asanaCreateTaskTool,
  asanaUpdateTaskTool,
  asanaCommentTool,
  meetingActionsTool,
  listCalendarEventsTool,
  createCalendarEventTool,
  sendEmailTool,
  searchEmailsTool,
  searchDriveTool,
  listChatSpacesTool,
  readChatMessagesTool,
  sendChatMessageTool,
  saveMemoryTool,
  searchWebTool,
  readBrainTool,
];

export async function executeOpsTool(name: string, input: Record<string, unknown>, ctx: OpsRunContext = {}): Promise<unknown> {
  const result = await executeOpsToolInner(name, input, ctx);
  // Stamp when this result was fetched so the model can tell a live check from
  // one made minutes ago earlier in the conversation.
  return result && typeof result === "object" && !Array.isArray(result)
    ? { ...(result as Record<string, unknown>), checked_at: new Date().toISOString() }
    : result;
}

async function executeOpsToolInner(name: string, input: Record<string, unknown>, ctx: OpsRunContext = {}): Promise<unknown> {
  switch (name) {
    case "manage_tasks":           return executeManageTasks(input, ctx);
    case "manage_schedules":       return executeManageSchedules(input, ctx);
    case "team_workload":          return executeTeamWorkload();
    case "client_health":          return executeClientHealth(input);
    case "ghl_conversations":      return executeGhlConversations(input);
    case "triage_ticket":          return executeTriageTicket(input);
    case "check_website":          return executeCheckWebsite(input);
    case "site_health":            return executeSiteHealth(input);
    case "check_domain":           return executeCheckDomain(input);
    case "check_vendor_status":    return executeCheckVendorStatus(input);
    case "check_email_delivery":   return executeCheckEmailDelivery(input);
    case "asana_browse":           return executeAsanaBrowse(input, ctx);
    case "asana_tasks":            return executeAsanaTasks(input, ctx);
    case "asana_create_task":      return executeAsanaCreateTask(input, ctx);
    case "asana_update_task":      return executeAsanaUpdateTask(input, ctx);
    case "asana_comment":          return executeAsanaComment(input, ctx);
    case "meeting_actions":        return executeMeetingActions(input);
    case "list_calendar_events":   return executeListCalendarEvents(input, ctx);
    case "create_calendar_event":  return executeCreateCalendarEvent(input, ctx);
    case "send_email":             return executeSendEmail(input, ctx);
    case "search_emails":          return executeSearchEmails(input, ctx);
    case "search_drive":           return executeSearchDrive(input, ctx);
    case "list_chat_spaces":       return executeListChatSpaces(input, ctx);
    case "read_chat_messages":     return executeReadChatMessages(input, ctx);
    case "send_chat_message":      return executeSendChatMessage(input, ctx);
    case "save_memory":            return executeSaveMemory(input);
    case "search_web":             return executeSearchWeb(input);
    case "read_brain":             return executeReadBrain(input);
    default:                       throw new Error(`Unknown ops tool: ${name}`);
  }
}
