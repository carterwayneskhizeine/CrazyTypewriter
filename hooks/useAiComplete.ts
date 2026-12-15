import { RefObject, useCallback, useEffect, useRef, useState } from 'react';

// AI ghost-text completion (DeepSeek FIM, proxied by the sync-server at
// /api/ai/complete — the API key never lives in the browser). The hook owns
// debounce/fetch state only; rendering the ghost overlay and the Tab/Esc key
// handling stay in App.tsx next to the textarea.
//
// Login gating is enforced in two layers: the caller passes enabled =
// config.aiComplete && !!user (guests never fire requests), and the backend
// answers 401 to any request without a verified session cookie.

export interface AiSuggestion {
  text: string;
  /** Caret offset (in `text`) the suggestion was generated for */
  caret: number;
}

const DEBOUNCE_MS = 600;
const MAX_SUGGESTION_CHARS = 400; // display cap; server caps tokens too
const MAX_PROMPT_CHARS = 4000;    // keep in sync with the server trim
const MAX_SUFFIX_CHARS = 1200;

interface UseAiCompleteOptions {
  /** config.aiComplete && logged in — when false nothing fires */
  enabled: boolean;
  text: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Insert text into the document (updateActiveContent) */
  updateContent: (content: string) => void;
}

export function useAiComplete({ enabled, text, inputRef, updateContent }: UseAiCompleteOptions) {
  const [suggestion, setSuggestion] = useState<AiSuggestion | null>(null);
  const [status, setStatus] = useState<'idle' | 'thinking' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);        // only the newest request may apply
  const composingRef = useRef(false); // IME composition in progress
  const errorTimerRef = useRef<number | null>(null);
  // Caret to restore after accepting (React re-renders the textarea asynchronously)
  const pendingCaretRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const abort = () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  };

  const dismiss = useCallback(() => {
    clearTimer();
    abort();
    seqRef.current += 1;
    setSuggestion(null);
    setStatus('idle');
  }, []);

  const showError = useCallback((message: string) => {
    setStatus('error');
    setError(message);
    if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setError(null);
    }, 4000);
  }, []);

  const request = useCallback(async () => {
    const el = inputRef.current;
    if (!el) return;
    if (el.selectionStart !== el.selectionEnd) return; // only collapsed carets
    if (composingRef.current) return;

    // Read the document state from the live element, NOT from a closure: the
    // debounce timer fires after React has re-rendered, but the notifyInput
    // closure was created in the render BEFORE the last keystroke's state
    // commit — a captured `text` here would always lag one keystroke behind
    const value = el.value;
    const caret = el.selectionStart ?? 0;
    const prefix = value.slice(0, caret);
    const suffix = value.slice(el.selectionEnd ?? caret);
    if (!prefix && !suffix) return; // nothing to complete from

    const seq = ++seqRef.current;
    abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus('thinking');

    try {
      const response = await fetch('/api/ai/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          prompt: prefix.slice(-MAX_PROMPT_CHARS),
          suffix: suffix.slice(0, MAX_SUFFIX_CHARS),
        }),
        signal: controller.signal,
      });

      if (seq !== seqRef.current) return; // superseded meanwhile
      if (!response.ok) {
        if (response.status === 401) {
          showError('Login required for AI completion');
        } else if (response.status === 429) {
          showError('Too many requests — slow down');
        } else {
          showError('AI completion unavailable');
        }
        return;
      }

      const data = await response.json();
      const raw = typeof data?.text === 'string' ? data.text : '';
      const completion = raw.slice(0, MAX_SUGGESTION_CHARS).replace(/\s+$/, '');
      if (seq !== seqRef.current) return;
      if (!completion) {
        setStatus('idle');
        return;
      }
      // The document and caret must both be untouched since we asked (typing
      // during flight is aborted+rescheduled by notifyInput; arrows/clicks
      // move the caret silently, so it is checked explicitly)
      if (el.value !== value || el.selectionStart !== caret || el.selectionEnd !== caret) return;
      setSuggestion({ text: completion, caret });
      setStatus('idle');
    } catch (err) {
      if (seq !== seqRef.current) return;
      if ((err as Error)?.name === 'AbortError') return;
      console.error('AI completion failed:', err);
      showError('AI completion failed');
    }
  }, [inputRef, showError]);

  // Called from handleInput: drop any stale suggestion, re-debounce
  const notifyInput = useCallback(() => {
    if (composingRef.current) return;
    setSuggestion(null);
    setStatus('idle');
    clearTimer();
    abort();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      request();
    }, DEBOUNCE_MS);
  }, [request]);

  const setComposing = useCallback((composing: boolean) => {
    composingRef.current = composing;
    if (composing) dismiss();
  }, [dismiss]);

  // Accept: insert the suggestion at its caret, restore selection after React
  // re-renders the controlled textarea. Reads the live element value — same
  // staleness rule as request()
  const accept = useCallback(() => {
    const el = inputRef.current;
    if (!suggestion || !el) return;
    if (el.selectionStart !== suggestion.caret) {
      dismiss();
      return;
    }
    const value = el.value;
    const next = value.slice(0, suggestion.caret) + suggestion.text + value.slice(suggestion.caret);
    pendingCaretRef.current = suggestion.caret + suggestion.text.length;
    updateContent(next);
    dismiss();
  }, [suggestion, inputRef, updateContent, dismiss]);

  // Feature off (setting toggled, logout) → stop everything
  useEffect(() => {
    if (!enabled) dismiss();
  }, [enabled, dismiss]);

  // Any text change (typing elsewhere, page switch, undo, sync) invalidates
  // the suggestion — including an accept, which clears it anyway
  useEffect(() => {
    setSuggestion(null);
    setStatus('idle');
  }, [text]);

  // Restore the caret after an accept has re-rendered the textarea
  useEffect(() => {
    if (pendingCaretRef.current === null) return;
    const pos = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const el = inputRef.current;
    if (el) {
      el.setSelectionRange(pos, pos);
      el.focus();
    }
  }, [text, inputRef]);

  // Cleanup on unmount
  useEffect(() => () => {
    clearTimer();
    abort();
    if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
  }, []);

  return { suggestion, status, error, notifyInput, dismiss, accept, setComposing };
}
