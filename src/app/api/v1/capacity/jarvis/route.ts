import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { loadFleet, loadPerson, loadPersonTasks } from "@/components/capacity/read";
import {
  canUseJarvis,
  effectiveScope,
  fleetFactSheet,
  personFactSheet,
  type JarvisScope,
} from "@/components/capacity/jarvis-access";
import { NET_TIMEOUT } from "@/lib/net/timeout";

// Jarvis on the capacity board (PLAN 8e, GAUNTLET 11).
//
//   POST { question: string, scope: { kind: "fleet" } | { kind: "person", slug } }
//   ->   { reply: string, kind: "bot" | "deny" }
//
// ── THIS ROUTE IS THE ACCESS BOUNDARY, AND THE PANEL IS NOT ───────────────
// JarvisPanel is a client component, and nothing a client component sends can
// be trusted about who is asking. So this route makes the whole decision itself,
// in the same order every /capacity surface does:
//
//   1. resolveCapacityViewer: the session cookie, verified here, with the
//      middleware header required to agree. Null is 404.
//   2. canUseJarvis: the agent_access allowlist, the same table that gates the
//      Operations Agent. Not granted is 404, not 403: the pages render nothing
//      for a person without a grant, and a route that answers "forbidden" where
//      the page answers "nothing here" is a second, chattier surface for the
//      same fact.
//   3. The data is RE-DERIVED with the viewer's own access, never taken from the
//      request. Fleet scope runs loadFleet only for management and is otherwise
//      the viewer's own week (effectiveScope). Person scope runs loadPerson,
//      which filters a non-management viewer to her own email IN THE QUERY and
//      returns "none" for anyone she may not see, and "none" is the same 404 a
//      person who does not exist gets. Same rule, same reason, as the person
//      page's notFound(): the slug must not be usable to enumerate staff.
//
// A non-management viewer can therefore reach exactly one fact sheet from this
// route, her own, whatever she puts in the body. A colleague's slug is 404, the
// fleet is her own week, and the sheet the model sees for her lists nobody else
// because loadPerson gave it nobody else.
//
// ── WHAT THE MODEL SEES ───────────────────────────────────────────────────
// A plain-text fact sheet built from the rows the page rendered, and the
// question. No tools, no memory, no session. The system prompt confines it to
// the sheet, forbids invented figures, and has it refuse in words when a
// question is about somebody not on the sheet, which is PLAN 7a's "refuses
// questions about a colleague in words rather than by returning nothing".
//
// THE MODEL IS SONNET, not the platform default (Leshan, 9 Sep 2026). This
// panel answers one question about figures already on the screen, in under
// ninety words, inside a 25 second route. It is the shape of question a faster
// model answers just as well: measured on the same call, Sonnet 5 took 1.8s
// against Opus 5's 3.4s, both ending cleanly and well inside the token
// ceiling. Override with CAPACITY_JARVIS_MODEL; CLAUDE_MODEL no longer moves
// this surface, only the ops agent behind the /agents chat.
//
// ── IT WRITES NOTHING ─────────────────────────────────────────────────────
// No Asana, no database writes, no transcript stored. A question is answered
// and forgotten; the panel keeps the thread for as long as the page is open.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The model call is bounded at NET_TIMEOUT.standard (15s) and the reads are the
// person page's own, so the route gives up before the platform does and can say
// what failed. Same figure as the task-activity route beside it.
export const maxDuration = 25;

const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });
const BAD_REQUEST = () => NextResponse.json({ error: "Bad request" }, { status: 400 });
// Never cached at the edge: every answer is one person's figures and the
// response varies by who is asking.
const NO_STORE = { "Cache-Control": "no-store" };

/** Longer than any question anyone types into a 296px-wide box, and short
 *  enough that the body cannot be used to pad the prompt. */
const QUESTION_MAX = 500;

// The same lazily built client and the same model id as the Operations Agent.
let _anthropic: Anthropic | null = null;
function getAnthropic(): Anthropic {
  if (!_anthropic) _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _anthropic;
}
const MODEL = process.env.CAPACITY_JARVIS_MODEL ?? "claude-sonnet-5";

/** The model marks a refusal with this so the panel can style it as one. It is
 *  stripped before the reply goes out. */
const REFUSAL_MARK = /^\s*DENY:\s*/i;

