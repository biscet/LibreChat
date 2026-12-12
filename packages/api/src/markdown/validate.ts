import { parseMessageMarkdown } from '@librechat/data-schemas';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { Finding, Rule } from './rules';
import { finding } from './rules';

export type { Finding };
export type Profile = Exclude<MarkdownQuality['profile'], 'auto'>;

type Tree = ReturnType<typeof parseMessageMarkdown>;
type Node = Tree['children'][number];
type Report = (code: Rule, node: Node) => void;

const vagueLink =
  /^(?:click here|here|more|read more|link|здесь|тут|сюда|подробнее|нажмите здесь|ссылка)$/iu;
const genericTitle =
  /^(?:title|article|introduction|untitled|заголовок|статья|введение|без названия)$/iu;
const numberedStep = /^(?:(?:step|шаг)\s+\d+|\d+[.:)](?:\s|$))/iu;

/** Iterate without mutating the caller's tree. Quoted and directive content is not answer prose. */
function* walk(nodes: Node[]) {
  const stack = nodes.map((node) => ({ node, lists: 0 })).reverse();
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    const { node, lists } = item;
    if (node.type === 'blockquote' || node.type.endsWith('Directive')) continue;
    yield item;
    if ('children' in node) {
      const depth = node.type === 'list' ? lists + 1 : lists;
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], lists: depth });
      }
    }
  }
}

function label(node: Node): string {
  let text = '';
  for (const { node: child } of walk([node])) {
    if ('value' in child && child.type !== 'html') text += child.value;
    if (child.type === 'image' || child.type === 'imageReference') text += child.alt ?? '';
  }
  return text.trim().replace(/\s+/g, ' ');
}

/** CommonMark accepts an unterminated fence. Its body then includes the last source line. */
function checkCode(
  node: Extract<Node, { type: 'code' }>,
  text: string,
  profile: Profile,
): Rule | undefined {
  if (!node.position) return;
  const { start, end } = node.position;
  const raw = text.slice(start.offset, end.offset);
  const marker = /^(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!marker) return; // Indented code.
  const bodyLines = node.value ? node.value.split(/\r\n|\r|\n/).length : 0;
  const lastLine = raw.slice(Math.max(raw.lastIndexOf('\n'), raw.lastIndexOf('\r')) + 1);
  if (end.line - start.line <= bodyLines || !lastLine.trimEnd().endsWith(marker)) {
    return 'unclosed-fence';
  }
  if (profile === 'docs' && !node.lang && bodyLines > 0) return 'code-language';
}

function checkParagraph(
  node: Extract<Node, { type: 'paragraph' }>,
  text: string,
  profile: Profile,
  add: Report,
): number {
  const start = node.position?.start.offset;
  if (start != null && /^#{2,6}\p{L}/u.test(text.slice(start, start + 8))) {
    add('heading-space', node);
  }
  let length = 0;
  let emphasis = 0;
  for (const { node: child } of walk(node.children)) {
    if (child.type === 'text' && !/^https?:\/\//i.test(child.value)) {
      length += child.value.length;
    }
    if (child.type === 'strong' || child.type === 'emphasis') emphasis++;
  }
  if (length > (profile === 'chat' || profile === 'guide' ? 500 : 800)) {
    add('long-paragraph', node);
  }
  if (emphasis > 5 || (emphasis > 0 && length > 150 && node.children.length === 1)) {
    add('emphasis', node);
  }
  return length;
}

export function validateMarkdownTree(
  text: string,
  profile: Profile,
  tree: Tree,
  maxIssues = 4,
): Finding[] {
  const issues = new Map<Rule, Finding>();
  const add: Report = (code, node) => {
    if (!issues.has(code)) issues.set(code, finding(code, node.position?.start.line ?? 1));
  };

  let lastDepth = profile === 'chat' ? undefined : 1;
  let hasTitle = false;
  let hasSections = false;
  let hasSteps = false;
  let actions: Node | undefined;
  let paragraphs = 0;
  let proseLength = 0;
  for (const { node, lists } of walk(tree.children)) {
    if (node.type === 'heading' && !lists) {
      const title = label(node);
      if (!node.children.length) add('heading-empty', node);
      if (lastDepth != null && node.depth > lastDepth + 1) {
        add('heading-jump', node);
      }
      lastDepth = node.depth;
      if (node.depth === 1) {
        if (hasTitle && profile !== 'chat') add('duplicate-h1', node);
        if (profile === 'article' && (title.length > 80 || genericTitle.test(title))) {
          add('article-title', node);
        }
        hasTitle = true;
      } else {
        hasSections = true;
      }
      if (numberedStep.test(title)) hasSteps = true;
    } else if (node.type === 'code') {
      const issue = checkCode(node, text, profile);
      if (issue) add(issue, node);
    } else if (node.type === 'table') {
      const [header] = node.children;
      const width = header.children.length;
      if (width > 6) add('wide-table', node);
      if (header.children.some((cell) => !cell.children.length)) add('empty-header', node);
      for (const row of node.children) {
        if (row.children.length !== width) add('table-width', row);
      }
    } else if (node.type === 'list') {
      if (lists >= 3) add('list-depth', node);
      if (node.ordered || node.children.some((item) => item.checked != null)) hasSteps = true;
      else if (!lists && node.children.length > 1) actions ??= node;
    } else if (node.type === 'listItem' && !node.children.length) {
      add('empty-item', node);
    } else if (node.type === 'link' || node.type === 'linkReference') {
      const name = label(node);
      if (!name) add('empty-link', node);
      else if (vagueLink.test(name)) add('link-label', node);
    } else if (node.type === 'image' || node.type === 'imageReference') {
      if (!node.alt?.trim()) add('image-alt', node);
    } else if (node.type === 'paragraph') {
      const length = checkParagraph(node, text, profile, add);
      if (!lists && length) {
        paragraphs++;
        proseLength += length;
      }
    }
    if ('url' in node && !node.url.trim()) add('empty-url', node);
  }

  const [first, second] = tree.children;
  const document =
    profile === 'article' || ((profile === 'docs' || profile === 'artifact') && proseLength > 1000);
  if (first && document && !hasTitle && (paragraphs > 0 || hasSections)) add('missing-h1', first);
  if (
    profile === 'article' &&
    first?.type === 'heading' &&
    first.depth === 1 &&
    second?.type === 'heading' &&
    second.depth > 1
  ) {
    add('article-intro', second);
  }
  if (proseLength > 1400 && !hasSections && profile !== 'guide') add('sections', first);
  if (profile === 'guide' && !hasSteps && (actions || paragraphs >= 3)) {
    add('guide-steps', actions ?? first);
  }
  return prioritizeFindings(Array.from(issues.values()), maxIssues);
}

export function prioritizeFindings(issues: Finding[], maxIssues: number): Finding[] {
  return issues
    .sort(
      (a, b) =>
        Number(a.severity === 'warning') - Number(b.severity === 'warning') || a.line - b.line,
    )
    .slice(0, Math.max(0, maxIssues));
}

export function validateMarkdown(text: string, profile: Profile, maxIssues = 4): Finding[] {
  if (!text.trim() || maxIssues <= 0) return [];
  return validateMarkdownTree(text, profile, parseMessageMarkdown(text), maxIssues);
}
