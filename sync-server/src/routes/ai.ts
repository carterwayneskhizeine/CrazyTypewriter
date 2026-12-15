import { Router, Request, Response } from 'express';
import { validateSession } from '../middleware/authMiddleware';

// DeepSeek FIM (Fill-In-the-Middle) completion proxy. The API key lives ONLY
// in this server's environment — it must never reach the browser bundle (same
// rule as "No build-time API keys" in AGENTS.md). The browser calls
// POST /api/ai/complete with {prompt, suffix}; this server forwards it to the
// DeepSeek beta completions endpoint and returns {text}.

const router = Router();

const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/beta';
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const MAX_PROMPT_CHARS = 4000;   // context before the caret (tail kept)
const MAX_SUFFIX_CHARS = 1200;   // context after the caret (head kept)
const MAX_COMPLETION_TOKENS = 64; // short inline suggestions, not essays
const UPSTREAM_TIMEOUT_MS = 8000;

// Per-user throttle: sliding 1-minute window + a single in-flight request.
// In-memory on purpose: cheap defense against a logged-in client burning
// credits in a loop; a restart simply clears it.
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 30;
const rateHits = new Map<number, number[]>();
const inflight = new Map<number, number>();

// Same-app request guard as documents.ts: an Origin header outside the
// CORS allowlist is rejected outright.
const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

router.post('/complete', validateSession, async (req: Request, res: Response) => {
  const user = req.user!;

  if (!process.env.DEEPSEEK_API_KEY) {
    return res.status(503).json({ error: 'AI completion is not configured on this server' });
  }

  const origin = req.headers.origin;
  if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  const now = Date.now();
  const hits = (rateHits.get(user.id) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    return res.status(429).json({ error: 'Too many completion requests, slow down' });
  }
  if ((inflight.get(user.id) || 0) >= 1) {
    return res.status(429).json({ error: 'Previous completion still in flight' });
  }

  const { prompt, suffix } = req.body ?? {};
  if (typeof prompt !== 'string' || typeof suffix !== 'string') {
    return res.status(400).json({ error: 'prompt and suffix must be strings' });
  }
  const trimmedPrompt = prompt.slice(-MAX_PROMPT_CHARS);
  const trimmedSuffix = suffix.slice(0, MAX_SUFFIX_CHARS);
  if (!trimmedPrompt && !trimmedSuffix) {
    return res.status(400).json({ error: 'Nothing to complete' });
  }

  hits.push(now);
  rateHits.set(user.id, hits);
  inflight.set(user.id, (inflight.get(user.id) || 0) + 1);

  try {
    const upstream = await fetch(`${DEEPSEEK_BASE_URL}/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        prompt: trimmedPrompt,
        suffix: trimmedSuffix,
        max_tokens: MAX_COMPLETION_TOKENS,
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!upstream.ok) {
      // Log the status only — never echo the upstream body (it may contain
      // account details) and never mention the key
      console.error(`DeepSeek completion failed for user ${user.id}: HTTP ${upstream.status}`);
      return res.status(upstream.status === 429 ? 429 : 502).json({ error: 'AI completion upstream error' });
    }

    const data = (await upstream.json()) as { choices?: Array<{ text?: unknown }> };
    const text = typeof data?.choices?.[0]?.text === 'string' ? data.choices[0].text : '';
    res.json({ text: text as string });
  } catch (error) {
    console.error('DeepSeek completion error:', error);
    res.status(502).json({ error: 'AI completion failed' });
  } finally {
    inflight.set(user.id, Math.max(0, (inflight.get(user.id) || 1) - 1));
  }
});

export default router;
