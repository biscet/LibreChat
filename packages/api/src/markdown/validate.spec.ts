import { parseMessageMarkdown } from '@librechat/data-schemas';
import type { Profile } from './validate';
import { validateMarkdown, validateMarkdownTree } from './validate';

const codes = (text: string, profile: Profile = 'chat') =>
  validateMarkdown(text, profile).map(({ code }) => code);

describe('Markdown structure', () => {
  it('handles setext headings, CRLF and malformed ATX headings', () => {
    const text = ['Plan', '====', '### Setup', '', '##Сборка', '', '##'].join('\r\n');
    expect(validateMarkdown(text, 'docs')).toMatchObject([
      { line: 3, severity: 'error', code: 'heading-jump' },
      { line: 5, severity: 'error', code: 'heading-space' },
      { line: 7, severity: 'error', code: 'heading-empty' },
    ]);
  });

  it.each([
    ['~~~js\nx\n~~'],
    ['````\n```\na\n```'],
    ['```js\ntext\n```with-info\n'],
    ['~~~js\n    ~~~'],
    ['```'],
    ['~~~\r\n'],
    ['   ~~~\n   '],
    ['- ~~~py\n  pass'],
  ])('detects an implicit end of a fenced example (%#)', (source) => {
    expect(codes(source)).toEqual(['unclosed-fence']);
  });

  it.each([
    ['~~~ts\r\nvalue\r\n~~~~  \r\n'],
    ['````md\n```js\n![bad]()\n```\n````'],
    ['    ```\n    ![]()\n    ##Broken'],
    ['- ~~~py\n  pass\n  ~~~'],
    ['\\##Escaped\n\n#hashtag\n\n`![]()`'],
    ['$$\n![]()\n$$\n\n\\( [here]() \\)'],
    ['> # Source\n> ### Jump\n> ![]()'],
    [':::artifact{type="text/html"}\n\n##Broken\n\n:::'],
  ])('keeps literal, quoted and directive content out of prose rules (%#)', (source) => {
    expect(codes(source)).toEqual([]);
  });

  it('respects escaped GFM pipes and reports the malformed row, before header advice', () => {
    const text = '| Name | |\n|---|---|\n| A\\|B | `x\\|y` |\n| C |';
    expect(validateMarkdown(text, 'chat')).toMatchObject([
      { line: 4, severity: 'error', code: 'table-width' },
      { line: 1, severity: 'warning', code: 'empty-header' },
    ]);
  });

  it('handles nested Markdown in link labels, image references and missing destinations', () => {
    const text = '[**нажмите** здесь][id] ![][id]\n\n[](/doc) [API]()\n\n[id]: /a';
    expect(codes(text)).toEqual(['empty-link', 'empty-url', 'link-label', 'image-alt']);
    expect(codes('[![Описание схемы](img.png)](/plan) [`read()`](/api)')).toEqual([]);
    expect(codes('[\\(a+b\\)](/formula)')).toEqual([]);
  });

  it('checks structural list and layout issues', () => {
    expect(codes('-\n- a\n  - b\n    - c\n      - d')).toEqual(['empty-item', 'list-depth']);
    expect(codes('|A|B|C|D|E|F|G|\n|-|-|-|-|-|-|-|')).toEqual(['wide-table']);
    expect(codes('**term** '.repeat(7))).toEqual(['emphasis']);
    expect(codes('**' + 'важно '.repeat(30).trimEnd() + '**')).toEqual(['emphasis']);
    expect(codes('текст '.repeat(100))).toEqual(['long-paragraph']);
    expect(codes('`' + 'x'.repeat(2000) + '`')).toEqual([]);
  });
});

describe('Profile-specific Markdown checks', () => {
  it('keeps brief replies free of forced sections and title requirements', () => {
    expect(codes('Да.')).toEqual([]);
    expect(codes('### Result\n\n42')).toEqual([]);
    expect(codes('A paragraph.', 'artifact')).toEqual([]);
    expect(codes('~~~md\n# Example\n~~~', 'article')).toEqual([]);
    expect(codes('> # Source\n> ### Jump', 'article')).toEqual([]);
    expect(codes('## Usage\n\nAvailable on macOS.', 'docs')).toEqual([]);
    expect(codes('Press Enter.', 'guide')).toEqual([]);
  });

  it('checks article titles and introductions without applying SEO advice to chat', () => {
    const text = '# Статья\n\n## Тема\n\nОписание.\n\n# Ещё одна тема';
    expect(codes(text, 'article')).toEqual(['duplicate-h1', 'article-title', 'article-intro']);
    expect(codes(text, 'chat')).toEqual([]);
    expect(codes('Новость о релизе.', 'article')).toEqual(['missing-h1']);
    expect(codes('# ' + 'Слово '.repeat(15), 'article')).toEqual(['article-title']);
    expect(codes('# Релиз 2.0\n\nВышла новая версия.\n\n## Изменения', 'article')).toEqual([]);
  });

  it('applies hierarchy rules to standalone documents', () => {
    expect(codes('### Start', 'docs')).toEqual(['heading-jump']);
    expect(codes('# One\n\n# Two', 'artifact')).toEqual(['duplicate-h1']);
    expect(codes('# Page\n\n## A\n\n### B\n\n## C', 'artifact')).toEqual([]);
  });

  it('recommends labelled examples for documentation only', () => {
    const text = '~~~\ncat file\n~~~';
    expect(codes(text, 'docs')).toEqual(['code-language']);
    expect(codes(text)).toEqual([]);
  });

  it('recommends ordered actions in instructions but accepts checklists and numbered sections', () => {
    expect(codes('- Build\n- Start', 'guide')).toEqual(['guide-steps']);
    expect(codes('- Build\n- Start')).toEqual([]);
    expect(codes('1. Build\n2. Start', 'guide')).toEqual([]);
    expect(codes('- [ ] Build\n- [x] Start', 'guide')).toEqual([]);
    expect(codes('## Шаг 1\n\n- Build\n- Start\n\n## Шаг 2', 'guide')).toEqual([]);
  });

  it('looks for a clear title and sections in a long standalone artifact', () => {
    const body = ('word '.repeat(50) + '\n\n').repeat(6);
    expect(codes(body, 'artifact')).toEqual(['missing-h1', 'sections']);
    expect(codes('# Overview\n\n## Scope\n\n' + body, 'artifact')).toEqual([]);
  });
});

describe('Markdown feedback budget', () => {
  it('prioritizes structural errors, deduplicates rules and never echoes content', () => {
    const text = '![](/x) ![](/y) [here](/secret)\n\n# Secret\n\n### Summary\n\n~~~js';
    const tree = parseMessageMarkdown(text);
    expect(validateMarkdownTree(text, 'chat', tree, 1)).toMatchObject([
      { code: 'heading-jump', line: 5 },
    ]);
    const result = validateMarkdownTree(text, 'chat', tree);
    expect(result.map(({ code }) => code)).toEqual([
      'heading-jump',
      'unclosed-fence',
      'image-alt',
      'link-label',
    ]);
    expect(JSON.stringify(result)).not.toMatch(/secret/i);
    expect(tree).toEqual(parseMessageMarkdown(text));
    expect(validateMarkdown(text, 'chat', 0)).toEqual([]);
  });
});
