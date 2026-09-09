import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { buildOpsSystemPrompt } from "./persona";
import { OPS_TOOLS, executeOpsTool } from "./tools";
import { getBrainIndexSection, getJarvisDoctrine } from "@/lib/github/brain";
import { opsSessionSchema, sessionTitleFromMessage } from "./session-schema";

let _anthropic: Anthropic | null = null;
function getAnthropic() {
  if (!_anthropic) _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _anthropic;
}

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5";
const MAX_ITERATIONS = 10;
/**
 * Room for the answer, and for the thinking that precedes it.
 *
 * This was 4096, which was survivable while the models replied straight away
 * and is not now that they think first: the thinking and the reply share this
 * budget, so a hard question spent the whole of it reasoning, stopped at
 * max_tokens with a thinking block and NO WORDS, and the person was told
 * "I could not finish that one after all". Reproduced 9 Sep 2026 on
 * "which three Asana boards have the most overdue work": three iterations,
 * stop_reason max_tokens, zero characters of answer. Generation is billed on
 * what is produced, so a larger ceiling costs nothing on ordinary turns.
 */
export const MAX_TOKENS = 16_384;

export type OpsStreamEvent =
  | { type: "tool_start"; name: string }
  | { type: "delta"; text: string }
  | { type: "done"; sessionId: string };

export type OpsRunContext = {
  /** True when no human is present (scheduled/cron runs). Outward actions stage approvals instead of executing. */
  autonomous?: boolean;
  /** Where the run came from, e.g. "scheduled:Daily Operations Brief" - recorded on staged approvals. */
  source?: string;
  /** The authenticated person talking to Jarvis (from the verified session, not user input). */
  user?: { name?: string; email?: string };
  /**
   * Stop the run. The Google Chat bridge hands a slow turn to a background
   * worker and aborts the request-bound attempt. This has to stop the run
   * ACTING, not merely stop it writing: an abandoned turn that keeps going
   * would send the same email or create the same Asana task the worker is
   * about to, so the signal is checked before every model round, before every
   * tool, and at the final write.
   */
  signal?: AbortSignal;
  /**
   * Persist the incoming user message. False when the caller has already
   * recorded it, which is what the background worker inherits from the request
   * that gave up on waiting.
   */
  persistUserMessage?: boolean;
  /** Override the model for this run. Set by the Google Chat bridge, which
   *  answers inside a hard 21 second budget and so runs a faster model than the
   *  dashboard. Unset means the platform default below. */
  model?: string;
};

/** Marks the turns Jarvis said before the person had said anything. See below. */
export const WINDOW_OPENER = "(Continuing an earlier exchange. Your own earlier messages follow.)";

/**
 * Open a history window on a user turn, which the Messages API requires.
 *
 * This used to DROP every leading assistant turn, and that quietly threw away
 * real conversation. The case that matters: Jarvis sends somebody a message on
 * its own schedule (the Monday and Thursday quiet-ticket check-in), they reply,
 * and the only thing in their history is Jarvis's own message - so the window
 * opened on an assistant turn, the whole thing was dropped, and Jarvis answered
 * a reply to its own question with "I have not asked you about any tickets".
 *
 * Those turns are now kept behind a marker that says what they are. Nothing is
 * invented: the marker is a frame, and every message after it is one somebody
 * actually sent.
 */
export function openWindowOnUserTurn<T extends { role: string; content: string }>(
  ordered: T[]
): Array<{ role: string; content: string }> {
  if (ordered.length === 0 || ordered[0].role === "user") return ordered;
  return [{ role: "user", content: WINDOW_OPENER }, ...ordered];
}

