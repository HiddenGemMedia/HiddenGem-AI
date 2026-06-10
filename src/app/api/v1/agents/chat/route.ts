import { NextResponse } from "next/server";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";
import { canUseAgents } from "@/lib/agent-access";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  // Auth is enforced by middleware (Supabase session required)
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Access control - must be granted agent access from the admin page
  if (!(await canUseAgents(req.headers.get("X-User-Email")))) {
    return NextResponse.json({ error: "You don't have access to the agent. Ask an admin to grant it." }, { status: 403 });
  }

  let body: { message: string; sessionId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.message?.trim()) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  // Verified identity from middleware - lets Jarvis know who it's talking to
  const userEmail = req.headers.get("X-User-Email") ?? undefined;
  const rawName = req.headers.get("X-User-Name");
  let userName: string | undefined;
  try { userName = rawName ? decodeURIComponent(rawName) : undefined; } catch { userName = rawName ?? undefined; }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of runOpsAgentStream(body.message, body.sessionId ?? null, { user: { name: userName, email: userEmail } })) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: msg })}\n\n`));
      } finally {
        controller.close();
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
