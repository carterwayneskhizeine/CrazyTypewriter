import { Router, Request, Response } from 'express';
import { EdgeTTS } from 'node-edge-tts';
import { validateSession } from '../middleware/authMiddleware';

// Text-to-speech proxy backed by Microsoft Edge's free Read Aloud endpoint
// (via node-edge-tts — no API key, keyless by design). Login-gated:
// validateSession rejects guests/expired sessions with 401. The browser sends
// one short text chunk per request; long pages are split client-side.

const router = Router();

// Keep in sync with TTS_VOICES in hooks/useTts.ts
export const TTS_VOICES: Record<string, string> = {
  'zh-CN-XiaoxiaoNeural': 'zh-CN',
  'zh-CN-XiaoyiNeural': 'zh-CN',
  'zh-CN-YunxiNeural': 'zh-CN',
  'zh-CN-YunjianNeural': 'zh-CN',
  'zh-CN-YunyangNeural': 'zh-CN',
  'en-US-AriaNeural': 'en-US',
};
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const MAX_TEXT_CHARS = 1000; // per chunk; client splits around 300
const UPSTREAM_TIMEOUT_MS = 15000;

// Per-user throttle: sliding 1-minute window + a single in-flight request.
// Same in-memory pattern as routes/ai.ts.
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 60;
const rateHits = new Map<number, number[]>();
const inflight = new Map<number, number>();

// Same-app request guard as ai.ts/documents.ts.
const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

router.post('/speak', validateSession, async (req: Request, res: Response) => {
  const user = req.user!;

  const origin = req.headers.origin;
  if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  const { text, voice } = req.body ?? {};
  if (typeof text !== 'string') {
    return res.status(400).json({ error: 'text must be a string' });
  }
  // Drop control characters; Edge TTS handles XML escaping itself.
  const cleanText = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').trim();
  if (!cleanText) {
    return res.status(400).json({ error: 'Nothing to read' });
  }
  if (cleanText.length > MAX_TEXT_CHARS) {
    return res.status(413).json({ error: 'Text chunk too long' });
  }
  const selectedVoice = typeof voice === 'string' && voice in TTS_VOICES ? voice : DEFAULT_VOICE;
  const lang = TTS_VOICES[selectedVoice];

  const now = Date.now();
  const hits = (rateHits.get(user.id) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    return res.status(429).json({ error: 'Too many speech requests, slow down' });
  }
  if ((inflight.get(user.id) || 0) >= 1) {
    return res.status(429).json({ error: 'Previous speech request still in flight' });
  }

  hits.push(now);
  rateHits.set(user.id, hits);
  inflight.set(user.id, (inflight.get(user.id) || 0) + 1);

  let cancelled = false;
  res.on('close', () => {
    if (!res.writableEnded) cancelled = true;
  });

  try {
    const tts = new EdgeTTS({
      voice: selectedVoice,
      lang,
      outputFormat: OUTPUT_FORMAT,
      timeout: UPSTREAM_TIMEOUT_MS,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of tts.streamAudio(cleanText)) {
      if (cancelled) break;
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    }
    if (cancelled) return;
    if (!chunks.length) throw new Error('Upstream returned no audio');

    const audio = Buffer.concat(chunks);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(audio.length));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(audio);
  } catch (error) {
    console.error(
      `Edge TTS failed for user ${user.id}:`,
      error instanceof Error ? error.message : 'unknown error'
    );
    if (!res.headersSent) {
      res.status(502).json({ error: 'Text-to-speech failed' });
    }
  } finally {
    inflight.set(user.id, Math.max(0, (inflight.get(user.id) || 1) - 1));
  }
});

export default router;
