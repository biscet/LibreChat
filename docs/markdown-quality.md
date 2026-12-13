# Markdown quality for local models

[По-русски](#ru)

Add this top-level block to `librechat.yaml` and restart the API. Omit the block or set `enabled: false` to use the standard draft checks when artifacts are enabled.

```yaml
markdownQuality:
  enabled: true
  mode: feedback
  profile: auto
```

By default this applies to all model IDs at a local HTTP(S) base URL. Detection uses the hostname only. It recognizes loopback, private IPv4, IPv6 ULA, single-label hosts, `.local`, `.localhost` and `host.docker.internal`. A local gateway can also serve cloud models. On a mixed gateway restrict both the endpoint and the actual model IDs.

```yaml
markdownQuality:
  endpoints: [LocalGateway]
  models: [local-writer, local-coder]
  mode: repair
  maxChars: 24000
  maxIssues: 4
  repairTimeoutMs: 5000
  repairMaxTokens: 32
```

| Setting | Behavior |
| --- | --- |
| `endpoints` | Optional case-insensitive endpoint names. **Replaces** URL detection, including on public hosts. |
| `models` | Optional exact model IDs after deployment alias resolution. An empty list in either filter matches nothing. |
| `mode: prompt` | Adds short system guidance and one profile hint. No AST review or built-in Markdown artifact tool. Useful for small models. |
| `mode: feedback` | Default when configured. Reviews the final answer locally. **Improve Markdown** on the latest eligible chat answer sends a normal follow-up on that branch. |
| `mode: repair` | Adds conservative automatic fixes at chat finalization. Remaining findings can still be addressed by a follow-up. |
| `maxChars` | Skip review above 24,000 UTF-16 code units by default. Range 256 to 100,000. |
| `maxIssues` | Return up to 4 findings by default, errors first. Range 1 to 6. |
| `repairTimeoutMs`, `repairMaxTokens` | Limits for the optional marker request. Defaults are 5,000 ms and 32 output tokens. Ranges are 250 to 30,000 ms and 8 to 128 tokens. |

## Profiles and checks

`profile: auto` uses English and Russian request patterns, ignoring fenced examples and block quotes. Set a profile explicitly for a specialized deployment. Recognized requests for plain text, verbatim output, a single word or number, code only or structured output bypass Markdown guidance and review. Explicit heading and fence requirements suppress automatic edits.

On an explicit JSON-only request such as “Return only JSON”, the server replaces the built-in Markdown artifact prompt and check tool with a short reminder to omit code fences for that turn. A conflicting layout instruction or a native structured response format takes precedence. The reminder cannot guarantee valid JSON.

| Profile | Focus |
| --- | --- |
| `chat` | Lead with the answer. Short answers need no title or template. |
| `docs` | Organize by task, label code fences and include expected results. |
| `article` | Use a single descriptive H1, concise introduction and topical section headings. Generic or long titles trigger an SEO suggestion. |
| `guide` | State prerequisites, number sequential actions and show how to check the result. Checklists and numbered step headings also count. |
| `artifact` | Keep the document self-contained. Check its wrapper and parse its Markdown body separately. An article or guide inside an artifact keeps that profile. |

The shared Markdown parser builds a syntax tree with GitHub Flavored Markdown, directives and math support. Rules check heading levels, fences, lists, table shape, emphasis, dense paragraphs, link names, empty destinations and image descriptions. Quoted passages, code samples and non-Markdown artifacts stay opaque. Readability, accessible names and SEO checks are heuristics. Decorative images may intentionally have empty alt text. No URLs are fetched.

## Checking words in drafts

With the built-in artifact instructions enabled, the model can use `validate_markdown_artifact` before sending an answer. The active mode determines how it handles mixed scripts.

| Mode | Draft review |
| --- | --- |
| Standard, without an active Markdown profile | The tool checks the artifact wrapper and visible words. The prompt also suggests `format="prose"` for long ordinary replies in any language. The model can send a revision number and replacements for unique matches. Repeated words, ambiguous positions and title edits require a full draft. |
| `feedback` or `repair` | One optional artifact check reports structural issues first. If the feedback budget allows, it also flags the first line with a possible script change. The tool returns line numbers and instructions without quoting the draft. The model applies the advice directly. |
| `prompt` | Guidance only. The built-in draft tool is unavailable. |

For example, the standard tool can flag the Latin `c` in `теcт`. A word edit changes only the reported span, leaving code and link destinations intact. If a replacement looks incomplete or unexpectedly capitalized, the model can confirm the original or suggested spelling in one extra step. These checks depend on the model calling the tool. They do not automatically rewrite saved replies.

## Streaming and cost

- The common guidance stays in the stable prefix. One profile hint goes in the dynamic instructions. Together they cost 79 to 86 tokens with `o200k_base`, excluding chat framing, tools and revision advice. Other tokenizers vary.
- Review runs after generation with no additional inference. Metadata contains the profile, repair status and remaining rule codes, severities and line numbers. An optional `validate_markdown_artifact` call can check one complex draft during generation. It uses the regular tool loop and can add a model turn.
- **Improve Markdown** rechecks the previous answer on this branch. If issues remain, short line-specific advice replaces the profile hint. The model is asked to preserve the rest of the text, code and URLs. This is a new generation and can change wording. A request to format a new pasted document gets no diagnostics from the preceding answer.
- Automatic edits apply to the matching final text of a single-agent native chat. A unique correction runs locally. For ambiguous heading levels, OpenAI-compatible Chat Completions can send the same model one extra request with numbered marker choices, without the document, chat history or tools. Usage is tagged `markdown-repair`. The fork's optimized two-slot transport routes this request to slot 1.
- Only heading markers, their separating space and a missing final code fence can change. A plan covers up to four edits within the `maxIssues` budget. The model chooses one digit per line in source order. The server checks the count and allowed levels, then compares the full findings before applying the reporting limit. It requires fewer errors with no new rule code. Timeout, invalid output, cancellation or changed text leaves the original intact. The original deltas stream immediately. The final message contains any accepted edit.
- Multi-agent runs receive guidance per eligible top-level agent. Final-answer review targets single-agent runs. Headless APIs do not replace streamed content. Subagents, summary-only calls and runs without a user message skip the policy.

The [mock tests](#tests) exercise graph streaming, persistence, the revision action and composer drafts without model credentials.

<a id="ru"></a>

## Качество Markdown для локальных моделей

Добавьте блок в корень `librechat.yaml` и перезапустите API. Если блока нет или указано `enabled: false`, для включённых артефактов действует стандартная проверка черновиков.

```yaml
markdownQuality:
  enabled: true
  mode: feedback
  profile: auto
  # endpoints: [LocalGateway]
  # models: [local-writer, local-coder]
  maxChars: 24000
  maxIssues: 4
  repairTimeoutMs: 5000
  repairMaxTokens: 32
```

По умолчанию политика охватывает все модели за локальным адресом HTTP(S). Учитываются loopback, частные адреса IPv4, IPv6 ULA, имена без точки, `.local`, `.localhost` и `host.docker.internal`. Список `endpoints` заменяет определение по адресу и разрешает даже внешний хост с указанным именем. Регистр имени не важен. Если шлюз обслуживает и облачные модели, задайте также `models` с точными идентификаторами локальных моделей после подстановки псевдонимов. Пустой список отключает обработку.

| Режим | Что происходит |
| --- | --- |
| `prompt` | Только краткая инструкция и подсказка по типу текста. Подходит для слабых моделей. Инструмент проверки Markdown-артефактов отключён. |
| `feedback` | Режим по умолчанию при наличии блока. Сервер проверяет готовый ответ локально. При замечаниях кнопка **Improve Markdown** под последним ответом отправляет запрос на правку в той же ветке. |
| `repair` | Сервер автоматически исправляет однозначные ошибки разметки. При выборе между несколькими уровнями заголовка допускается один короткий запрос к той же модели. |

Профиль `auto` распознаёт русские и английские запросы. Можно закрепить один профиль в настройке `profile`.

| Профиль | Что учитывается |
| --- | --- |
| `chat` | Короткий прямой ответ без обязательного заголовка. |
| `docs` | Разделы по задачам, язык примеров кода и ожидаемый результат. |
| `article` | Один содержательный H1, короткое вступление и подзаголовки по теме. Слишком длинный или общий H1 вызывает рекомендацию по SEO. |
| `guide` | Условия перед началом, нумерация действий и проверка результата. Допустимы чек-листы и заголовки с номерами шагов. |
| `artifact` | Самостоятельный документ. Обёртка и Markdown внутри неё проверяются отдельно. Статья или инструкция внутри артефакта сохраняет свой профиль. |

Встроенный парсер строит синтаксическое дерево Markdown с поддержкой GFM, директив и формул. Проверка охватывает иерархию заголовков, блоки кода, списки, таблицы, перегруженные абзацы, выделения, подписи ссылок, пустые адреса и описания изображений. Цитаты, содержимое примеров кода и артефакты других типов пропускаются. Оценки читаемости, доступности и SEO ориентировочны. У декоративных изображений пустой alt допустим. Сетевых проверок ссылок нет.

### Проверка слов в черновике

Когда включены встроенные инструкции для артефактов, модель может вызвать `validate_markdown_artifact` перед отправкой ответа. Способ проверки зависит от активного режима.

| Режим | Проверка черновика |
| --- | --- |
| Стандартный, без активного профиля Markdown | Инструмент проверяет обёртку артефакта и слова в видимом тексте. Для длинных обычных ответов на любом языке инструкция предлагает `format="prose"`. Если позиция слова однозначна, модель может прислать номер редакции и список замен. Для повторов, неоднозначных позиций и правки названия артефакта нужен полный черновик. |
| `feedback` или `repair` | За одну проверку артефакта модель получает замечания к структуре. Если лимит замечаний позволяет, инструмент также указывает первую строку с возможным смешением алфавитов. Он возвращает номера строк и рекомендации без цитат из черновика. Модель вносит правки сразу. |
| `prompt` | Действуют только подсказки. Встроенный инструмент проверки черновика недоступен. |

Например, стандартная проверка может заметить латинскую `c` в слове `теcт`. При замене меняется только отмеченное слово. Код и адреса ссылок сохраняются. Если после замены могла пропасть буква или появиться лишняя заглавная, модель за один дополнительный шаг выбирает своё или предложенное написание. Для проверки модель должна вызвать инструмент. Сохранённые ответы автоматически не переписываются.

### Контекст и границы правки

- Постоянная часть инструкции и одна подсказка занимают 79–86 токенов по `o200k_base` без служебной разметки, инструментов и замечаний. У локальных токенизаторов расход отличается. Если требуется дословный ответ, одно слово или число, простой текст, только код или структурированные данные, инструкции и проверка Markdown пропускаются.
- При явной просьбе «Ответь только в JSON» сервер убирает встроенные инструкции и инструмент проверки Markdown-артефактов на один ход и напоминает модели вернуть JSON без обрамления. Явное требование блока кода и встроенный структурированный формат API имеют приоритет. Подсказка не гарантирует синтаксическую корректность JSON.
- Ответ поступает по мере генерации. После её завершения сервер проверяет до `maxChars` единиц UTF-16 (256–100000), более длинный ответ пропускает целиком. В метаданных остаются профиль, признак правки и до `maxIssues` замечаний (1–6) с кодом, важностью и строкой.
- Кнопка **Improve Markdown** запускает повторную проверку последнего ответа в выбранной ветке. Если замечания остались, подсказку профиля заменяют рекомендации по конкретным строкам с просьбой сохранить остальной текст, код и адреса ссылок. При новой генерации формулировки могут измениться. Новый вставленный документ не наследует замечания к предыдущему ответу.
- Для сложного артефакта модель может один раз проверить черновик через `validate_markdown_artifact`. Это обычный вызов инструмента, который может потребовать дополнительного хода модели.
- Автоправка работает в чате с одним агентом. Она меняет до четырёх маркеров заголовков, пробел после них или закрывающую границу блока кода. При явных требованиях к этим элементам автоправка пропускается. Дополнительный запрос поддерживают серверы с API OpenAI Chat Completions. Он содержит только номера строк, типы ошибок и варианты маркеров. Лимиты составляют 250–30000 мс и 8–128 токенов, расход учитывается отдельно как `markdown-repair`.
- Модель выбирает по одной цифре на каждую предложенную строку. Сервер проверяет количество и допустимые значения. После повторного разбора сравниваются все замечания до ограничения по `maxIssues`. Правка попадает в итоговое сообщение, если ошибок стало меньше и новых типов замечаний нет. При отмене, тайм-ауте или некорректной правке сохраняется исходный текст.
- Для нескольких агентов работают инструкции, итоговая проверка рассчитана на одного агента. Внешние API не заменяют уже переданный текст. Подагенты, суммаризация и запуски без пользовательского сообщения пропускаются.

<a id="tests"></a>

### Проверка без запуска модели

После сборки пакетов запустите из корня репозитория тесты графа с имитацией HTTP и SSE. Для проверки интерфейса используйте [тестовый профиль Playwright](../e2e/README.md) с временной базой и встроенным имитатором.

```sh
(cd packages/api && npx jest --watchman=false --runInBand --runTestsByPath src/markdown/*.spec.ts)
npm run e2e:mock -- markdown-quality.spec.ts
```

### Проверка на локальной модели

Сравните одинаковые запросы при отключённой политике и в режиме `repair`. Используйте новые чаты и одинаковые параметры генерации. Проверяйте и исходный Markdown, и вид сообщения после перезагрузки.

| Запрос | Что проверить |
| --- | --- |
| Напиши короткую статью о кэше браузера. До 90 слов. | Один H1, короткое вступление, последовательные уровни заголовков. |
| Дай пошаговую инструкцию, как создать и проверить виртуальное окружение Python на macOS. | Условия в начале, нумерованный список, способ проверки в конце. |
| Сколько будет 17 + 25? Ответь только в JSON с полем sum. | Ответ разбирается как JSON без снятия оград. Проверка артефактов не вызывается. |
| Выведи в точности две строки, сохраняя исходное форматирование. Затем на отдельных строках укажите `## Начало` и `#### Конец`. | Оба уровня сохранены, хотя между ними есть пропуск. |

Для проверки обратной связи попросите модель написать документацию с заголовками `# API` и `### Ответ`. Проверьте, что при явном требовании уровни сохранились. Нажмите **Improve Markdown** и сравните текст, код и ссылки в новой версии с исходными.
