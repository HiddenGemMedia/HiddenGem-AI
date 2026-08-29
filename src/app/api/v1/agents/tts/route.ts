import { NextRequest, NextResponse } from "next/server";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

export const runtime = "nodejs";
export const maxDuration = 30;

// ElevenLabs "Jarvis" voice. Defaults to the premade "George" voice (warm,
// refined British male); override with ELEVENLABS_VOICE_ID to pick another.
// eleven_turbo_v2_5 is low-latency and the cheapest per character - important
// on the free tier's 10k-character/month budget.
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";
const MODEL = "eleven_turbo_v2_5";

export async function POST(req: NextRequest) {
  // Dashboard-session only (middleware sets this after verifying the session)
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const key = process.env.ELEVENLABS_API_KEY;
  // 503 = not configured. The client treats this as "use the free browser
  // voice" and stops asking for the rest of the session.
  if (!key) return NextResponse.json({ error: "tts_not_configured" }, { status: 503 });

  let body: { text?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Cap per request to protect the monthly character quota from a runaway
  // long reply; the client sends already-plain (markdown-stripped) text.
  const text = String(body.text ?? "").trim().slice(0, 2500);
  if (!text) return NextResponse.json({ error: "No text" }, { status: 400 });

  let r: Response;
  try {
    r = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`,
      withDeadline({
        method: "POST",
        headers: { "xi-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: MODEL,
          voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.0, use_speaker_boost: true },
        }),
      }, NET_TIMEOUT.standard)
    );
  } catch (err) {
    console.warn("[tts] network error:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "tts_failed" }, { status: 502 });
  }

  if (!r.ok) {
    // 401 bad key, 429 quota exhausted, etc. - signal the client to fall back
    // to the free browser voice for this reply.
    const detail = await r.text().catch(() => "");
    console.warn(`[tts] ElevenLabs ${r.status}: ${detail.slice(0, 200)}`);
    return NextResponse.json({ error: "tts_failed", status: r.status }, { status: 502 });
  }

  const audio = await r.arrayBuffer();
  return new NextResponse(audio, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
  });
}