const SYSTEM =
  "You are Jarvis, the assistant docked on HiddenGem's capacity board. You answer questions about account " +
  "managers' weekly capacity using ONLY the fact sheet in the message.\n\n" +
  "Rules:\n" +
  "- Every number you state must appear in the fact sheet, or be a plain sum or difference of numbers that do. " +
  "Never estimate, extrapolate or invent a figure, a date, a task, a client or a person.\n" +
  "- If the fact sheet cannot answer the question, say so in one sentence and say what it does cover.\n" +
  "- If the question is about a person who is not in the fact sheet, begin your reply with the exact token " +
  "DENY: and refuse in words. When the sheet is one person's own week, say: \"I can only answer about your own " +
  "week. <that person>'s numbers sit with your manager, not here. If you are asking because work may need to " +
  "move, say so and I will flag it for them.\" Otherwise say: \"I can only answer about the people on this page.\"\n" +
  "- You cannot draft, send, reassign, comment, complete or change anything. If asked to, say that nothing " +
  "here writes to Asana and offer what you can read instead.\n" +
  "- Ceilings, room and headroom are estimates. Say so when an answer rests on one.\n" +
  "- Use they/their for a person. Never guess a pronoun.\n" +
  "- Under 90 words. Plain text in one or two short paragraphs. No lists, no headings, no markdown. " +
  "You may wrap at most one name or figure in <b></b>.\n" +
  "- Plain British English, direct, no filler, no apologies.";

// ── A LIGHT RATE LIMIT, PER INSTANCE ───────────────────────────────────────
// The repo has no shared limiter (src/lib/api/auth.ts builds an Upstash one
// inline, keyed to API keys, and it is not reusable from here). This is a
// sliding window in process memory: enough to stop a stuck key or a script
// from turning one login into a model bill, and honest about what it is not -
// each serverless instance counts on its own, so the effective limit is this
// figure times the number of warm instances. A shared limiter is the fix if
// that ever matters.
const RATE = { limit: 20, windowMs: 60_000 } as const;
const asked = new Map<string, number[]>();
function overLimit(email: string, now = Date.now()): boolean {
  const recent = (asked.get(email) ?? []).filter((t) => now - t < RATE.windowMs);
  recent.push(now);
  asked.set(email, recent);
  return recent.length > RATE.limit;
}

type Body = { question: string; scope: JarvisScope };

/** The body, shape-checked. Anything about the scope beyond the kind and the
 *  slug is dropped here: the viewer's name and whose week it is are facts the
 *  session establishes, not the request. */
function parseBody(raw: unknown): Body | "bad" | "not-found" {
  if (!raw || typeof raw !== "object") return "bad";
  const q = (raw as { question?: unknown }).question;
  if (typeof q !== "string") return "bad";
  const question = q.replace(/\s+/g, " ").trim();
  if (!question || question.length > QUESTION_MAX) return "bad";

  const sc = (raw as { scope?: unknown }).scope;
  if (!sc || typeof sc !== "object") return "bad";
  const kind = (sc as { kind?: unknown }).kind;
  if (kind === "fleet") return { question, scope: { kind: "fleet" } };
  if (kind !== "person") return "bad";
  const slugRaw = (sc as { slug?: unknown }).slug;
  if (typeof slugRaw !== "string") return "bad";
  const slug = slugRaw.trim().toLowerCase();
  // The person page's own gate. A segment carrying a dot, a space or a slash is
  // not a person on this board, and it gets what a missing person gets.
  if (!/^[a-z0-9-]+$/.test(slug)) return "not-found";
  return { question, scope: { kind: "person", slug } };
}

function answer(reply: string, kind: "bot" | "deny", status = 200) {
  return NextResponse.json({ reply, kind }, { status, headers: NO_STORE });
}

/** The read behind the page failed. The fault names tables and columns and goes
 *  to the server log; the caller gets a sentence they can act on. */
function unavailable(email: string, what: string, detail: string) {
  console.error(`[capacity/jarvis] ${what} for ${email}: ${detail}`);
  return answer(
    "The capacity tables could not be read just now, so I cannot answer from them. The page will say the same above its figures.",
    "bot",
    503
  );
}

/** The model's text, tidied for a panel that renders text: markdown bold becomes
 *  the one allowed tag, line breaks collapse, and the refusal mark is lifted off
 *  into the kind. */
function shape(text: string): { reply: string; kind: "bot" | "deny" } {
  let t = text.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\s*\n\s*/g, " ").trim();
  let kind: "bot" | "deny" = "bot";
  if (REFUSAL_MARK.test(t)) {
    kind = "deny";
    t = t.replace(REFUSAL_MARK, "");
  }
  if (!t) t = "I could not put that into words from what is on this page. Ask it another way.";
  return { reply: t, kind };
}

