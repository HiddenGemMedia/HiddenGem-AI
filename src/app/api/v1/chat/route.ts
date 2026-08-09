import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { runAgentStream } from "@/lib/anthropic/agent";
import { dispatchWebhook } from "@/lib/webhooks/dispatcher";
import { canUseChat } from "@/lib/chat-access";

// Edge runtime: no timeout limit, full streaming support on Netlify
export const runtime = "edge";

function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw);
    const type: string = parsed?.error?.type ?? "";
    const msg: string = parsed?.error?.message ?? "";
    if (type === "overloaded_error") return "Anthropic's AI is currently overloaded. Please wait a moment and try again.";
    if (type === "rate_limit_error") return "You've hit the rate limit. Please wait a moment and try again.";
    if (msg) return msg;
  } catch { /* not JSON */ }
  return raw || "Something went wrong. Please try again.";
}

export async function POST(req: NextRequest) {
  type ApiAttachment = { name: string; mediaType: string; data: string };
  let body: { message: string; conversation_id?: string; stream?: boolean; tenant_id?: string; user_id?: string; attachments?: ApiAttachment[] };
  try {
    body = await req.json();
  } catch {
    return error("BAD_REQUEST", "Invalid JSON body");
  }

  // Try API key first, then dashboard session
  const apiKeyAuth = await validateApiKey(req);
  let auth = apiKeyAuth;

  if (!auth && req.headers.get("X-Dashboard-Session") === "1") {
    // Dashboard sessions are gated by the admin-managed chat allowlist. The
    // email header is set (and forgery-stripped) by the middleware after JWT
    // verification. API-key callers above are NOT subject to this - they are
    // tenant-scoped integrations with no user email.
    if (!(await canUseChat(req.headers.get("X-User-Email")))) {
      return error("FORBIDDEN", "Chat access is turned off for your account");
    }
    // tenant_id must be present in the body to scope the request.
    if (body.tenant_id) {
      auth = { tenantId: body.tenant_id, scopes: ["chat", "read"], keyId: "" };
    }
  }

  if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
  if (!auth.scopes.includes("chat") && !auth.scopes.includes("*")) {
    return error("FORBIDDEN", "API key does not have the 'chat' scope");
  }

  if (!body.message?.trim()) {
    return error("BAD_REQUEST", "'message' is required");
  }

  // Validate required configuration before touching the agent
  if (!process.env.ANTHROPIC_API_KEY) {
    return error(
      "INTERNAL_ERROR",
      "ANTHROPIC_API_KEY is not configured. Add it to your environment variables and redeploy."
    );
  }

  const agentOpts = {
    tenantId: auth.tenantId,
    conversationId: body.conversation_id ?? null,
    userMessage: body.message,
    attachments: body.attachments ?? [],
    source: "api" as const,
    userId: body.user_id ?? undefined,
  };

  // Streaming response (SSE)
  if (body.stream !== false) {
    const stream = new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        let closed = false;

        const send = (data: Record<string, unknown>) => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            closed = true; // client went away - keep the agent running so the reply persists
          }
        };

        // SSE comment heartbeat: tool runs and model spin-up produce silent
        // gaps long enough for proxies to kill an idle connection, which left
        // the UI spinning forever. A comment every 10s keeps the pipe warm.
        const heartbeat = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(": hb\n\n"));
          } catch {
            closed = true;
          }
        }, 10000);

        try {
          let conversationId = "";
          for await (const event of runAgentStream(agentOpts)) {
            if (event.type === "start") {
              send({ type: "start", conversation_id: event.conversationId });
            } else if (event.type === "tool_start") {
              send({ type: "tool_start", name: event.name });
            } else if (event.type === "delta") {
              send({ type: "delta", text: event.text });
            } else if (event.type === "done") {
              conversationId = event.conversationId;
              send({
                type: "done",
                conversation_id: event.conversationId,
                input_tokens: event.inputTokens,
                output_tokens: event.outputTokens,
              });

              // Fire webhook
              await dispatchWebhook(auth.tenantId, "chat.completed", {
                conversation_id: event.conversationId,
                input_tokens: event.inputTokens,
                output_tokens: event.outputTokens,
              }).catch(() => {});
            }
          }
          void conversationId;
        } catch (err) {
          send({ type: "error", message: friendlyError(err) });
        } finally {
          clearInterval(heartbeat);
          closed = true;
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  // Non-streaming fallback
  try {
    const { runAgent } = await import("@/lib/anthropic/agent");
    const result = await runAgent(agentOpts);
    await dispatchWebhook(auth.tenantId, "chat.completed", {
      conversation_id: result.conversationId,
    }).catch(() => {});
    return ok({
      conversation_id: result.conversationId,
      message_id: result.messageId,
      content: result.content,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      },
    });
  } catch (err) {
    console.error("[chat]", err);
    return error("INTERNAL_ERROR", "Agent failed to respond");
  }
}
