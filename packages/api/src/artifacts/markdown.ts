import { z } from 'zod';
import { ArtifactModes } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { Profile } from '~/markdown/validate';
import { reviewArtifact, describeFindings } from '~/markdown/review';
import { checkDraft } from './draft';

export const VALIDATE_MARKDOWN_ARTIFACT = 'validate_markdown_artifact';

export function usesMarkdownArtifactValidation(
  mode?: string,
): mode is ArtifactModes.DEFAULT | ArtifactModes.SHADCNUI {
  return mode === ArtifactModes.DEFAULT || mode === ArtifactModes.SHADCNUI;
}

export function createMarkdownArtifactTool(
  settings?: MarkdownQuality,
  profile: Profile = 'artifact',
) {
  let reviewed = false;
  return tool(
    ({ draft }) => {
      if (settings) {
        if (reviewed || draft.length > settings.maxChars) {
          return 'Skip further checks. Review the Markdown once yourself and answer now.';
        }
        reviewed = true;
        try {
          const issues = reviewArtifact(draft, profile, settings.maxIssues);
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
      }
      const validation = checkDraft(draft);
      if (validation.ok) {
        return 'Markdown artifact structure is valid. Use the checked draft in your final answer.';
      }
      return `Line ${validation.line}: ${validation.issue} Fix the draft and run this check again before answering.`;
    },
    {
      name: VALIDATE_MARKDOWN_ARTIFACT,
      description:
        'Checks a draft Markdown artifact for rendering problems before publishing it. Pass one complete :::artifact draft, including its opening line and final :::.',
      schema: z.object({ draft: z.string().describe('One complete Markdown artifact draft') }),
    },
  );
}
