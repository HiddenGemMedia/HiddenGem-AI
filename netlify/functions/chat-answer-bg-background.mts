import { runOpsAgentStream } from "../../src/lib/ops-agent/agent";
import { postToSpace } from "../../src/lib/ops-agent/chat-dm";
import { toChatFormat } from "../../src/lib/ops-agent/chat-format";

// The answer to a Google Chat question that needed longer than Google waits.
//
// ── WHY ───────────────────────────────────────────────────────────────────
// Google shows "Jarvis is not responding" when the webhook returns nothing in
// time, and the platform kills that request at 26 seconds. Jarvis's turns
// average about 12 seconds and have been measured at 45. Rather than truncate
// the slow ones, the webhook answers at once with a holding line and hands the
// question here. This has fifteen minutes, and posts the finished answer into
// the same conversation as Jarvis, using the Chat app credential.
//
// The webhook has already recorded the person's message and ABORTED its own
// attempt, so this run does not record the message again and is the only writer
// of the answer.

type Job = {
  space: string;
  thread?: string | null;
  sessionId: string;
  text: string;
  name?: string;
  email: string;
  /** Whether the request already wrote the question into the transcript. */
  alreadyPersisted?: boolean;
};

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  let job: Job;
  try {
    job = (await req.json()) as Job;
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!job?.space?.startsWith("spaces/") || !job.sessionId || !job.text?.trim() || !job.email) {
    return new Response("Bad request", { status: 400 });
  }

  let answer = "";
  try {
    for await (const ev of runOpsAgentStream(job.text, job.sessionId, {
      source: "google-chat-background",
      user: { name: job.name, email: job.email },
      model: process.env.GOOGLE_CHAT_CLAUDE_MODEL ?? "claude-sonnet-5",
      // Only when the request actually got far enough to write it down. On the
      // branch where its preamble ate the budget, no run started and nothing
      // was recorded, so this must record it or answer a conversation that does
      // not contain the question.
      persistUserMessage: job.alreadyPersisted !== true,
    })) {
      if (ev.type === "delta") answer += ev.text;
    }
  } catch (err) {
    console.error("[chat-answer] agent failed:", err instanceof Error ? err.message : err);
    answer = "";
  }

  // Silence is the one outcome that is not allowed: the person has been told an
  // answer is coming, so something must arrive even when the run produced
  // nothing.
  // Two slow questions from one person finish in whatever order they finish, so
  // each answer says which question it belongs to. Without it the second answer
  // reads as a continuation of the first.
  const quoted = job.text.trim().replace(/\s+/g, " ").slice(0, 80);
  const header = `_On "${quoted}${job.text.trim().length > 80 ? "..." : ""}":_\n`;
  const body = answer.trim()
    ? toChatFormat(answer.trim())
    : "I could not finish that one after all. Ask me again, or narrow it to one client or one week and I will be quicker.";
  const text = `${header}${body}`.slice(0, 4000);

  // The person has been promised an answer, so one failed post is retried
  // before giving up. A permanent failure is logged loudly: it means somebody
  // was left with a holding line and nothing after it.
  let sent = await postToSpace(job.space, text, job.thread);
  if (!sent.ok) {
    await new Promise((r) => setTimeout(r, 1_500));
    sent = await postToSpace(job.space, text, job.thread);
  }
  if (!sent.ok) {
    console.error(
      `[chat-answer] ANSWER LOST: could not post to ${job.space} for ${job.email} after a retry: ` +
      `${sent.reason}${sent.detail ? ` (${sent.detail})` : ""}. They were told an answer was coming.`
    );
    return new Response("post failed", { status: 502 });
  }
  // The transcript keeps the agent's own persistence of this answer, so the
  // next turn sees it. Nothing extra to write here.
  console.log(`[chat-answer] answered ${job.email} in ${job.space} (${text.length} chars)`);
  return new Response("OK");
}
