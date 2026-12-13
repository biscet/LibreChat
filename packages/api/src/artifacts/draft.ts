const HEADER = /^ {0,3}:::artifact\{[ \t]*([\w-]+="[^"]*"(?:[ \t]+[\w-]+="[^"]*")*)[ \t]*\}[ \t]*$/;
export const MARKDOWN_TYPES: ReadonlySet<string> = new Set([
  'text/markdown',
  'text/md',
  'markdown',
  'md',
]);
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE_ARTIFACT = /^[ \t]*:{3,}[ \t]*$/;

function readFence(line: string): string | undefined {
  const [, marker, info] = OPEN_FENCE.exec(line) ?? [];
  return marker?.[0] === '`' && info.includes('`') ? undefined : marker;
}

function closesFence(line: string, marker: string): boolean {
  const [, closing, suffix] = OPEN_FENCE.exec(line) ?? [];
  return closing?.startsWith(marker) === true && suffix.trim() === '';
}

type Validation =
  | { ok: true; body: string; start: number; title: string }
  | { ok: false; line: number; issue: string; unfenced?: { body: string; title: string } };

export function checkDraft(draft: string): Validation {
  const rawLines = draft.split(/\r?\n/);
  let first = 0;
  let last = rawLines.length - 1;
  while (first < last && !rawLines[first].trim()) first++;
  while (last > first && !rawLines[last].trim()) last--;
  const lines = rawLines.slice(first, last + 1);
  const header = HEADER.exec(lines[0]);
  if (!header) {
    return {
      ok: false,
      line: 1,
      issue: 'Use one :::artifact{identifier="…" type="text/markdown" title="…"} opening line.',
    };
  }
  const entries = Array.from(
    header[1].matchAll(/([\w-]+)="([^"]*)"/g),
    (match): [string, string] => [match[1], match[2].trim()],
  );
  const attributes = new Map(entries);
  const title = attributes.get('title');
  if (
    entries.length !== 3 ||
    !attributes.get('identifier') ||
    !title ||
    !MARKDOWN_TYPES.has(attributes.get('type') ?? '')
  ) {
    return {
      ok: false,
      line: 1,
      issue: 'Supply identifier, title and type="text/markdown" exactly once.',
    };
  }

  const outer = readFence(lines[1] ?? '');
  const closeIndex = lines.length - 1;
  if (!outer) {
    const closed = CLOSE_ARTIFACT.test(lines[closeIndex]);
    return {
      unfenced: { title, body: lines.slice(1, closed ? closeIndex : lines.length).join('\n') },
      ok: false,
      line: 2,
      issue:
        'Wrap the entire Markdown body in a fence longer than any code fence inside it.' +
        (closed ? '' : ' End the artifact with ::: on its own line.'),
    };
  }
  if (!CLOSE_ARTIFACT.test(lines[closeIndex])) {
    return { ok: false, line: lines.length, issue: 'End the artifact with ::: on its own line.' };
  }
  if (closeIndex < 3 || !closesFence(lines[closeIndex - 1], outer)) {
    return {
      ok: false,
      line: closeIndex,
      issue: 'Close the outer Markdown fence before the final ::: line.',
    };
  }

  let inner: { marker: string; line: number } | undefined;
  let hasContent = false;
  for (let index = 2; index < closeIndex - 1; index++) {
    const line = lines[index];
    if (CLOSE_ARTIFACT.test(line) || closesFence(line, outer)) {
      return {
        ok: false,
        line: index + 1,
        issue: 'This closes the artifact early. Remove the bare ::: or lengthen the outer fence.',
      };
    }
    if (inner != null) {
      if (closesFence(line, inner.marker)) inner = undefined;
    } else {
      const marker = readFence(line);
      if (marker) inner = { marker, line: index + 1 };
    }
    hasContent ||= line.trim().length > 0;
  }
  if (inner != null) {
    return { ok: false, line: inner.line, issue: 'Close the code fence inside the Markdown body.' };
  }
  if (!hasContent) {
    return { ok: false, line: 3, issue: 'Add the complete Markdown body inside the outer fence.' };
  }
  // Source offsets preserve the original fence, attributes and line endings on every edit.
  const headerStart = draft.indexOf(lines[0]);
  const start = draft.indexOf('\n', draft.indexOf('\n', headerStart) + 1) + 1;
  return {
    ok: true,
    title,
    start,
    body: draft.slice(start, draft.lastIndexOf(lines[closeIndex - 1])),
  };
}
