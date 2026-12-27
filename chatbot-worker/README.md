# Portfolio chat Worker

Cloudflare Worker behind the chat assistant on [mohamedmaamar.com](https://mohamedmaamar.com), served at `chat.mohamedmaamar.com`. It keeps the Gemini API key out of the browser, limits abuse, and chooses the AI model.

- Visitors in the EEA, UK and Switzerland, or in an unknown country, are answered by Cloudflare Workers AI. Google's terms do not allow the free Gemini tier there.
- Everyone else is answered by Gemini, with Workers AI as the fallback.

## Setup
```bash
npm install
npx wrangler login
npm run deploy
npx wrangler secret put GEMINI_API_KEY
```

## Update what the assistant knows
Edit `src/profile.js` (for a new skill, update both the facts and `SKILL_PATTERNS`), then run `npm run deploy`. The file is public, so keep private information out of it.
