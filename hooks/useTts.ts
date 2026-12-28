import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { findUpdatedSentence, getSpeechSentences, speechChunks, SpeechSentence } from '../utils/ttsText';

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

class TtsRequestError extends Error {}

const fetchChunk = async (text: string, voice: string): Promise<Blob> => {
  const response = await fetch('/api/tts/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ text, voice }),
  });
  if (!response.ok) {
    if (response.status === 401) throw new TtsRequestError('Login required for text-to-speech');
    if (response.status === 429) throw new TtsRequestError('Too many requests — wait a moment');
    if (response.status === 413) throw new TtsRequestError('Text chunk too long');
    throw new TtsRequestError('Text-to-speech unavailable');
  }
  return response.blob();
};

interface PlaybackRun {
  cancelled: boolean;
  paused: boolean;
  index: number;
  wake?: () => void;
  startAudio?: () => void;
  releaseAudio?: () => void;
}

interface PlaybackPosition {
  index: number | null;
  highlight: number | null;
  visible: boolean;
  playing: boolean;
}

const IDLE: PlaybackPosition = { index: null, highlight: null, visible: false, playing: false };

function* toChunks(sentences: SpeechSentence[], from: number): Generator<{ index: number; text: string }, undefined> {
  for (let index = from; index < sentences.length; index++) {
    for (const text of speechChunks(sentences[index].text)) yield { index, text };
  }
  return undefined;
}

