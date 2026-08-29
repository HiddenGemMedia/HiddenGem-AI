// Defense-in-depth: GHL access from this platform is READ-ONLY by design.
// The client API tokens we hold exist to pull leads/contacts/conversations
// into reports - never to mutate a client's CRM. Mirrors the PMS layer's
// pmsFetch guard (src/lib/pms/safe-fetch.ts).
//
// Two enforcement points:
//  - ghlFetch: REST calls (contacts sync, conversations search) - GET/HEAD only
//  - isReadOnlyGhlRpc: the GHL MCP protocol is POST-based JSON-RPC, so HTTP
//    method can't distinguish reads from writes; classify by RPC method and
//    tool name instead. Anything unrecognized is blocked (fail closed).

import { NET_TIMEOUT, withDeadline } from "../net/timeout";

export class GhlWriteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlWriteBlockedError";
  }
}

/** REST guard - reads only. */
export async function ghlFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    const url = typeof input === "string" ? input : input.toString();
    let host = "unknown-host";
    try { host = new URL(url).host; } catch { /* keep placeholder */ }
    console.error(
      `[GHL-SAFEGUARD] BLOCKED ${method} -> ${host}: the GHL layer is read-only; ` +
        `CRM writes are not permitted from this platform.`
    );
    throw new GhlWriteBlockedError(
      `[GHL-SAFEGUARD] Blocked a non-read ${method} request to GHL. ` +
        `This platform only reads from GoHighLevel; it never creates or modifies CRM data.`
    );
  }
  // GHL reads run behind pages somebody is waiting on, so `standard` rather
  // than `bulk`: a CRM that has stopped answering should surface as an error
  // on the panel, not as a request that never returns.
  return fetch(input, withDeadline(init, NET_TIMEOUT.standard));
}

// Protocol/handshake methods that carry no tool invocation.
const SAFE_RPC_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
]);

// A tool name must LOOK like a read (get/search/list/...) and must not
// contain any write-ish verb. Both conditions - new tool names GHL adds are
// blocked unless they are unambiguously reads.
const READ_NAME = /(^|[_\-.])(get|search|list|read|fetch|view|query)([_\-.]|$)/i;
const WRITE_NAME = /(create|update|delete|remove|add|send|write|upsert|cancel|book|assign|move|merge|import|upload|start|stop|pause|resume|trigger|execute)/i;

type JsonRpcMessage = { method?: unknown; params?: { name?: unknown } };

/** Classify one JSON-RPC message as read-only (true) or potentially writing (false). */
export function isReadOnlyGhlRpc(msg: JsonRpcMessage): boolean {
  const method = typeof msg.method === "string" ? msg.method : "";
  if (SAFE_RPC_METHODS.has(method)) return true;
  if (method === "tools/call") {
    const name = typeof msg.params?.name === "string" ? msg.params.name : "";
    return READ_NAME.test(name) && !WRITE_NAME.test(name);
  }
  // Responses (no method) from the client side of a stream are fine
  if (!method && !("params" in msg)) return true;
  return false;
}

/**
 * Validate a raw MCP request body (single message or batch).
 * Returns null when everything is read-only, or the offending method/tool
 * name when something would write. Unparseable bodies are rejected.
 */
export function findGhlWriteInRpcBody(rawBody: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return "unparseable-body";
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  for (const m of messages) {
    if (typeof m !== "object" || m === null) return "malformed-message";
    const msg = m as JsonRpcMessage;
    if (!isReadOnlyGhlRpc(msg)) {
      const name = typeof msg.params?.name === "string" ? msg.params.name : String(msg.method ?? "unknown");
      return name;
    }
  }
  return null;
}
