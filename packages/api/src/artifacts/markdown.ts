import { z } from 'zod';
import { ArtifactModes } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type { PendingEdits } from './prose';
import { checkScripts, replaceWords } from './prose';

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

type CheckedDraft = { body: string; title?: string; prefix: string; suffix: string };

type Validation = ({ ok: true } & CheckedDraft) | { ok: false; line: number; issue: string };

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
        checkScripts(body, 2, title)?.feedback,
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
  // Keep the original line endings and wrapper verbatim for word-only edits.
  const headerStart = draft.indexOf(lines[0]);
  const fenceStart = draft.indexOf('\n', headerStart) + 1;
  const start = draft.indexOf('\n', fenceStart) + 1;
  const end = draft.lastIndexOf(lines[closeIndex - 1]);
  return {
    ok: true,
    title,
    body: draft.slice(start, end),
    prefix: draft.slice(0, start),
    suffix: draft.slice(end),
  };
}

export function createMarkdownArtifactTool() {
  // A fresh tool is created per agent and run. Retain at most one editable
  // draft. A new full check supersedes any previous revision, even on failure.
  let revision = 0;
  let pending: (PendingEdits & CheckedDraft) | undefined;

  const review = (source: CheckedDraft, edits?: ReturnType<typeof replaceWords>): string => {
    const { body, title } = source;
    const result = checkScripts(body, title == null ? 1 : 3, title);
    if (!result) {
      if (edits?.choices.length) {
        const { choices } = edits;
        pending = { ...source, findings: choices };
        const proposed = choices.map(({ alternative }) => alternative);
        return [
          'The scripts now match. Check these possible typos in your replacements:',
          ...choices.map(
            ({ line, word, alternative, reason }) =>
              `Line ${line}: “${word}” → “${alternative}” (${reason})`,
          ),
          `Confirm only these words with revision=${revision} and replacements=${JSON.stringify(proposed)}. For each item, use the proposed form if it fits or keep your original word for names, intentional spelling or required capitals. Omit draft and format. The tool will return the complete text.`,
        ].join('\n');
      }
      if (edits) {
        const reminder = edits.confirmed
          ? ` Preserve the exact spelling and case you just confirmed: ${JSON.stringify(edits.confirmed)}.`
          : '';
        return `Check passed.${reminder} No further tool calls needed. Return this exact text with all URLs and code intact.\n\n${source.prefix}${body}${source.suffix}`;
      }
      return title == null
        ? 'No mixed-script words found. Use the checked text in your reply.'
        : 'Markdown artifact structure is valid. Use the checked draft in your final answer.';
    }
    const instructions = [result.feedback];
    if (result.edits) {
      pending = { ...source, findings: result.edits };
      instructions.push(
        `For word corrections only, run this check again with revision=${revision} and replacements=[...] containing exactly ${result.edits.length} corrected strings in the listed order. Omit draft and format. Keep intentional words unchanged.`,
      );
    } else {
      instructions.push('After corrections, run this check again with the complete draft.');
    }
    instructions.push('If all examples are intentional, keep the draft as written.');
    return instructions.join('\n');
  };

  return tool(
    ({ draft, format, revision: requested, replacements }) => {
      let edits: ReturnType<typeof replaceWords>;
      if (requested != null || replacements != null) {
        if (
          !pending ||
          requested !== revision ||
          !replacements ||
          (draft != null && draft !== pending.prefix + pending.body + pending.suffix) ||
          (format != null && format !== (pending.title == null ? 'prose' : 'artifact'))
        ) {
          return 'No matching word check. Send the complete draft and its format without revision or replacements.';
        }
        edits = replaceWords(pending, replacements);
        if (edits == null) {
          if ('alternative' in pending.findings[0]) {
            return 'Invalid confirmation. For each item in order, send either the proposed word or your original replacement using the same revision.';
          }
          return 'Invalid replacement list. Replace each entire marked span in order, preserving surrounding words. For large deletions, check the complete corrected draft.';
        }
        if (edits.body === pending.body && !edits.confirmed) {
          pending = undefined;
          return 'No changes applied. Keep intentional spellings. For further corrections, send the complete revised draft.';
        }
        draft = pending.prefix + edits.body + pending.suffix;
        format = pending.title == null ? 'prose' : 'artifact';
      }

      pending = undefined;
      revision++;
      if (!draft) return 'Send the complete draft to check.';
      if (format === 'prose' && !draft.trimStart().startsWith(':::artifact')) {
        return review({ body: draft, prefix: '', suffix: '' }, edits);
      }
      const validation = checkDraft(draft);
      if (!validation.ok) {
        return `Line ${validation.line}: ${validation.issue} Fix the draft and run this check again before answering.`;
      }
      return review(validation, edits);
    },
    {
      name: VALIDATE_MARKDOWN_ARTIFACT,
      description:
        'Check a complete Markdown artifact or ordinary reply text (format="prose") for mixed-script words. Check artifact structure too. For a requested word-only recheck, send only revision and replacements.',
      schema: z.object({
        draft: z
          .string()
          .min(1)
          .optional()
          .describe('Complete :::artifact block or ordinary reply text'),
        format: z.enum(['artifact', 'prose']).optional().describe('Defaults to artifact'),
        revision: z.number().int().optional().describe('Revision from the latest word check'),
        replacements: z
          .array(z.string())
          .optional()
          .describe('Corrected words in the listed order'),
      }),
    },
  );
}
