import { markdownProse } from '@librechat/data-schemas';

// Unicode 17 Script aliases, with frequent scripts first. Node exposes script
// membership through RegExp, but has no API to enumerate supported scripts.
const scripts = `Latn Cyrl Grek Arab Hebr Deva Hani Hira Kana Hang Thai Beng Taml Telu
  Adlm Ahom Hluw Armn Avst Bali Bamu Bass Batk Berf Bhks Bopo Brah Brai Bugi Buhd
  Cans Cari Aghb Cakm Cham Cher Chrs Copt Xsux Cprt Cpmn Dsrt Diak Dogr Dupl Egyp
  Elba Elym Ethi Gara Geor Glag Goth Gran Gujr Gong Guru Gukh Rohg Hano Hatr Armi
  Phli Prti Java Kthi Knda Kawi Kali Khar Kits Khmr Khoj Sind Krai Laoo Lepc Limb
  Lina Linb Lisu Lyci Lydi Mahj Maka Mlym Mand Mani Marc Gonm Medf Mtei Mend Merc
  Mero Plrd Modi Mong Mroo Mult Mymr Nbat Nagm Nand Talu Newa Nkoo Nshu Hmnp Ogam
  Olck Onao Hung Ital Narb Perm Xpeo Sogo Sarb Orkh Ougr Orya Osge Osma Hmng Palm
  Pauc Phag Phnx Phlp Rjng Runr Samr Saur Shrd Shaw Sidd Sidt Sgnw Sinh Sogd Sora
  Soyo Sund Sunu Sylo Syrc Tglg Tagb Tale Lana Tavt Tayo Takr Tnsa Tang Thaa Tibt
  Tfng Tirh Todr Tols Toto Tutg Ugar Vaii Vith Wcho Wara Yezi Yiii Zanb`;
const singleScript: RegExp[] = [];
for (const script of scripts.split(/\s+/)) {
  try {
    singleScript.push(new RegExp(`^\\p{Script_Extensions=${script}}+$`, 'u'));
  } catch {
    // Older versions of Node may not recognize the newest scripts.
  }
}

function hasMixedScripts(word: string): boolean {
  if (/^[A-Za-z]+$/.test(word)) return false;
  // Diacritics and shared characters like the Japanese long vowel mark are neutral.
  const letters = word.replace(/[\p{M}\p{sc=Common}\p{sc=Inherited}]/gu, '');
  if (!letters || singleScript.some((pattern) => pattern.test(letters))) return false;

  // Han can occur alongside kana, Hangul or Bopomofo. Latin names and
  // acronyms often abut these scripts without spaces, as in OpenAIのAPI.
  const local = letters.replace(/\p{sc=Latin}+/gu, (part) => (/\p{Lu}/u.test(part) ? '' : part));
  return !(
    /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]+$/u.test(local) ||
    /^[\p{sc=Han}\p{sc=Hangul}]+$/u.test(local) ||
    /^[\p{sc=Han}\p{sc=Bopomofo}]+$/u.test(local)
  );
}

// Keep the tool response short even for a long document or a pasted identifier.
const MAX_EXAMPLES = 8;
const MAX_WORD_LENGTH = 48;

type Finding = { word: string; line: number; offset?: number; text: string; index: number };

function precedingWords(text: string, index: number): string | undefined {
  const before = text.slice(Math.max(0, index - MAX_WORD_LENGTH), index);
  return before.match(/(?:[\p{L}\p{M}]+[ \t]+){0,2}[\p{L}\p{M}]*\p{Ll}[ \t]+$/u)?.[0];
}

