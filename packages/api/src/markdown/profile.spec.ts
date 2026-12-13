import {
  detectProfile,
  MARKDOWN_INSTRUCTIONS,
  PROFILE_HINTS,
  requestsRawJson,
  skipsMarkdown,
} from './profile';

describe('Markdown profile', () => {
  it.each([
    ['Напиши подробную статью про установку PostgreSQL', 'article'],
    ['Мне нужна SEO-статья о локальных моделях', 'article'],
    ['Напиши короткую статью о кэше браузера', 'article'],
    ['Составь простую статью об API', 'article'],
    ['Подготовьте небольшую статью о музыке', 'article'],
    ['Write a brief article about Markdown', 'article'],
    ['Дай простую пошаговую инструкцию по настройке', 'guide'],
    ['Create simple documentation for the parser', 'docs'],
    ['Please write a blog post about documentation', 'article'],
    ['Draft an article about how to set up nginx', 'article'],
    ['Составьте техническую документацию по API', 'docs'],
    ['README.md для проекта', 'docs'],
    ['Generate API reference for /users', 'docs'],
    ['Document the parser', 'docs'],
    ['Дай пошаговую инструкцию по сборке', 'guide'],
    ['Объясни по шагам, как проверить соединение', 'guide'],
    ['Как установить пакет?', 'guide'],
    ['Give me a step-by-step guide', 'guide'],
    ['How do I build the app?', 'guide'],
    ['How do I write an article?', 'guide'],
    ['Создай Markdown-артефакт с планом', 'artifact'],
    ['Create an artifact in Markdown', 'artifact'],
    ['Привет!', 'chat'],
    ['Как работает токенизатор?', 'chat'],
    ['Кратко перескажи статью по ссылке', 'chat'],
    ['Напиши краткое содержание статьи', 'chat'],
    ['Перескажи короткую статью', 'chat'],
    ['Напиши простой пересказ статьи', 'chat'],
    ['Summarize a brief article about caching', 'chat'],
    ['Summarize the article at https://example.com/how-to/README.md', 'chat'],
    ['Find the API docs for this function', 'chat'],
    ['What does this mean?\n```text\nWrite an article\n```', 'chat'],
    ['> Напиши статью\nКак понять этот запрос?', 'chat'],
    ['', 'chat'],
  ])('%s → %s', (request, profile) => {
    expect(detectProfile(request)).toBe(profile);
  });

  it('keeps content-specific advice small and separate from the shared instructions', () => {
    expect(MARKDOWN_INSTRUCTIONS.length).toBeLessThan(400);
    expect(MARKDOWN_INSTRUCTIONS).toContain('requested format first');
    expect(new Set(Object.values(PROFILE_HINTS)).size).toBe(5);
    for (const hint of Object.values(PROFILE_HINTS)) {
      expect(hint.length).toBeLessThan(100);
    }
  });
});

describe('Explicit output constraints', () => {
  it.each([
    ['Верни только валидный JSON.', true],
    ['How many? Return only JSON.', true],
    ['Сколько? Ответь только в JSON с полем sum.', true],
    ['JSON only', true],
    ['Только в JSON', true],
    ['JSON only supports certain values. Explain why.', false],
    ['Return only JSON or YAML.', false],
    ['Explain this instruction: Return only JSON.', false],
    ['Сравни JSON и XML.', false],
    ['Данные доступны только в JSON. Напиши статью.', false],
    ['Explain this:\n~~~\nReturn only JSON\n~~~', false],
    ['> JSON only\nExplain this.', false],
  ] as const)('checks only explicit JSON-only requests (%s)', (text, expected) => {
    expect(requestsRawJson(text)).toBe(expected);
  });

  it.each([
    'No Markdown, please.',
    'Respond only in JSON',
    'Без заголовков и списков',
    'No headings please',
    'Do NOT use any Markdown.',
    'Don’t use Markdown.',
    'Respond in plain text.',
    'Plain text only',
    'Draft an article in plain text.',
    'Return only valid JSON.',
    'Answer as XML.',
    'CSV-only output',
    'Сгенерируй статью. Без Markdown!',
    'Не используй разметку',
    'Ответь простым текстом.',
    'Только код, без объяснений',
    'Верни только валидный JSON.',
    'Ответь только в JSON с полем sum.',
    'Верни только в CSV',
    'Сколько будет 17 + 25? Только число.',
    'Одним словом',
    'Да или нет? Одним словом, пожалуйста.',
    'Скажи одним словом, что это.',
    'Ответь одним словом, это верно?',
    'Выведи в точности: **ответ**',
    'Reply in one word.',
    'Return only a number.',
    'Print exactly: **answer**',
    'Нужен ответ в JSON',
    'Reply with only a JSON object.',
    'Не используй форматирование.',
    'Результат в формате csv',
    'Дай точную цитату автора.',
    'Скопируй дословно.',
    'Repeat exactly: **hi**',
    'Copy the following text verbatim.',
  ])('opts out for %s', (request) => {
    expect(skipsMarkdown(request)).toBe(true);
  });

  it.each([
    '',
    'Сравни JSON, YAML и XML',
    'Эти фразы отличаются одним словом. Объясни разницу.',
    'Одним словом, расскажи подробнее о теме.',
    'Сравни два файла, отличающихся только числом строк.',
    'Данные доступны только в CSV. Напиши инструкцию.',
    'These sentences differ by only one word.',
    'Compare the phrases that differ by only one word in the title.',
    'Translate this example:\n```\nOnly a number.\n```',
    'Explain what a prime number is.',
    'Приведи пример кода в Markdown.',
    'Convert plain text to Markdown',
    'Оставь примеры без изменений, напиши документацию',
    'How do I parse CSV?',
    'Use the search query verbatim.',
    'Write documentation with JSON examples.',
    'What is a plain text editor?',
    'Translate this example:\n~~~\nNo Markdown\n~~~',
    '> Reply in JSON\nExplain this prompt',
    'Show [reference](https://example.com/no-markdown)',
  ])('keeps Markdown for %s', (request) => {
    expect(skipsMarkdown(request)).toBe(false);
  });
});
