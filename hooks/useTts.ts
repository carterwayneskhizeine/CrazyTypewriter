import { useCallback, useEffect, useRef, useState } from 'react';

// Text-to-speech via the sync-server proxy at /api/tts/speak (Microsoft Edge
// Read Aloud, keyless). Login gating is enforced twice: the caller renders
// the UI only for logged-in users and passes enabled = !!user; the backend
// answers 401 without a verified session cookie.
//
// Long text is split into sentence-sized chunks, requested one at a time
// (next chunk prefetched while the current one plays) and played through a
// single shared Audio element so mobile browsers keep the user-gesture unlock.

export interface TtsVoice {
  id: string;
  label: string;
}

// Keep in sync with TTS_VOICES in sync-server/src/routes/tts.ts
export const TTS_VOICES: TtsVoice[] = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女声' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女声' },
  { id: 'zh-CN-YunxiNeural', label: '云希 · 男声' },
  { id: 'zh-CN-YunjianNeural', label: '云健 · 男声' },
  { id: 'zh-CN-YunyangNeural', label: '云扬 · 男声' },
  { id: 'en-US-AriaNeural', label: 'Aria · English' },
];

export const DEFAULT_TTS_VOICE = TTS_VOICES[0].id;

const MAX_CHUNK_CHARS = 300; // server caps a single request at 1000

class TtsRequestError extends Error {}

// Read aloud without markdown noise: drop code blocks, turn links into their
// label, strip headings/quotes/list markers and emphasis markers.
export const stripMarkdownForSpeech = (input: string): string =>
  input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>+)\s?/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();

const hardSplit = (run: string, out: string[]) => {
  let rest = run;
  while (rest.length > MAX_CHUNK_CHARS) {
    const window = rest.slice(0, MAX_CHUNK_CHARS);
    let cut = Math.max(
      window.lastIndexOf('，'),
      window.lastIndexOf(','),
      window.lastIndexOf('、'),
      window.lastIndexOf(' ')
    );
    if (cut < MAX_CHUNK_CHARS * 0.5) cut = MAX_CHUNK_CHARS;
    const head = rest.slice(0, cut).trim();
    if (head) out.push(head);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
};

// Sentence-aware split, then pack sentences up to MAX_CHUNK_CHARS
export const splitForSpeech = (text: string): string[] => {
  const sentences = text.match(/[^。！？!?；;.\n]+[。！？!?；;.]*/g) ?? [];
  const pieces: string[] = [];
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_CHUNK_CHARS) hardSplit(trimmed, pieces);
    else pieces.push(trimmed);
  }
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const next = current ? `${current} ${piece}` : piece;
    if (next.length > MAX_CHUNK_CHARS) {
      if (current) chunks.push(current);
      current = piece;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
};

const fetchChunk = async (text: string, voice: string, signal: AbortSignal): Promise<Blob> => {
  const response = await fetch('/api/tts/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ text, voice }),
    signal,
  });
  if (!response.ok) {
    if (response.status === 401) throw new TtsRequestError('Login required for text-to-speech');
    if (response.status === 429) throw new TtsRequestError('Too many requests — wait a moment');
    if (response.status === 413) throw new TtsRequestError('Text chunk too long');
    throw new TtsRequestError('Text-to-speech unavailable');
  }
  return response.blob();
};

interface UseTtsOptions {
  /** !!user — when false nothing plays and UI is hidden by the caller */
  enabled: boolean;
  voice: string;
}

export function useTts({ enabled, voice }: UseTtsOptions) {
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const speakingRef = useRef(false);
  const runRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const errorTimerRef = useRef<number | null>(null);

  const showError = useCallback((message: string) => {
    setError(message);
    if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => setError(null), 5000);
  }, []);

  const stop = useCallback(() => {
    runRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (speakingRef.current) {
      speakingRef.current = false;
      setSpeaking(false);
    }
  }, []);

  const playBlob = (blob: Blob, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const audio = audioRef.current ?? (audioRef.current = new Audio());
      const url = URL.createObjectURL(blob);
      let settled = false;
      const cleanup = (err?: unknown) => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        signal.removeEventListener('abort', onAbort);
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        URL.revokeObjectURL(url);
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => cleanup(new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      audio.onended = () => cleanup();
      audio.onerror = () => cleanup(new Error('Audio playback failed'));
      audio.src = url;
      audio.play().catch((err) => cleanup(err));
    });

  const speak = useCallback(
    async (rawText: string) => {
      if (!enabled) return;
      const chunks = splitForSpeech(stripMarkdownForSpeech(rawText));
      if (!chunks.length) {
        showError('Nothing to read');
        return;
      }
      stop(); // cancel any current playback
      const runId = ++runRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      speakingRef.current = true;
      setSpeaking(true);
      setError(null);

      try {
        let pending = fetchChunk(chunks[0], voice, controller.signal);
        pending.catch(() => { /* handled below; avoid unhandled rejection on stop */ });
        for (let i = 0; i < chunks.length; i++) {
          const blob = await pending;
          if (runId !== runRef.current || controller.signal.aborted) return;
          if (i + 1 < chunks.length) {
            pending = fetchChunk(chunks[i + 1], voice, controller.signal);
            pending.catch(() => { /* handled on next loop iteration */ });
          }
          await playBlob(blob, controller.signal);
        }
      } catch (err) {
        if (runId !== runRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showError(err instanceof TtsRequestError ? err.message : 'Text-to-speech failed');
      } finally {
        if (runId === runRef.current) {
          controllerRef.current = null;
          speakingRef.current = false;
          setSpeaking(false);
        }
      }
    },
    [enabled, voice, stop, showError]
  );

  const toggle = useCallback(
    (text: string) => {
      if (!enabled) return;
      if (speakingRef.current) {
        stop();
        return;
      }
      void speak(text);
    },
    [enabled, speak, stop]
  );

  // Logout / feature disabled → stop immediately
  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);

  // Cleanup on unmount
  useEffect(() => () => {
    stop();
    if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
  }, [stop]);

  return { speaking, error, toggle, stop };
}