function spellingHint({ word, text, index }: Finding): string {
  const hints: string[] = [];
  if (/^\p{Lu}/u.test(word)) {
    const context = precedingWords(text, index);
    if (context) {
      hints.push(`mid-sentence “${context}___”: use lowercase unless capitalization is required`);
    }
  }
  // Provide evidence from this paragraph, never an automatic transliteration.
  const letters = Array.from(word.toLowerCase());
  if (letters.length >= 5) {
    const prefix = letters.slice(0, 3).join('');
    for (const [other] of text.matchAll(/[\p{L}\p{M}]+/gu)) {
      if (
        other !== word &&
        other.length <= MAX_WORD_LENGTH &&
        other.toLowerCase().startsWith(prefix) &&
        Math.abs(Array.from(other).length - letters.length) <= 1 &&
        !hasMixedScripts(other)
      ) {
        hints.push(`compare nearby “${other}”`);
        break;
      }
    }
  }
  return hints.length ? ` (${hints.join(', ')})` : '';
}

// Keep adjacent kana outside a damaged kanji compound. A letter run can
// otherwise cover an entire sentence in text without spaces.
function* mixedWords(text: string, line: number) {
  for (const match of text.matchAll(/[\p{L}\p{M}]+|\n/gu)) {
    const word = match[0];
    if (word === '\n') {
      line++;
      continue;
    }
    if (!hasMixedScripts(word)) continue;

    const parts = word.split(
      /(?<=\p{sc=Han})(?=[\p{sc=Hira}\p{sc=Kana}])|(?<=[\p{sc=Hira}\p{sc=Kana}])(?=\p{sc=Han})/u,
    );
    let index = match.index;
    for (const part of parts) {
      if (parts.length === 1 || hasMixedScripts(part)) yield { word: part, index, line };
      index += part.length;
    }
  }
}

export function checkScripts(body: string, firstLine = 1, title?: string) {
  const latinOnly = /^[\p{sc=Latin}\p{sc=Common}\p{sc=Inherited}]*$/u;
  if (latinOnly.test(title ?? '') && latinOnly.test(body)) return;

  // Repeats should not crowd out later findings. A repeated word may need
  // different casing or translations, so require a full draft in that case.
  const examples = new Map<string, Finding>();
  let truncated = false;
  const check = (text: string, start: number, offset?: number) => {
    for (const { word, index, line } of mixedWords(text, start)) {
      const previous = examples.get(word);
      if (previous) {
        previous.offset = undefined;
        continue;
      }
      if (examples.size === MAX_EXAMPLES) {
        truncated = true;
        return;
      }
      examples.set(word, {
        word,
        line,
        text,
        index,
        offset: offset == null || word.length > MAX_WORD_LENGTH ? undefined : offset + index,
      });
    }
  };

  if (title != null) check(title, 1);
  for (const { value, line, offset } of markdownProse(body)) {
    check(value, firstLine + line - 1, offset);
    if (truncated) break;
  }
  if (examples.size === 0) return;

  const findings = Array.from(examples.values());
  const feedback = [
    'Check these words for accidental changes of writing system:',
    ...findings.map((item) =>
      item.word.length > MAX_WORD_LENGTH
        ? `Line ${item.line}`
        : `Line ${item.line}: ${item.word}${spellingHint(item)}`,
    ),
    truncated ? 'More words are affected. Check the entire draft.' : undefined,
    'Check all occurrences. Use nearby spelling and sentence case. Preserve intentional spellings, names, code and URLs.',
  ]
    .filter(Boolean)
    .join('\n');
  const editable = !truncated && findings.every((item) => item.offset != null);
  return { feedback, line: findings[0].line, edits: editable ? findings : undefined };
}

// A clean script check alone cannot catch a letter lost during the repair.
// Look only at visible words in the same Markdown text node. Require a unique
// match with one extra internal letter, keeping the prefix and ending intact.
type SpellingMatch = { spelling: string; letter: string };

