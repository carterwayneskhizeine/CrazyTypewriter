import { EditorPage } from '../types';

// Multi-page document helpers: the pages collection is serialized as a tagged
// JSON envelope and travels through the existing single-document sync channel
// (the sync server stores content as an opaque string, so no backend changes).
// Anything that doesn't parse as an envelope is treated as legacy plain text
// (a pre-multi-page document) by the callers.

const ENVELOPE_TYPE = 'crazytypewriter/pages';
const ENVELOPE_VERSION = 1;

export const MAX_PAGES = 50;
const MAX_TITLE_LENGTH = 60;
const LOCAL_STORAGE_KEY = 'crazytypewriter_pages_v1';

export const createPageId = (): string =>
  `page_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export const createPage = (title: string, content = ''): EditorPage => ({
  id: createPageId(),
  title,
  content,
});

// Default title continues the highest "Page N" already in use, so numbering
// stays unique after deletions without persisting a separate counter
export const nextDefaultTitle = (pages: EditorPage[]): string => {
  let max = 0;
  for (const page of pages) {
    const match = /^Page (\d+)$/.exec(page.title);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return `Page ${max + 1}`;
};

const sanitizePages = (raw: unknown): EditorPage[] | null => {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const pages: EditorPage[] = [];
  for (const item of raw.slice(0, MAX_PAGES)) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, title, content } = item as Record<string, unknown>;
    if (typeof id !== 'string' || id === '') continue;
    pages.push({
      id,
      title: typeof title === 'string' && title.trim() !== '' ? title.slice(0, MAX_TITLE_LENGTH) : 'Untitled',
      content: typeof content === 'string' ? content : '',
    });
  }
  return pages.length > 0 ? pages : null;
};

export const serializePages = (pages: EditorPage[]): string =>
  JSON.stringify({ type: ENVELOPE_TYPE, v: ENVELOPE_VERSION, pages });

// Returns the pages array when `raw` is one of our envelopes, null for legacy
// plain-text content (or anything else)
export const parsePagesEnvelope = (raw: string): EditorPage[] | null => {
  if (!raw || raw.length > 5_000_000) return null;
  // Cheap pre-check: an envelope must start with '{' and carry the type tag.
  // Full JSON.parse only on candidates so huge plain documents aren't parsed.
  if (raw[0] !== '{' || !raw.includes(ENVELOPE_TYPE)) return null;
  try {
    const parsed = JSON.parse(raw) as { type?: unknown; pages?: unknown };
    if (parsed?.type !== ENVELOPE_TYPE) return null;
    return sanitizePages(parsed.pages);
  } catch {
    return null;
  }
};

export const firstPage = (): EditorPage => createPage('Page 1', '');

interface StoredPages {
  pages: EditorPage[];
  activePageId: string;
}

export const loadLocalPages = (): StoredPages | null => {
  try {
    const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<StoredPages>;
    const pages = sanitizePages(parsed.pages);
    if (!pages) return null;
    const activePageId =
      typeof parsed.activePageId === 'string' && pages.some((p) => p.id === parsed.activePageId)
        ? parsed.activePageId
        : pages[0].id;
    return { pages, activePageId };
  } catch {
    return null; // corrupted storage → fresh start
  }
};

export const saveLocalPages = (pages: EditorPage[], activePageId: string): void => {
  try {
    localStorage.setItem(
      LOCAL_STORAGE_KEY,
      JSON.stringify({ pages: pages.slice(0, MAX_PAGES), activePageId } satisfies StoredPages)
    );
  } catch {
    // storage full/unavailable (private mode) — in-memory pages still work
  }
};
