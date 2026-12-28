export interface SpeechSentence {
  start: number;
  end: number;
  line: number;
  text: string;
}

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

// Clean the text for speech while keeping a UTF-16 offset for every retained
// character. Markdown punctuation (especially link URLs) must not split speech.
export function getSpeechSentences(source: string): SpeechSentence[] {
  let text = source;
  let offsets = Array.from({ length: source.length }, (_, index) => index);

  const remove = (pattern: RegExp, keepCapture = false) => {
    const fragments: string[] = [];
    const retained: number[] = [];
    let from = 0;
    const append = (start: number, end: number) => {
      fragments.push(text.slice(start, end));
      for (let i = start; i < end; i++) retained.push(offsets[i]);
    };
    for (const match of text.matchAll(pattern)) {
      const [start, end] = match.indices![0];
      append(from, start);
      if (keepCapture) {
        const [captureStart, captureEnd] = match.indices![1];
        append(captureStart, captureEnd);
      }
      from = end;
    }
    append(from, text.length);
    text = fragments.join('');
    offsets = retained;
  };

  remove(/^[ \t]{0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]{0,3}\1[`~]*[ \t]*(?=\r?$)|(?![\s\S]))/gmd);
  remove(/!?\[([^\]\n]*)\]\([^\n]*?\)/gd, true);
  remove(/`([^`\n]*)`/gd, true);
  remove(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>+[ \t]*|(?:[-*+]|\d+[.)])[ \t]+)/gmd);
  remove(/[*_~]{1,3}/gd);

  const sentences: SpeechSentence[] = [];
  let line = 0;
  let lineEnd = source.indexOf('\n');
  for (const run of text.matchAll(/[^\r\n]+/g)) {
    for (const { segment, index } of sentenceSegmenter.segment(run[0])) {
      const speech = segment.trim();
      if (!/[\p{L}\p{N}\p{S}]/u.test(speech)) continue;
      const first = run.index! + index + segment.length - segment.trimStart().length;
      const start = offsets[first];
      while (lineEnd !== -1 && lineEnd < start) {
        line++;
        lineEnd = source.indexOf('\n', lineEnd + 1);
      }
      sentences.push({
        start,
        end: offsets[first + speech.length - 1] + 1,
        line,
        text: speech.replace(/[ \t]+/g, ' '),
      });
    }
  }
  return sentences;
}

// Anchor unchanged runs at both ends before looking inside the edited region.
export function findUpdatedSentence(before: SpeechSentence[], after: SpeechSentence[], index: number): number {
  const target = before[index]?.text;
  if (target === undefined) return -1;

  let prefix = 0;
  const sharedLength = Math.min(before.length, after.length);
  while (prefix < sharedLength && before[prefix].text === after[prefix].text) {
    if (prefix === index) return index;
    prefix++;
  }

  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > prefix && newEnd > prefix && before[oldEnd - 1].text === after[newEnd - 1].text) {
    oldEnd--;
    newEnd--;
    if (oldEnd === index) return newEnd;
  }

  // When the same text appears more than once, prefer a match with the
  // same neighbors. Ties are ambiguous, so don't resume at a random copy.
  const repeated = before.slice(prefix, oldEnd).some((sentence, offset) =>
    prefix + offset !== index && sentence.text === target,
  );
  const previous = before[index - 1]?.text;
  const next = before[index + 1]?.text;
  let match = -1;
  let best = repeated ? 0 : -1;
  for (let i = prefix; i < newEnd; i++) {
    if (after[i].text !== target) continue;
    const score = Number(previous !== undefined && previous === after[i - 1]?.text)
      + Number(next !== undefined && next === after[i + 1]?.text);
    if (score > best) {
      best = score;
      match = i;
    } else if (score === best) {
      match = -1;
    }
  }
  return match;
}

// The server accepts up to 1000 UTF-16 units. Keep secondary splits inside the
// same sentence so previous/next always move by a full sentence.
export function* speechChunks(text: string) {
  const limit = 1000;
  while (text.length > limit) {
    const window = text.slice(0, limit);
    const breakpoint = Math.max(window.lastIndexOf('，'), window.lastIndexOf(','), window.lastIndexOf('、'), window.lastIndexOf(' '));
    let cut = breakpoint >= limit / 2 ? breakpoint + 1 : limit;
    if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
    yield text.slice(0, cut).trim();
    text = text.slice(cut).trimStart();
  }
  if (text) yield text;
}
