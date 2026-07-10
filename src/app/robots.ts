import type { MetadataRoute } from "next";

// Private client dashboard - block every crawler, and name the AI agents/
// scrapers explicitly (some only honor a rule that matches their own token,
// not the "*" catch-all). This is the strongest opt-out available via
// robots.txt; it governs server-side fetches by these bots. It CANNOT stop a
// browser extension from reading a page the signed-in user has already opened
// in their own browser - that is the user's own session, not a bot fetch.
const AI_AGENTS = [
  // Anthropic / Claude - including the user-initiated browsing agent used by
  // the Claude apps + browser extension (Claude-User), which honors robots.txt.
  "ClaudeBot",
  "Claude-Web",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  // OpenAI
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  // Google AI (Gemini / Vertex training + AI answers)
  "Google-Extended",
  "GoogleOther",
  // Perplexity
  "PerplexityBot",
  "Perplexity-User",
  // Others
  "CCBot",
  "Bytespider",
  "Amazonbot",
  "Applebot-Extended",
  "Meta-ExternalAgent",
  "meta-externalagent",
  "FacebookBot",
  "cohere-ai",
  "Diffbot",
  "Omgilibot",
  "Timpibot",
  "YouBot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", disallow: "/" },
      ...AI_AGENTS.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
  };
}
