import { isArtifactDirective, parseMessageMarkdown } from '@librechat/data-schemas';
import type { Finding } from './validate';
import { checkDraft, MARKDOWN_TYPES } from '~/artifacts/draft';

type Plan = {
  definite?: string;
  prompt: string;
  apply: (reply: string) => string | undefined;
};

interface Edit {
  hint: string;
  offset: number;
  length: number;
  min: number;
  max: number;
  suffix: string;
}

const supported = new Set(['heading-jump', 'duplicate-h1', 'heading-space', 'unclosed-fence']);

/** Only the local plan knows the original text. The model selects marker lengths in source order. */
export function planRepair(text: string, findings: Finding[]): Plan | undefined {
  if (!findings.some(({ code, severity }) => severity === 'error' && supported.has(code))) return;
  const { children } = parseMessageMarkdown(text);
  for (const node of children) {
    if (
      !isArtifactDirective(node) ||
      !node.position ||
      !MARKDOWN_TYPES.has(node.attributes?.type ?? '')
    )
      continue;
    const { start, end } = node.position;
    if (start.offset == null) continue;
    const wrapper = checkDraft(text.slice(start.offset, end.offset));
    if (!wrapper.ok) continue;
    const bodyIssues = findings
      .filter(({ line }) => line > start.line + 1 && line < end.line - 1)
      .map((issue) => ({ ...issue, line: issue.line - start.line - 1 }));
    if (!bodyIssues.length) continue;
    const inner = planMarkers(wrapper.body, bodyIssues);
    if (!inner) continue;
    const at = start.offset + wrapper.start;
    return {
      ...inner,
      apply(reply) {
        const fixed = inner.apply(reply);
        return fixed && text.slice(0, at) + fixed + text.slice(at + wrapper.body.length);
      },
    };
  }
  return planMarkers(text, findings, children);
}

function planMarkers(
  text: string,
  findings: Finding[],
  children = parseMessageMarkdown(text).children,
): Plan | undefined {
  const requests = new Map<number, string>();
  for (const { code, line, severity } of findings) {
    if (severity === 'error' && supported.has(code)) requests.set(line, code);
  }
  const edits: Edit[] = [];
  let previous = 0;
  let hasTitle = false;
  for (let i = 0; i < children.length && edits.length < 4; i++) {
    const node = children[i];
    const before = previous;
    const hadTitle = hasTitle;
    if (node.type === 'heading') {
      previous = node.depth;
      hasTitle ||= node.depth === 1;
    }
    if (!node.position) continue;
    const { start, end } = node.position;
    const offset = start.offset;
    const code = requests.get(start.line);
    if (!code || offset == null) continue;
    const raw = text.slice(offset, end.offset);

    if (code === 'unclosed-fence') {
      if (node.type !== 'code' || end.offset !== text.length) continue;
      const marker = /^(`{3,}|~{3,})/.exec(raw)?.[1];
      if (!marker) continue;
      const closing = /(?:\r\n?|\n) {0,3}(`{3,}|~{3,})[ \t]*$/.exec(raw)?.[1];
      if (closing?.startsWith(marker)) continue;
      const eol = /\r\n?|\n/.exec(raw)?.[0] ?? /\r\n?|\n/.exec(text)?.[0] ?? '\n';
      edits.push({
        hint: `L${start.line} unclosed-fence: 0`,
        offset: text.length,
        length: 0,
        min: 0,
        max: 0,
        suffix: /[\r\n]$/.test(raw) ? marker + eol : eol + marker,
      });
      continue;
    }

    // Only top-level, single-line ATX headings or their missing-space counterparts.
    if (start.line !== end.line) continue;
    const space = code === 'heading-space';
    if (space) {
      if (node.type !== 'paragraph' || !/^#{2,6}\p{L}/u.test(raw)) continue;
    } else {
      if (node.type !== 'heading' || !node.children.length) continue;
      if (code === 'duplicate-h1' && (!hadTitle || node.depth !== 1)) continue;
      if (code === 'heading-jump' && node.depth <= (before || 1) + 1) continue;
    }
    const length = /^#+/.exec(raw)?.[0].length;
    if (!length) continue;
    const next = children.slice(i + 1).find((child) => child.type === 'heading')?.depth ?? 0;
    let min = Math.max(before > 0 || space ? 2 : 1, next - 1);
    let max = Math.min((before || 1) + 1, 6);
    if (min > max) continue; // Repair would create a new jump at the following heading.
    if (space && length >= min && length <= max) {
      min = length;
      max = length;
    }
    edits.push({
      hint: `L${start.line} ${code} H${length} (prev ${before}, next ${next}): ${min === max ? min : min + ' to ' + max}`,
      offset,
      length,
      min,
      max,
      suffix: space ? ' ' : '',
    });
  }
  if (!edits.length) return;

  return {
    definite: edits.every(({ min, max }) => min === max)
      ? JSON.stringify(edits.map(({ min }) => min))
      : undefined,
    prompt: [
      edits.length === 1
        ? 'Fix Markdown. Choose the closest allowed level. Reply with ONE digit only.'
        : `Fix Markdown. Choose the closest allowed level for each line. Return only ${edits.length} comma-separated digits, no brackets.`,
      ...edits.map((edit) => edit.hint),
    ].join('\n'),
    apply(reply) {
      const trimmed = reply.trim();
      const values =
        trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
      if (!/^[0-6](?:\s*,\s*[0-6]){0,3}$/.test(values)) return;
      const levels = values.split(',').map(Number);
      if (levels.length !== edits.length) return;
      let result = text;
      for (let i = edits.length - 1; i >= 0; i--) {
        const { offset, length, min, max, suffix } = edits[i];
        if (levels[i] < min || levels[i] > max) return;
        result =
          result.slice(0, offset) + '#'.repeat(levels[i]) + suffix + result.slice(offset + length);
      }
      return result;
    },
  };
}
