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

/** Visible prose and image descriptions, with one-based source lines. */
export function* markdownProse(text: string): Generator<{ value: string; line: number }> {
  const stack = parseMessageMarkdown(text).children.reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    if (node.type === 'text' || node.type === 'image' || node.type === 'imageReference') {
      const value = node.type === 'text' ? node.value : node.alt;
      if (value) yield { value, line: node.position?.start.line ?? 1 };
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
        stack.push(node.children[i]);
      }
    }
  }
}