export async function POST(req: NextRequest) {
  // ── CROSS-SITE POSTS ARE REFUSED BEFORE ANYTHING IS SPENT ──────────────────
  // This is a cookie-authenticated POST. A form on another site can submit to
  // it with the viewer's session cookie attached; it cannot READ the answer, so
  // nothing leaks, but the request would still get past the session check and
  // spend a model call and one of the viewer's twenty rate-limit tokens per
  // submission. Browsers stamp Sec-Fetch-Site on every request they make: the
  // panel's own fetch is "same-origin", a navigation typed into the bar is
  // "none", and anything else ("cross-site", "same-site") is a page that is not
  // this one. A request with no header at all is an old browser or a non-browser
  // client and is let through to the session check, which is the boundary that
  // actually decides. Refused with the route's one answer, so a probe learns
  // nothing about which check it failed.
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return NOT_FOUND();

  const viewer = await resolveCapacityViewer();
  if (!viewer) return NOT_FOUND();
  if (!(await canUseJarvis(viewer.email))) return NOT_FOUND();

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return BAD_REQUEST();
  }
  const parsed = parseBody(raw);
  if (parsed === "bad") return BAD_REQUEST();
  if (parsed === "not-found") return NOT_FOUND();

  if (overLimit(viewer.email)) {
    return answer("That is a lot of questions in one minute. Give it a moment and ask again.", "bot", 429);
  }

  // THE RE-DERIVATION. Nothing below reads anything the request named except a
  // slug, and the slug only reaches loadPerson, which enforces the viewer.
  const scope = effectiveScope(parsed.scope, viewer.isManagement);
  let sheet: string;
  if (scope.kind === "fleet") {
    // Unreachable for a non-management viewer: effectiveScope has already turned
    // her fleet request into her own week.
    const fleet = await loadFleet();
    if (fleet.status === "degraded") return unavailable(viewer.email, "fleet read degraded", fleet.fault.message);
    if (fleet.status === "awaiting") {
      return answer("Nothing has been swept yet, so there is nothing for me to read this week.", "bot");
    }
    sheet = fleetFactSheet(fleet.snapshot);
  } else {
    const read = await loadPerson(scope.slug, viewer.email, viewer.isManagement);
    if (read.status === "degraded") return unavailable(viewer.email, "person read degraded", read.fault.message);
    // A person she may not see and a person who does not exist are one answer.
    if (read.status === "none") return NOT_FOUND();
    // Her week of open work, read only after loadPerson has cleared the viewer
    // and keyed on the email it returned, exactly as the person page does.
    const tasks = await loadPersonTasks(read.bundle.person.email, read.bundle.clients);
    sheet = personFactSheet(read.bundle, tasks.tasks, {
      isManagement: viewer.isManagement,
      ownWeek: read.bundle.person.email === viewer.email,
    });
    if (tasks.fault) sheet += "\nWARNING: the task list above may be short, because one of its tables could not be fully read.";
  }

  let text: string;
  try {
    const res = await getAnthropic().messages.create(
      {
        model: MODEL,
        // Thinking is on by default on these models and counts against
        // max_tokens. Low effort keeps it short for a ninety-word answer; 2048
        // leaves room so the visible reply is never the part that gets cut.
        // Measured on Sonnet 5 with this exact call: 88 output tokens.
        max_tokens: 2048,
        output_config: { effort: "low" },
        system: SYSTEM,
        messages: [{ role: "user", content: `FACT SHEET\n${sheet}\n\nQUESTION\n${parsed.question}` }],
      },
      // Milliseconds, in this SDK. No retries: a retry would double the wait on
      // a route that has 25s in total, and the panel already offers "ask again".
      { timeout: NET_TIMEOUT.standard, maxRetries: 0 }
    );
    if (res.stop_reason === "refusal") {
      return answer("I cannot answer that one. Ask me about the figures on this page.", "deny");
    }
    text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  } catch (err) {
    const timedOut = err instanceof Anthropic.APIConnectionTimeoutError;
    const why = timedOut ? "timed out" : err instanceof Anthropic.APIError ? `API ${err.status ?? "?"}` : "failed";
    console.error(`[capacity/jarvis] model call ${why} for ${viewer.email}: ${err instanceof Error ? err.message : String(err)}`);
    return answer(
      timedOut
        ? "Jarvis took too long to answer. The figures on this page are unaffected; ask again in a moment."
        : "Jarvis could not answer just now. The figures on this page are unaffected; ask again in a moment.",
      "bot",
      503
    );
  }

  const { reply, kind } = shape(text);
  return answer(reply, kind);
}