export async function* runOpsAgentStream(
  userMessage: string,
  sessionId: string | null,
  ctx: OpsRunContext = {}
): AsyncGenerator<OpsStreamEvent> {
  const db = getOpsDb();
  const today = new Date().toISOString().split("T")[0];

  // Resolve or create session.
  //
  // A session created here is stamped with ctx.user.email when there is one,
  // so it is not permanently invisible to everyone (owner_email null matches
  // no owner filter in any route). The remaining caller that lands here is
  // ops-agent/scheduled.ts, whose runs already act AS a person: notify_email
  // if the automation has one, else OPS_MANAGER_EMAIL. That person is the
  // right owner - their Google connection backs every tool call in the run and
  // the result is emailed to them, so the transcript is theirs. Owner stays
  // null only when neither is configured, and for the two system sessions
  // (debug:chat-events, jarvis:accuracy-report) which never come through here.
  let sid = sessionId;
  if (!sid) {
    const schema = await opsSessionSchema();
    const runOwner = ctx.user?.email ? ctx.user.email.toLowerCase() : null;
    // Same rule as the chat route, from the same function: a title inside
    // 00055's partial unique index is unique until 00083 drops that index, so
    // writing raw message text there fails whenever another row already holds
    // it. See sessionTitleFromMessage in ./session-schema.
    const row: Record<string, unknown> = { title: sessionTitleFromMessage(userMessage) };
    if (schema.owner && runOwner) row.owner_email = runOwner;
    const { data: session, error } = await db
      .from("ops_sessions")
      .insert(row)
      .select("id")
      .single();
    // `session!.id` used to be asserted here, so a failed insert surfaced as a
    // TypeError on null from inside the stream. Say what actually happened: the
    // caller turns a thrown error into one error event either way, and the log
    // line is the difference between "the database refused the insert" and a
    // null-property mystery.
    if (error || !session) throw new Error(`Could not create a session: ${error?.message ?? "no row returned"}`);
    sid = session.id;
  }

  // Load history - RECENT WINDOW ONLY. Replaying a whole long session lets
  // stale conclusions outweigh fresh tool results (conversational inertia:
  // Jarvis kept "confirming" a board was private after the underlying bug was
  // fixed, because six old wrong assertions were re-fed every turn). Full
  // history stays in the DB; the model sees the last HISTORY_WINDOW messages.
  const HISTORY_WINDOW = 20;
  const { data: history } = await db
    .from("ops_messages")
    .select("role, content")
    .eq("session_id", sid)
    .in("role", ["user", "assistant"])
    .order("created_at", { ascending: false })
    .limit(HISTORY_WINDOW);

  const ordered = openWindowOnUserTurn((history ?? []).slice().reverse());
  const messages: MessageParam[] = ordered.map((m) => ({
    role: m.role as "user" | "assistant",
    content: m.content,
  }));
  // When the caller has already recorded this question (the background worker
  // inherits it from the request that gave up waiting), it is already the last
  // row of the history just loaded. Pushing it again would show the model the
  // same question twice.
  const alreadyLast =
    ctx.persistUserMessage === false &&
    ordered.length > 0 &&
    ordered[ordered.length - 1].role === "user" &&
    ordered[ordered.length - 1].content === userMessage;
  if (!alreadyLast) messages.push({ role: "user", content: userMessage });

  // Persist user message, unless the caller already did.
  if (ctx.persistUserMessage !== false) {
    await db.from("ops_messages").insert({ session_id: sid, role: "user", content: userMessage });
  }

  let systemPrompt = await buildOpsSystemPrompt(today);
  // JARVIS.md - the team's operating doctrine, pulled live from the brain. It is
  // the foundation of how Jarvis works, so it goes right after the base persona
  // and ahead of the brain file index. Fails soft to "" if unreachable.
  const jarvisDoctrine = await getJarvisDoctrine();
  if (jarvisDoctrine) {
    systemPrompt += `

## Operating doctrine - JARVIS.md (pulled live from the team brain)
This is HiddenGem Media's living operating instruction for you and your primary source of truth for identity, voice, standards, and how you route and answer requests. Follow it above generic behavior. One clarification given settled naming: every Jarvis surface is Jarvis - this internal operations agent and the client-facing analyst chat alike - and "HiddenGem AI" is the platform, not a separate assistant. Where the doc's older wording treats them as distinct systems with unsettled naming, treat that as outdated.

${jarvisDoctrine}`;
  }
  // Team-doctrine index (read_brain) so Jarvis grounds its output in HiddenGem's
  // documented approach. Fails soft to "" if the repo isn't connected/reachable.
  systemPrompt += await getBrainIndexSection();
  if (ctx.user?.name || ctx.user?.email) {
    const who = [ctx.user.name, ctx.user.email ? `(${ctx.user.email})` : null].filter(Boolean).join(" ");
    systemPrompt += `

## Current user
You are speaking with ${who} - this comes from their verified login, so you can trust it. Address them by first name when natural. When they say "me"/"my" (my tasks, email me), it refers to this person. Attribute anything worth remembering about them (preferences, working style) to them by name when using save_memory.`;
  }
  if (ctx.autonomous) {
    systemPrompt += `

## AUTONOMOUS RUN - no human is present
This execution was triggered automatically (scheduled task or system event). Behave like a trusted operator:
- ACT on findings, don't just describe them. Anything urgent, overdue, or anomalous -> create a task with manage_tasks (priority + assignee when known).
- send_email is automatically STAGED for human approval in this mode (it will not send). Stage outward emails freely when warranted and note in your summary that they await approval.
- Never ask questions - there is nobody to answer. Make the reasonable call and state the assumption.
- End with a concise structured summary: what you checked, what you found, what you did, what awaits approval.`;
  }
  const system = [{ type: "text" as const, text: systemPrompt, cache_control: { type: "ephemeral" as const } }];

  let fullContent = "";
  let lastStopReason: string | null = null;
  let lastShape = "";
  let iterations = 0;

  while (iterations < MAX_ITERATIONS) {
    // Somebody else has taken this turn over. Stop before another model round.
    if (ctx.signal?.aborted) break;
    iterations++;

    const stream = getAnthropic().messages.stream({
      model: ctx.model ?? MODEL,
      max_tokens: MAX_TOKENS,
      system,
      tools: OPS_TOOLS,
      messages,
    });

    const assistantBlocks: Anthropic.ContentBlock[] = [];

    for await (const event of stream) {
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        yield { type: "tool_start", name: event.content_block.name };
      }
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        fullContent += event.delta.text;
        yield { type: "delta", text: event.delta.text };
      }
    }

    const final = await stream.finalMessage();
    assistantBlocks.push(...(final.content as Anthropic.ContentBlock[]));
    messages.push({ role: "assistant", content: assistantBlocks as MessageParam["content"] });
    lastStopReason = final.stop_reason ?? null;
    // A turn that ends with no words at all is a failure the person sees as
    // Jarvis saying nothing useful, and it used to leave no trace whatsoever of
    // WHY. Record the shape of the model's reply so an empty answer can be
    // diagnosed from the log instead of guessed at.
    if (!fullContent) {
      lastShape = (final.content as Array<{ type: string }>).map((b) => b.type).join(",") || "empty";
    }

    if (final.stop_reason === "end_turn") break;

    if (final.stop_reason === "tool_use") {
      type ToolBlock = { type: "tool_use"; id: string; name: string; input: unknown };
      const toolBlocks = (final.content as Array<{ type: string }>).filter(
        (b): b is ToolBlock => b.type === "tool_use"
      );
      if (!toolBlocks.length) break;

      // Stop before ACTING. Past this point a tool can send an email or write to
      // Asana, and the run that took over will do the same thing.
      if (ctx.signal?.aborted) break;

      const toolResults: MessageParam = {
        role: "user",
        content: await Promise.all(
          toolBlocks.map(async (block) => {
            try {
              const result = await executeOpsTool(block.name, block.input as Record<string, unknown>, ctx);
              // Forensic audit trail (role "tool" is excluded from the replay
              // window): lets us reconstruct exactly what ran and what came
              // back when someone reports "Jarvis said X". Fire-and-forget.
              void db.from("ops_messages").insert({
                session_id: sid, role: "tool",
                content: JSON.stringify({ tool: block.name, input: block.input, result }).slice(0, 8000),
              }).then(() => {}, () => {});
              return { type: "tool_result" as const, tool_use_id: block.id, content: JSON.stringify(result) };
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Unknown error";
              void db.from("ops_messages").insert({
                session_id: sid, role: "tool",
                content: JSON.stringify({ tool: block.name, input: block.input, error: msg }).slice(0, 8000),
              }).then(() => {}, () => {});
              return {
                type: "tool_result" as const,
                tool_use_id: block.id,
                content: `Error: ${msg}`,
                is_error: true,
              };
            }
          })
        ),
      };
      messages.push(toolResults);
      continue;
    }

    break;
  }

  if (!fullContent && !ctx.signal?.aborted) {
    console.error(
      `[ops-agent] the run produced NO text: ${iterations} iteration(s), last stop_reason=${lastStopReason ?? "none"}, ` +
      `last reply blocks=[${lastShape}], model=${ctx.model ?? MODEL}, source=${ctx.source ?? "unknown"}. ` +
      `The caller has nothing to show the person.`
    );
  }

  // Persist assistant response. An aborted run writes nothing: the whole point
  // of aborting is that somebody else is producing the answer for this turn.
  if (fullContent && !ctx.signal?.aborted) {
    await db.from("ops_messages").insert({ session_id: sid, role: "assistant", content: fullContent });
    // (Removed: a write of ops_sessions.updated_at on freshly created sessions.
    // ops_sessions has exactly id/title/created_at plus the two columns added
    // in 00083 - there has never been an updated_at column - so that statement
    // could only ever return PGRST204 into a discarded result. Its comment
    // claimed it updated the title, which it also did not do.)
  }

  yield { type: "done", sessionId: sid! };
}
