import { z } from 'zod';
import { ArtifactModes } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import { mixedScriptFeedback } from './prose';

export const VALIDATE_MARKDOWN_ARTIFACT = 'validate_markdown_artifact';

export function usesMarkdownArtifactValidation(mode?: string): boolean {
  return mode === ArtifactModes.DEFAULT || mode === ArtifactModes.SHADCNUI;
}

const HEADER = /^ {0,3}:::artifact\{[ \t]*([\w-]+="[^"]*"(?:[ \t]+[\w-]+="[^"]*")*)[ \t]*\}[ \t]*$/;
const TYPES = new Set(['text/markdown', 'text/md', 'markdown', 'md']);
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
  | { ok: true; title: string; body: string }
  | { ok: false; line: number; issue: string };

function checkDraft(draft: string): Validation {
  const lines = draft.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '').split(/\r?\n/);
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
    !TYPES.has(attributes.get('type') ?? '')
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
    // An unfenced body is still readable. Report word issues in the same round.
    const closed = CLOSE_ARTIFACT.test(lines[closeIndex]);
    const body = lines.slice(1, closed ? closeIndex : lines.length).join('\n');
    return {
      ok: false,
      line: 2,
      issue: [
        'Wrap the entire Markdown body in a fence longer than any code fence inside it.',
        closed ? undefined : 'End the artifact with ::: on its own line.',
        mixedScriptFeedback(body, 2, title),
      ]
        .filter(Boolean)
        .join('\n'),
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
  return { ok: true, title, body: lines.slice(2, closeIndex - 1).join('\n') };
}

function reviewProse(body: string, title?: string): string {
  const feedback = mixedScriptFeedback(body, title == null ? 1 : 3, title);
  if (feedback) {
    return `${feedback}\nAfter corrections, run this check again before answering. If all examples are intentional, keep the draft as written.`;
  }
  return title == null
    ? 'No mixed-script words found. Use the checked text in your reply.'
    : 'Markdown artifact structure is valid. Use the checked draft in your final answer.';
}

export function createMarkdownArtifactTool() {
  return tool(
    ({ draft, format }) => {
      if (format === 'prose' && !draft.trimStart().startsWith(':::artifact')) {
        return reviewProse(draft);
      }
      const validation = checkDraft(draft);
      if (!validation.ok) {
        return `Line ${validation.line}: ${validation.issue} Fix the draft and run this check again before answering.`;
      }
      return reviewProse(validation.body, validation.title);
    },
    {
      name: VALIDATE_MARKDOWN_ARTIFACT,
      description:
        'Check a complete Markdown artifact for rendering problems and mixed-script words, or use format="prose" to check ordinary reply text for mixed-script words.',
      schema: z.object({
        draft: z.string().min(1).describe('Complete :::artifact block or ordinary reply text'),
        format: z.enum(['artifact', 'prose']).optional().describe('Defaults to artifact'),
      }),
    },
  );
}
