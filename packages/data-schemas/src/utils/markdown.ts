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
