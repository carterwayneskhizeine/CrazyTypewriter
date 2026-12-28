import type { Element, Root, Text } from 'hast';
import type { SpeechSentence } from './ttsText';

export function highlightSpeechInPreview(source: string, sentence: SpeechSentence | undefined, visible: boolean) {
  return () => (tree: Root) => {
    if (!sentence) return;

    const visit = (parent: Root | Element) => {
      const children: Root['children'] = [];
      for (const child of parent.children) {
        if (child.type === 'element') visit(child);
        if (child.type !== 'text') {
          children.push(child);
          continue;
        }

        // Inline code can have a position on its element only. Find its text
        // inside that source range so the backticks never count as spoken text.
        const position = child.position ?? (parent.type === 'element' && parent.tagName === 'code' ? parent.position : undefined);
        const start = position?.start.offset;
        const end = position?.end.offset;
        if (start === undefined || end === undefined || start >= sentence.end || end <= sentence.start) {
          children.push(child);
          continue;
        }

        const value = child.value;
        const raw = source.slice(start, end);
        const exact = raw.indexOf(value);
        let from: number;
        let to: number;
        if (exact >= 0) {
          from = Math.max(0, sentence.start - start - exact);
          to = Math.min(value.length, sentence.end - start - exact);
        } else {
          // Markdown escapes, entities and collapsed soft breaks can change
          // the length of a text node. Advance through those tokens together.
          let offset = 0;
          from = value.length;
          to = 0;
          for (let i = 0; i < value.length && offset < raw.length; i++) {
            const token = raw.slice(offset).match(/^(?:\\[!-\/:-@\[-`{-~]|&(?:#[\da-fx]+|[a-z][\da-z]+);|\r\n)/i)?.[0];
            const next = raw[offset] === value[i] ? offset + 1 : offset + (token?.length ?? 1);
            if (start + next > sentence.start && start + offset < sentence.end) {
              from = Math.min(from, i);
              to = i + 1;
            }
            offset = next;
          }
        }

        if (from >= to) {
          children.push(child);
          continue;
        }

        const piece = (value: string): Text => ({ type: 'text', value });
        if (from > 0) children.push(piece(value.slice(0, from)));
        children.push({
          type: 'element',
          tagName: 'mark',
          properties: { className: ['tts-highlight', ...(visible ? ['tts-highlight-visible'] : [])] },
          children: [piece(value.slice(from, to))],
        });
        if (to < value.length) children.push(piece(value.slice(to)));
      }
      if (parent.type === 'root') parent.children = children;
      else parent.children = children as Element['children'];
    };

    visit(tree);
  };
}

export function followSpeech(viewport: HTMLElement, marks: HTMLElement[]) {
  const first = marks[0]?.getClientRects()[0];
  if (!first) return;
  const bounds = viewport.getBoundingClientRect();
  const lastRects = marks.at(-1)?.getClientRects();
  const last = lastRects?.[lastRects.length - 1] ?? first;
  const margin = 18;
  if (first.top < bounds.top + margin || last.bottom > bounds.top + viewport.clientHeight - margin) {
    viewport.scrollTop += first.top - bounds.top - margin;
  }
}
