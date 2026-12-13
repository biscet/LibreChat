import { isArtifactDirective, parseMessageMarkdown } from '@librechat/data-schemas';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { Profile, Finding } from './validate';
import { prioritizeFindings, validateMarkdownTree, validateMarkdown } from './validate';
import { checkDraft, MARKDOWN_TYPES } from '~/artifacts/draft';
import { checkScripts } from '~/artifacts/prose';

export function describeFindings(issues: Finding[]): string {
  return issues.map(({ line, message }) => `Line ${line}: ${message}`).join('\n');
}

export function reviewArtifact(
  draft: string,
  profile: Profile,
  maxIssues: number,
  scope: 'answer' | 'draft' = 'answer',
): Finding[] {
  const wrapper = checkDraft(draft);
  const leading = draft.match(/^(?:[ \t]*\r?\n)+/)?.[0].split('\n').length ?? 1;
  if (!wrapper.ok) {
    return [
      {
        code: 'artifact-wrapper',
        line: wrapper.line + leading - 1,
        severity: 'error',
        message: wrapper.issue,
      },
    ];
  }
  const issues = validateMarkdown(
    wrapper.body,
    profile === 'chat' ? 'artifact' : profile,
    maxIssues,
  ).map((issue) => ({ ...issue, line: issue.line + leading + 1 }));
  // Draft tools can flag a word without echoing user text or adding a second tool turn.
  if (scope === 'draft' && issues.length < maxIssues) {
    const words = checkScripts(wrapper.body, 3, wrapper.title);
    if (words) {
      issues.push({
        code: 'mixed-script',
        line: words.line + leading - 1,
        severity: 'warning',
        message: 'Check for mixed scripts in a word. Keep intentional spellings, code and URLs.',
      });
    }
  }
  return issues;
}

/** Only an actual directive opens another document. Code snippets and other artifact types stay opaque. */
export function reviewMarkdown(
  text: string,
  profile: Profile,
  settings: MarkdownQuality,
  scope: 'feedback' | 'comparison' = 'feedback',
): Finding[] {
  if (text.length > settings.maxChars || !text.trim()) return [];
  // An existing issue below the feedback cutoff can surface after fixing another one.
  const maxIssues = scope === 'comparison' ? Infinity : settings.maxIssues;
  const tree = parseMessageMarkdown(text);
  const documents: Finding[] = [];
  let hasArtifact = false;
  for (const node of tree.children) {
    if (!isArtifactDirective(node) || !node.position) continue;
    hasArtifact = true;
    if (!MARKDOWN_TYPES.has(node.attributes?.type ?? '')) continue;
    const { start, end } = node.position;
    const draft = text.slice(start.offset, end.offset);
    for (const issue of reviewArtifact(draft, profile, maxIssues)) {
      documents.push({ ...issue, line: issue.line + start.line - 1 });
    }
  }
  const issues = validateMarkdownTree(text, hasArtifact ? 'chat' : profile, tree, maxIssues);
  if (!documents.length) return issues;
  return prioritizeFindings(documents.concat(issues), maxIssues);
}
