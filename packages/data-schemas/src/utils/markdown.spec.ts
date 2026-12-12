import { isArtifactDirective, parseMessageMarkdown } from './markdown';

describe('parseMessageMarkdown', () => {
  it('distinguishes an artifact container from a leaf, another directive and a code example', () => {
    const source = [
      ':::artifact{type="text/markdown"}',
      '~~~markdown',
      '# Title',
      '~~~',
      ':::',
      '',
      '::artifact{type="text/markdown"}',
      '',
      ':::note',
      'Text',
      ':::',
      '',
      '~~~',
      ':::artifact',
      '~~~',
    ].join('\n');
    const { children } = parseMessageMarkdown(source);
    expect(children.map(isArtifactDirective)).toEqual([true, false, false, false]);
    expect(children.find(isArtifactDirective)?.attributes?.type).toBe('text/markdown');
  });
});
