import { buildSystemPrompt, claimsUnlistedSkill, websiteNote } from "./profile.js";

const ALLOWED_ORIGINS = new Set([
  "https://mohamedmaamar.com",
  "https://www.mohamedmaamar.com",
]);

// Google's terms allow only paid Gemini for apps offered to users in the EEA,
// Switzerland and the UK, so these visitors are answered by Workers AI.
const NO_FREE_GEMINI = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO", "CH", "GB",
  // EU territories that have their own country code
  "AX", "GF", "GP", "MF", "MQ", "RE", "YT",
]);

const MAX_BODY_CHARS = 60000;
const MAX_MESSAGE_CHARS = 6000;
const MAX_TOTAL_CHARS = 14000;
const MAX_MESSAGES = 10;
const MAX_OUTPUT_TOKENS = 2000; // Gemini's thinking counts towards this
const TIMEOUT_MS = 15000;

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (!ALLOWED_ORIGINS.has(origin)) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const reply = (body, status = 200) => Response.json(body, { status, headers: cors });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    if (!success) return reply({ error: "rate_limited" }, 429);

    const { messages, error } = await readMessages(request);
    if (error) return reply({ error }, error === "too_long" ? 413 : 400);

    const system = buildSystemPrompt(new Date());
    messages.at(-1).content += websiteNote(messages.at(-1).content);
    for (const provider of pickProviders(request, env)) {
      // A second attempt is made only when a report claims a skill he doesn't have
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const text = await provider(env, system, messages);
          if (text && !claimsUnlistedSkill(text)) return reply({ reply: text });
          console.error(`${provider.name}: ${text ? "claimed an unlisted skill" : "empty reply"}`);
          if (!text) break;
        } catch (err) {
          console.error(`${provider.name}: ${err.message}`);
          break;
        }
      }
    }
    return reply({ error: "unavailable" }, 503);
  },
};

export function pickProviders(request, env) {
  const country = request.cf?.country;
  const geminiAllowed =
    /^[A-Z]{2}$/.test(country ?? "") && country !== "XX" && !NO_FREE_GEMINI.has(country);
  return geminiAllowed && env.GEMINI_API_KEY ? [askGemini, askWorkersAI] : [askWorkersAI];
}

async function readMessages(request) {
  let input;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return { error: "too_long" };
    input = JSON.parse(raw)?.messages;
  } catch {
    return { error: "bad_request" };
  }

  if (!Array.isArray(input) || input.length === 0) return { error: "bad_request" };

  const messages = [];
  for (const m of input) {
    const validRole = m?.role === "user" || m?.role === "assistant";
    if (!validRole || typeof m.content !== "string" || !m.content.trim()) {
      return { error: "bad_request" };
    }
    if (m.content.length > MAX_MESSAGE_CHARS) return { error: "too_long" };
    messages.push({ role: m.role, content: m.content.trim() });
  }
  if (messages.at(-1).role !== "user") return { error: "bad_request" };

  // Keep the most recent messages that fit, starting on a visitor message
  let kept = messages.slice(-MAX_MESSAGES);
  const total = () => kept.reduce((sum, m) => sum + m.content.length, 0);
  while (kept.length > 1 && (total() > MAX_TOTAL_CHARS || kept[0].role !== "user")) {
    kept = kept.slice(1);
  }
  return { messages: kept };
}

async function askGemini(env, system, messages) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      generationConfig: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const data = await response.json();
  return (data.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}

async function askWorkersAI(env, system, messages) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
  });
  try {
    const data = await Promise.race([
      env.AI.run(env.WORKERS_AI_MODEL, {
        messages: [{ role: "system", content: system }, ...messages],
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        chat_template_kwargs: { enable_thinking: false },
      }),
      timeout,
    ]);
    return (data?.choices?.[0]?.message?.content ?? "").trim();
  } finally {
    clearTimeout(timer);
  }
}
