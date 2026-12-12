import { markdownProse } from '@librechat/data-schemas';

const CYRILLIC = /\p{Script=Cyrillic}/u;
const OTHER_SCRIPT = /[\p{Script=Latin}\p{Script=Han}]/u;

// Keep the tool response short even for a long document or a pasted identifier.
const MAX_EXAMPLES = 8;
const MAX_WORD_LENGTH = 48;

export function mixedScriptFeedback(
  body: string,
  firstLine = 1,
  title?: string,
): string | undefined {
  if (!CYRILLIC.test(title ?? '') && !CYRILLIC.test(body)) return;

  const examples = new Set<string>();
  const check = (text: string, start: number) => {
    let line = start;
    for (const [word] of text.matchAll(/[\p{L}\p{M}]+|\n/gu)) {
      if (word === '\n') {
        line++;
      } else if (CYRILLIC.test(word) && OTHER_SCRIPT.test(word)) {
        examples.add(word.length > MAX_WORD_LENGTH ? `Line ${line}` : `Line ${line}: ${word}`);
        if (examples.size >= MAX_EXAMPLES) return;
      }
    }
  };

  if (title != null) check(title, 1);
  for (const { value, line } of markdownProse(body)) {
    if (examples.size >= MAX_EXAMPLES) break;
    check(value, firstLine + line - 1);
  }
  if (examples.size === 0) return;

  return [
    'Check these words for accidental mixing of Cyrillic with Latin or Chinese characters:',
    ...examples,
    'Correct only the affected words in context. Spell Russian words entirely in Cyrillic. Preserve URLs, code, proper names and deliberate spellings.',
  ].join('\n');
}
