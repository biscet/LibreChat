import type { Profile } from './validate';

export const MARKDOWN_INSTRUCTIONS =
  'Follow the requested format first. When Markdown fits, lead with the point. Keep one idea per short paragraph. Use descriptive headings without skipping levels. Use bullets for related items, numbers for steps and small tables for comparisons. Emphasize sparingly. Use meaningful link labels and alt text for informative images. Silently check structure and close code fences.';

export const PROFILE_HINTS: Record<Profile, string> = {
  chat: 'Answer directly. Short replies need no headings.',
  docs: 'Group by task. Label code fences by language and show expected results.',
  article: 'Use one descriptive H1 and a concise lead. Include relevant search terms naturally.',
  guide: 'State prerequisites, number actions in order and show how to verify success.',
  artifact: 'Give Markdown artifacts a clear title and self-contained sections.',
};

/** Ignore fenced examples and quotes. Spaces provide word boundaries in both Latin and Cyrillic. */
function words(text: string): string {
  let fence: string | undefined;
  if (text.includes('```') || text.includes('~~~') || text.includes('>')) {
    text = text.replace(/^.+$/gm, (line) => {
      if (fence) {
        const marker = line.trim();
        if (marker.startsWith(fence) && /^(`+|~+)$/.test(marker)) {
          fence = undefined;
        }
        return '';
      }
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      return fence || /^ {0,3}>/.test(line) ? '' : line;
    });
  }
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim();
}

const COMPOSE =
  /(?:^| )(?:write|create|generate|draft|prepare|compose|rewrite|make|give me|need|as|(?:дай|напиши|составь|подготовь|сделай|создай|сгенерируй|оформи|перепиши)(?:те)?|нужн[аоы]|нужен|в виде|в формате) /u;
const MODIFIERS =
  /^(?:(?:a|an|the|my|me|new|short|detailed|technical|seo|optimized|markdown|для меня|мне|пожалуйста|новую|кратк[а-я]+|подробн[а-я]+|техническ[а-я]+|пошагов[а-я]+) ){0,5}/u;

/** Prefer the requested deliverable over subjects or sources mentioned later in the prompt. */
export function detectProfile(request: string): Profile {
  const text = words(request);
  if (/^how (?:do i|can i|to) /u.test(text)) return 'guide';
  for (const phrase of text.split(COMPOSE)) {
    const target = phrase.replace(MODIFIERS, '');
    if (/^(?:artifact|артефакт)(?: |$)/u.test(target)) return 'artifact';
    if (/^(?:article|blog post|стать[яюи]|пост)(?: |$)/u.test(target)) return 'article';
    if (
      /^(?:(?:api )?(?:docs|documentation)|api reference|readme|документаци[яюи]|справочник)(?: |$)/u.test(
        target,
      )
    ) {
      return 'docs';
    }
    if (/^(?:guide|tutorial|instructions|инструкци[яюи]|гайд|руководство)(?: |$)/u.test(target)) {
      return 'guide';
    }
  }
  if (/^(?:please )?(?:document|задокументируй(?:те)?) /u.test(text)) return 'docs';
  if (
    /(?:^| )(?:step by step|пошагово|по шагам|шаг за шагом)(?: |$)/u.test(text) ||
    /^как (?:установить|настроить|собрать|запустить|подключить) /u.test(text)
  ) {
    return 'guide';
  }
  return 'chat';
}

const STRICT_OUTPUT = [
  /(?:^| )(?:without|no|без|не используй(?:те)?) (?:headings?|headers?|lists?|tables?|заголовк[иов]+|списк[иов]+|таблиц[ы]?)(?: |$)/u,
  /(?:^| )(?:respond|reply|return|output|answer)(?: only)? (?:in|with|as) (?:valid )?(?:jsonl?|yaml|csv|xml|plain text)(?: |$)/u,
  /(?:^| )(?:no|without|avoid|never use|do not use|don t use|без|никакого|не используй(?:те)?|не применяй(?:те)?)(?: any)? (?:markdown|md|маркдауна?|разметк[уи]|форматировани[ея]|formatting)(?: |$)/u,
  /(?:^| )(?:only|just|только|исключительно)(?: a| the)?(?: valid| raw| валидный| чистый)? (?:jsonl?|xml|csv|yaml|html|sql|code|код|plain text|текст)(?: |$)/u,
  /(?:^| )(?:jsonl?|xml|csv|yaml|html|sql|code|plain text) only(?: |$)/u,
  /(?:^| )(?:output|return|reply|respond|answer|format|(?:верни|ответь|выведи)(?:те)?|ответ|в формате)(?: in| as| with| в)?(?: valid| валидный)? (?:jsonl?|csv|yaml|xml|html|plain text)(?: |$)/u,
  /(?:^| )(?:(?:as|in|use|write) plain text|(?:обычным|простым|чистым) текстом|точная цитата|точную цитату|дословно|(?:верни|повтори|скопируй) без изменений)(?: |$)/u,
  /(?:^| )(?:(?:copy|repeat|reply|output|quote|return)(?: (?:the|this|following|text|quote)){0,3} (?:exactly|verbatim)|verbatim quote)(?: |$)/u,
];

export function skipsMarkdown(text: string): boolean {
  const normalized = words(text);
  return (
    /^plain text(?: please)?$/u.test(normalized) ||
    STRICT_OUTPUT.some((pattern) => pattern.test(normalized))
  );
}