function missingLetter(word: string, text: string): SpellingMatch | undefined {
  const lower = word.toLowerCase().normalize();
  const letters = Array.from(lower);
  if (letters.length < 5) return;
  const prefix = letters.slice(0, 2).join('');
  const suffix = letters.slice(-2).join('');
  let candidate: SpellingMatch | undefined;
  for (const [other] of text.matchAll(/[\p{L}\p{M}]+/gu)) {
    if (other.length > MAX_WORD_LENGTH) continue;
    const value = other.normalize();
    if (value.toLowerCase() === lower) return;
    if (/\p{Lu}/u.test(value) || !value.startsWith(prefix) || !value.endsWith(suffix)) continue;
    const chars = Array.from(value);
    if (chars.length !== letters.length + 1 || hasMixedScripts(value)) continue;
    const missing = letters.findIndex((letter, i) => letter !== chars[i]);
    if (missing < 2 || !/\p{L}/u.test(chars[missing])) continue;
    if (chars.slice(missing + 1).join('') !== letters.slice(missing).join('')) continue;
    if (candidate && candidate.spelling !== value) return;
    candidate = { spelling: value, letter: chars[missing] };
  }
  return candidate;
}

type WordChoice = {
  word: string;
  line: number;
  offset: number;
  alternative: string;
  reason: string;
};

function wordChoice(
  { word, text, index, line }: Finding,
  replacement: string,
  offset: number,
): WordChoice | undefined {
  if (!/^\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+$/u.test(replacement) || hasMixedScripts(replacement)) return;
  const original = Array.from(word);
  const repaired = Array.from(replacement);
  // A single substituted letter already explains the damage. Looking for a
  // longer form here could turn "desert" into "dessert" in the same paragraph.
  if (
    original.length === repaired.length &&
    original.filter((letter, i) => letter !== repaired[i]).length === 1
  ) {
    return;
  }
  const nearby = missingLetter(replacement, text);
  const titleCase = /^\p{Lu}/u.test(replacement);
  // A changed initial script can carry stray capitalization into the middle
  // of a sentence. Leave the final choice to the model for names and nouns.
  const context =
    titleCase && hasMixedScripts(original[0] + repaired[0])
      ? precedingWords(text, index)
      : undefined;
  if (!nearby && !context) return;
  let alternative = nearby?.spelling ?? replacement;
  if (context) {
    alternative = alternative.toLowerCase();
  } else if (titleCase) {
    alternative = alternative.replace(/^\p{L}/u, (first) => first.toUpperCase());
  }
  if (alternative === replacement) return;
  const reason = nearby
    ? `the draft already uses “${nearby.spelling}” with “${nearby.letter}”. Match that spelling for the same term`
    : `mid-sentence “${context}___”`;
  return { word: replacement, line, offset, alternative, reason };
}

export type PendingEdits = { body: string; findings: Finding[] | WordChoice[] };

/** Apply only the reported spans, in source order. Never search and replace globally. */
export function replaceWords(
  { body, findings }: PendingEdits,
  replacements: string[],
): { body: string; choices: WordChoice[]; confirmed?: string[] } | undefined {
  if (!findings.length || replacements.length !== findings.length) return;
  const choices: WordChoice[] = [];
  let result = '';
  let cursor = 0;
  for (const [index, { word, offset }] of findings.entries()) {
    const replacement = replacements[index];
    if (
      offset == null ||
      offset < cursor ||
      !body.startsWith(word, offset) ||
      replacement.length > MAX_WORD_LENGTH ||
      // A large deletion can drop the rest of an unsegmented phrase.
      Array.from(replacement).length * 2 < Array.from(word).length ||
      !/^\p{L}[\p{L}\p{M}]*(?:[ '\u2019-]\p{L}[\p{L}\p{M}]*)*$/u.test(replacement)
    ) {
      return;
    }
    result += body.slice(cursor, offset);
    const item = findings[index];
    if ('alternative' in item) {
      // Choices cannot recursively trigger another round of suggestions.
      if (replacement !== word && replacement !== item.alternative) return;
    } else {
      const choice = wordChoice(item, replacement, result.length);
      if (choice) choices.push(choice);
    }
    result += replacement;
    cursor = offset + word.length;
  }
  return {
    body: result + body.slice(cursor),
    choices,
    confirmed: 'alternative' in findings[0] ? replacements : undefined,
  };
}
