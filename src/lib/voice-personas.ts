// Voice personas for browser TTS (Web Speech API).
// We can't ship the literal J.A.R.V.I.S. voice (copyrighted performance), but we
// CAN steer the free, on-device neural voices toward a given character —
// e.g. a calm, refined British male for a "Jarvis" feel.

export type VoicePersonaId = "auto" | "jarvis" | "british_female" | "american_female";

export type VoicePersona = {
  id: VoicePersonaId;
  label: string;
  description: string;
  rate: number;
  pitch: number;
  langs: string[];      // preferred BCP-47 prefixes, best first
  prefer: string[];     // voice-name substrings that match this persona, best first
  avoid: string[];      // voice-name substrings to penalize (usually wrong gender)
};

// Common gendered voice names across macOS / Windows / Edge / Chrome
const MALE_NAMES   = ["ryan", "daniel", "thomas", "george", "arthur", "brian", "guy", "alex", "fred", "oliver", "james", "aaron", "eric", "david", "mark", "william", "liam", "ed", "rishi"];
const FEMALE_NAMES = ["samantha", "victoria", "karen", "moira", "tessa", "fiona", "serena", "aria", "jenny", "zoe", "ava", "emma", "susan", "allison", "joanna", "kendra", "salli", "nicole", "amy", "kate", "sonia", "libby", "michelle", "female"];

export const VOICE_PERSONAS: VoicePersona[] = [
  {
    id: "jarvis",
    label: "Jarvis — British male",
    description: "Calm, refined British male (the default)",
    rate: 0.96, pitch: 0.9,
    langs: ["en-gb", "en"],
    prefer: ["ryan", "daniel", "thomas", "george", "arthur", "uk english male", "british english male", "brian", "guy"],
    avoid: FEMALE_NAMES,
  },
  {
    id: "auto",
    label: "Natural (auto)",
    description: "Best human-sounding voice on your device",
    rate: 1.0, pitch: 1.0,
    langs: ["en-us", "en"],
    prefer: [],
    avoid: [],
  },
  {
    id: "british_female",
    label: "British female",
    description: "Warm British female",
    rate: 1.0, pitch: 1.0,
    langs: ["en-gb", "en"],
    prefer: ["sonia", "libby", "fiona", "kate", "serena", "uk english female", "british english female", "hazel"],
    avoid: MALE_NAMES,
  },
  {
    id: "american_female",
    label: "American female",
    description: "Friendly US female",
    rate: 1.0, pitch: 1.0,
    langs: ["en-us", "en"],
    prefer: ["aria", "jenny", "emma", "ava", "samantha", "us english female"],
    avoid: MALE_NAMES,
  },
];

export function getPersona(id: VoicePersonaId): VoicePersona {
  return VOICE_PERSONAS.find((p) => p.id === id) ?? VOICE_PERSONAS[0];
}

// Quality keywords — free neural voices browsers/OSes ship
const QUALITY: { kw: string; score: number }[] = [
  { kw: "natural",  score: 100 }, // Edge "… Online (Natural)"
  { kw: "neural",   score: 90 },
  { kw: "premium",  score: 80 },  // macOS premium
  { kw: "enhanced", score: 70 },  // macOS enhanced
  { kw: "google",   score: 60 },  // Chrome cloud voices
];

function scoreVoice(v: SpeechSynthesisVoice, persona: VoicePersona): number {
  const name = v.name.toLowerCase();
  const lang = (v.lang ?? "").toLowerCase();
  let score = 0;

  // Base quality
  for (const { kw, score: s } of QUALITY) if (name.includes(kw)) score += s;
  if (!v.localService) score += 45; // cloud/network voices are usually neural

  // Persona name preference (earlier = stronger)
  persona.prefer.forEach((kw, i) => { if (name.includes(kw)) score += 120 - i * 8; });

  // Wrong-gender / mismatch penalty
  for (const kw of persona.avoid) if (name.includes(kw)) score -= 90;

  // Language preference (earlier = stronger)
  persona.langs.forEach((l, i) => {
    if (lang === l) score += 30 - i * 8;
    else if (lang.startsWith(l)) score += 18 - i * 6;
  });

  return score;
}

export function pickVoiceForPersona(
  voices: SpeechSynthesisVoice[],
  personaId: VoicePersonaId,
): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const persona = getPersona(personaId);
  const english = voices.filter((v) => (v.lang ?? "").toLowerCase().startsWith("en"));
  const pool = english.length ? english : voices;
  return pool.reduce((best, v) => (scoreVoice(v, persona) > scoreVoice(best, persona) ? v : best), pool[0]);
}

// Does the device have a voice that reasonably matches this persona?
export function personaAvailable(voices: SpeechSynthesisVoice[], personaId: VoicePersonaId): boolean {
  if (personaId === "auto") return voices.length > 0;
  const persona = getPersona(personaId);
  return voices.some((v) => {
    const name = v.name.toLowerCase();
    const lang = (v.lang ?? "").toLowerCase();
    const nameMatch = persona.prefer.some((kw) => name.includes(kw));
    const langMatch = persona.langs[0] && lang.startsWith(persona.langs[0]);
    return nameMatch || langMatch;
  });
}

const STORAGE_KEY = "hgm_voice_persona";

export function readSavedPersona(): VoicePersonaId {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as VoicePersonaId | null;
    if (v && VOICE_PERSONAS.some((p) => p.id === v)) return v;
  } catch { /* ignore */ }
  return "jarvis"; // Jarvis is the default voice
}

export function savePersona(id: VoicePersonaId) {
  try { localStorage.setItem(STORAGE_KEY, id); } catch { /* ignore */ }
}
