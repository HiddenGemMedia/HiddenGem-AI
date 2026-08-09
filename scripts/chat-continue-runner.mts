// Source for the chat-continue-background Netlify function. The agent's
// import tree uses @/ path aliases, which Netlify's function bundler cannot
// resolve - so scripts/build-functions.mjs prebundles THIS file (with the
// alias mapped) into netlify/functions/chat-continue-background.mjs at build.
import type { Config } from "@netlify/functions";
import { runAgentContinue } from "@/lib/anthropic/agent-continue";

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { tenant_id?: string; conversation_id?: string };
  if (!body.tenant_id || !body.conversation_id) return new Response("Bad request", { status: 400 });

  console.log(`[chat-continue] resuming conversation ${body.conversation_id}`);
  try {
    const result = await runAgentContinue(body.tenant_id, body.conversation_id);
    console.log(`[chat-continue] ${body.conversation_id}: ${result}`);
    return new Response(result);
  } catch (e) {
    console.error(`[chat-continue] ${body.conversation_id} failed:`, e instanceof Error ? e.message : e);
    return new Response("error", { status: 500 });
  }
}

export const config: Config = {};
