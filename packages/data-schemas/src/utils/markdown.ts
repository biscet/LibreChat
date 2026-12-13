import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { mathFromMarkdown } from 'mdast-util-math';
import { math } from 'micromark-extension-llm-math';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { directive } from 'micromark-extension-directive';
import { directiveFromMarkdown } from 'mdast-util-directive';
import type { Root } from 'mdast';

/** Parse the same Markdown extensions used to locate text in a rendered message. */
export function parseMessageMarkdown(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfm(), directive(), math({ singleDollarTextMath: false })],
    mdastExtensions: [gfmFromMarkdown(), directiveFromMarkdown(), mathFromMarkdown()],
  });
}

type MessageNode = Root['children'][number];

/** Expose only the artifact metadata needed by callers, independent of mdast extensions. */
export function isArtifactDirective(node: MessageNode): node is MessageNode & {
  name: 'artifact';
  attributes?: { type?: string | null } | null;
} {
  return node.type === 'containerDirective' && node.name === 'artifact';
}

/** Visible prose with one-based lines. Only expose offsets for verbatim source text. */
export function* markdownProse(
  text: string,
): Generator<{ value: string; line: number; offset?: number }> {
  const stack = parseMessageMarkdown(text).children.reverse();
  const implicitLabels = new WeakSet<object>();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    if (node.type === 'text' || node.type === 'image' || node.type === 'imageReference') {
      const value = node.type === 'text' ? node.value : node.alt;
      if (value) {
        const start = node.position?.start;
        // Decoding entities, escapes or formatted image labels can change text
        // length. Never use a rendered character index to edit such a source.
        let offset: number | undefined;
        if (
          start?.offset != null &&
          !implicitLabels.has(node) &&
          !(node.type === 'imageReference' && node.referenceType !== 'full')
        ) {
          if (
            node.type === 'text' &&
            text.slice(start.offset, node.position?.end.offset) === value
          ) {
            offset = start.offset;
          } else if (node.type !== 'text' && text.startsWith(`![${value}]`, start.offset)) {
            offset = start.offset + 2;
          }
        }
        yield { value, line: start?.line ?? 1, offset };
      }
      continue;
    }
    if (node.type === 'link' && node.children.length === 1) {
      const label = node.children[0];
      if (
        label.type === 'text' &&
        (label.value === node.url ||
          'http://' + label.value === node.url ||
          'mailto:' + label.value === node.url)
      ) {
        continue;
      }
    }
    if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        // A shortcut or collapsed label also identifies its link destination.
        if (
          implicitLabels.has(node) ||
          (node.type === 'linkReference' && node.referenceType !== 'full')
        ) {
          implicitLabels.add(node.children[i]);
        }
        stack.push(node.children[i]);
      }
    }
  }
}
