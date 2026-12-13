import { z } from 'zod';
import { ArtifactModes } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { Profile } from '~/markdown/validate';
import type { PendingEdits } from './prose';
import { reviewArtifact, describeFindings } from '~/markdown/review';
import { checkScripts, replaceWords } from './prose';
import { checkDraft } from './draft';

export const VALIDATE_MARKDOWN_ARTIFACT = 'validate_markdown_artifact';

export function usesMarkdownArtifactValidation(
  mode?: string,
): mode is ArtifactModes.DEFAULT | ArtifactModes.SHADCNUI {
  return mode === ArtifactModes.DEFAULT || mode === ArtifactModes.SHADCNUI;
}

// The optional quality policy allows one bounded check. Keep its schema separate
// so it never advertises the multi-turn replacement protocol to the model.
function createFeedbackTool(settings: MarkdownQuality, profile: Profile) {
  let reviewed = false;
  return tool(
    ({ draft }) => {
      if (reviewed || draft.length > settings.maxChars) {
        return 'Skip further checks. Review the Markdown once yourself and answer now.';
      }
      reviewed = true;
      try {
        const issues = reviewArtifact(draft, profile, settings.maxIssues, 'draft');
        if (issues.length) {
          return (
            describeFindings(issues) +
            '\nFix applicable issues and answer directly without another check.'
          );
        }
        return 'Markdown artifact structure is valid. Answer directly with the checked draft.';
      } catch {
        return 'Unable to check the artifact. Review it yourself and answer now.';
      }
    },
    {
      name: VALIDATE_MARKDOWN_ARTIFACT,
      description:
        'Checks a draft Markdown artifact for rendering problems before publishing it. Pass one complete :::artifact draft, including its opening line and final :::.',
      schema: z.object({ draft: z.string().describe('One complete Markdown artifact draft') }),
    },
  );
}

type CheckedDraft = { body: string; title?: string; prefix: string; suffix: string };

export function createMarkdownArtifactTool(): ReturnType<typeof createWordTool>;
export function createMarkdownArtifactTool(
  settings: MarkdownQuality,
  profile?: Profile,
): ReturnType<typeof createFeedbackTool>;
export function createMarkdownArtifactTool(
  settings: MarkdownQuality | undefined,
  profile?: Profile,
): ReturnType<typeof createFeedbackTool> | ReturnType<typeof createWordTool>;
export function createMarkdownArtifactTool(
  settings?: MarkdownQuality,
  profile: Profile = 'artifact',
) {
  return settings ? createFeedbackTool(settings, profile) : createWordTool();
}

function createWordTool() {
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
        const { line, issue, unfenced } = validation;
        const words = unfenced && checkScripts(unfenced.body, 2, unfenced.title);
        return [
          `Line ${line}: ${issue}`,
          words?.feedback,
          'Fix the draft and run this check again before answering.',
        ]
          .filter(Boolean)
          .join('\n');
      }
      const { title, body, start } = validation;
      return review(
        {
          title,
          body,
          prefix: draft.slice(0, start),
          suffix: draft.slice(start + body.length),
        },
        edits,
      );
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