export function useTts({ enabled, voice, pageId, text, controlsVisible }: {
  enabled: boolean;
  voice: string;
  pageId: string;
  text: string;
  controlsVisible: boolean;
}) {
  const [position, setPosition] = useState(IDLE);
  const [error, setError] = useState<string | null>(null);
  const runRef = useRef<PlaybackRun | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const requestTail = useRef<Promise<unknown>>(Promise.resolve());
  const errorTimer = useRef<number | undefined>(undefined);

  // Keep sentence parsing out of the typing path while playback and settings
  // are both idle. The first use of the header speaker parses on demand.
  const needsSentences = enabled && (controlsVisible || position.index !== null || position.highlight !== null);
  const sentences = useMemo(
    () => needsSentences ? getSpeechSentences(text) : null,
    [needsSentences, text],
  );

  const previous = useRef({ pageId, text, voice, sentences });

  const showError = useCallback((message: string) => {
    setError(message);
    clearTimeout(errorTimer.current);
    errorTimer.current = window.setTimeout(() => setError(null), 5000);
  }, []);

  const cancel = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    run.cancelled = true;
    run.wake?.();
    run.releaseAudio?.();
  }, []);

  useLayoutEffect(() => {
    setPosition(IDLE);
    setError(null);
    return () => {
      cancel();
      clearTimeout(errorTimer.current);
    };
  }, [cancel, enabled, pageId]);

  const pause = () => {
    const run = runRef.current;
    if (run) {
      run.paused = true;
      audioRef.current?.pause();
    }
    setPosition((current) => ({ ...current, playing: false, visible: false }));
  };

  const playAudio = useCallback((blob: Blob, run: PlaybackRun, index: number) =>
    new Promise<void>((resolve, reject) => {
      const audio = audioRef.current ?? (audioRef.current = new Audio());
      const url = URL.createObjectURL(blob);
      const release = (error?: unknown) => {
        if (run.releaseAudio !== release) return;
        run.startAudio = undefined;
        run.releaseAudio = undefined;
        audio.onended = audio.onerror = audio.onplaying = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        URL.revokeObjectURL(url);
        if (error) reject(error);
        else resolve();
      };
      run.releaseAudio = release;
      run.startAudio = () => {
        audio.play().catch((error) => {
          if (run.paused && error instanceof DOMException && error.name === 'AbortError') return;
          release(error);
        });
      };
      audio.onplaying = () => {
        if (!run.paused) setPosition({ index, highlight: index, visible: true, playing: true });
      };
      audio.onended = () => release();
      audio.onerror = () => release(new Error('Audio playback failed'));
      audio.src = url;
      run.startAudio();
    }), []);

  const startPlayback = useCallback(async (start: number) => {
    const parts = sentences ?? getSpeechSentences(text);
    if (!parts.length) {
      showError('Nothing to read');
      return;
    }

    const run: PlaybackRun = { cancelled: false, paused: false, index: start };
    runRef.current = run;
    setPosition((current) => ({ ...current, index: start, playing: true }));
    clearTimeout(errorTimer.current);
    setError(null);

    // The server permits one request per user at a time. Let an in-flight
    // prefetch settle before requesting audio for a new selection.
    const enqueue = (chunk: { text: string }) => {
      const request = requestTail.current.then(() =>
        run.cancelled ? null : fetchChunk(chunk.text, voice),
      );
      requestTail.current = request.catch(() => {});
      return request;
    };

    try {
      const chunks = toChunks(parts, start);
      let current = chunks.next();
      let pending = current.done ? null : enqueue(current.value);
      while (!current.done && pending) {
        const { index } = current.value;
        const blob = await pending;
        while (run.paused && !run.cancelled) {
          await new Promise<void>((resolve) => { run.wake = resolve; });
          run.wake = undefined;
        }
        if (run.cancelled || !blob) return;

        current = chunks.next();
        pending = current.done ? null : enqueue(current.value);
        run.index = index;
        await playAudio(blob, run, index);
        if (!run.cancelled && current.value?.index !== index) {
          setPosition((state) => ({ ...state, visible: false }));
        }
      }
    } catch (err) {
      if (!run.cancelled) {
        showError(err instanceof TtsRequestError ? err.message : 'Text-to-speech failed');
      }
    } finally {
      if (runRef.current === run) {
        cancel();
        setPosition((current) => ({ ...current, index: null, visible: false, playing: false }));
      }
    }
  }, [cancel, playAudio, sentences, showError, text, voice]);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { pageId, text, voice, sentences };
    const textChanged = before.text !== text;
    if (!enabled || before.pageId !== pageId || (!textChanged && before.voice === voice)) return;

    clearTimeout(errorTimer.current);
    setError(null);
    const run = runRef.current;
    const index = run?.index ?? position.index;
    if (index === null) {
      if (textChanged) setPosition(IDLE);
      return;
    }

    const updatedIndex = textChanged
      ? findUpdatedSentence(before.sentences ?? getSpeechSentences(before.text), sentences ?? getSpeechSentences(text), index)
      : index;

    // Restart using the new text and discard any prefetch from the old run.
    cancel();
    if (updatedIndex === -1) {
      setPosition(IDLE);
      return;
    }

    setPosition((current) => ({
      ...current,
      index: updatedIndex,
      highlight: current.highlight === null ? null : updatedIndex,
      playing: !!run && !run.paused,
    }));
    if (run && !run.paused) void startPlayback(updatedIndex);
  }, [cancel, enabled, pageId, position.index, sentences, startPlayback, text, voice]);

  const play = () => {
    if (!enabled) return;
    const existing = runRef.current;
    if (existing) {
      if (existing.paused) {
        existing.paused = false;
        setPosition((current) => ({ ...current, playing: true }));
        existing.startAudio?.();
        existing.wake?.();
      }
      return;
    }

    void startPlayback(position.index ?? 0);
  };

  const index = position.index ?? 0;
  const previousIndex = index - 1;
  const nextIndex = index + 1;
  const nextLineIndex = sentences?.findIndex((sentence) => sentence.line > sentences[index]?.line) ?? -1;

  const seek = (target: number) => {
    if (!enabled || target < 0 || !sentences?.[target]) return;
    cancel();
    setPosition({ index: target, highlight: target, visible: true, playing: false });
  };

  return {
    playing: position.playing,
    error,
    highlight: enabled && position.highlight !== null ? sentences?.[position.highlight] : undefined,
    highlightVisible: position.visible,
    play,
    pause,
    canPause: position.playing || position.visible,
    canGoPrevious: previousIndex >= 0,
    canGoNext: nextIndex < (sentences?.length ?? 0),
    canGoNextLine: nextLineIndex >= 0,
    previous: () => seek(previousIndex),
    next: () => seek(nextIndex),
    nextLine: () => seek(nextLineIndex),
    toggle: () => position.playing ? pause() : void play(),
  };
}
