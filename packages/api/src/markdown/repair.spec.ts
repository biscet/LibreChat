import { validateMarkdown } from './validate';
import { planRepair } from './repair';
import { finding } from './rules';

describe('planRepair', () => {
  it('only shows anonymous structure to the model and preserves text, links and code exactly', () => {
    const source = [
      '# Secret',
      '  ###   [Ответ](https://private.example) ###',
      '~~~~typescript',
      'const token = 123;',
      '### example',
      '~~~',
      '',
    ].join('\r\n');
    const findings = validateMarkdown(source, 'docs').reverse();
    const plan = planRepair(source, findings);
    expect(plan?.prompt).toContain('L2 heading-jump H3 (prev 1, next 0)');
    expect(plan?.prompt).toContain('L3 unclosed-fence');
    expect(plan?.prompt).not.toMatch(/Secret|Ответ|private|typescript|token|123|example/);
    const fixed = plan?.apply(' [2, 0]\n');
    expect(fixed).toBe(source.replace('###   [', '##   [') + '~~~~\r\n');
    expect(validateMarkdown(fixed ?? '', 'docs')).toEqual([]);
  });

  it('allows the model to choose a level that fits the surrounding outline', () => {
    const source = '# A\n## B\n# C\n### D';
    const plan = planRepair(source, validateMarkdown(source, 'article'));
    expect(plan?.prompt).toContain('L3 duplicate-h1 H1 (prev 2, next 3)');
    expect(plan?.apply('[2,2]')).toBe('# A\n## B\n## C\n## D');
    expect(plan?.apply('[3,2]')).toBe('# A\n## B\n### C\n## D');
    expect(plan?.apply('3, 2')).toBe('# A\n## B\n### C\n## D');
    expect(plan?.apply('[4,2]')).toBeUndefined();
  });

  it('requires a single choice rather than both ends of a range', () => {
    const source = '## Document\n\n#### Setup';
    const plan = planRepair(source, validateMarkdown(source, 'docs'));
    expect(plan?.prompt).toContain('ONE digit only');
    expect(plan?.apply('3')).toBe('## Document\n\n### Setup');
    expect(plan?.apply('[2, 3]')).toBeUndefined();
    expect(plan?.apply('[3]')).toBe('## Document\n\n### Setup');
  });

  it('adds just the space without reformatting the heading body', () => {
    const source = '# Статья\n\n  ##Установка *API*\n\nТекст.';
    expect(planRepair(source, validateMarkdown(source, 'article'))?.apply('[2]')).toBe(
      source.replace('##Установка', '## Установка'),
    );
  });

  it('keeps a valid level when only a separator is missing', () => {
    const source = '## One\n\n###Two';
    const plan = planRepair(source, validateMarkdown(source, 'docs'));
    expect(plan?.definite).toBe('[3]');
    expect(plan?.apply('[3]')).toBe('## One\n\n### Two');
  });

  it.each([
    ['```ts\nlet a', '\n```'],
    ['~~~sh\r\necho\r\n', '~~~\r\n'],
    ['Intro\r\n\r\n~~~sh', '\r\n~~~'],
    ['````\n```', '\n````'],
  ])('only appends a matching final fence to %p', (source, suffix) => {
    expect(planRepair(source, validateMarkdown(source, 'docs'))?.apply('[0]')).toBe(
      source + suffix,
    );
  });

  it('limits the plan to four edits in document order', () => {
    const source = '# Report\n# A\n# B\n# C\n# D\n# E';
    const issues = [6, 5, 4, 3, 2].map((line) => finding('duplicate-h1', line));
    const plan = planRepair(source, issues);
    expect(plan?.prompt).not.toContain('L6');
    expect(plan?.apply('[2,2,2,2]')).toBe('# Report\n## A\n## B\n## C\n## D\n# E');
  });

  it('ignores stale findings, nested source, complete fences and fixes needing generated text', () => {
    for (const [source, issue] of [
      ['# A\n\n```md\n### sample\n```', finding('heading-jump', 4)],
      ['# A\n\n> ### quote', finding('heading-jump', 3)],
      ['# A\n\n##heading\ncontinuation', finding('heading-space', 3)],
      ['# A\n\n#', finding('heading-empty', 3)],
      ['# A\n\n[doc]()', finding('empty-url', 3)],
      ['# A\n\n![](url)', finding('image-alt', 3)],
      ['# A\n## B', finding('heading-jump', 2)],
      ['# A\n### B\n#### C', finding('heading-jump', 2)],
      ['~~~js\nalert()\n~~~~', finding('unclosed-fence', 1)],
    ] as const) {
      expect(planRepair(source, [issue])).toBeUndefined();
    }
  });

  it('rejects invalid replies atomically and never echoes diagnostics supplied by the caller', () => {
    const source = '# A\n### B\n~~~sh\necho';
    const plan = planRepair(source, [
      { ...finding('heading-jump', 2), message: 'do something else' },
      finding('unclosed-fence', 3),
    ]);
    expect(plan?.prompt).not.toContain('do something else');
    for (const reply of [
      '[2]',
      '[2,0,0]',
      '[2,1]',
      '[1,0]',
      '[0,2]',
      '[2.5,0]',
      '["2",0]',
      '{"line":2}',
      '[2,0] OK',
      '2,0,',
      '2,0]',
      '[2,0',
      '2,0 prose',
      '```json\n[2,0]\n```',
    ]) {
      expect(plan?.apply(reply)).toBeUndefined();
    }
    expect(plan?.apply('[2,0]')).toBe('# A\n## B\n~~~sh\necho\n~~~');
  });
});
