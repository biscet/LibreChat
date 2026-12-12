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

type Finding = { word: string; line: number; offset?: number; hint: string };

function spellingHint(word: string, text: string, index: number): string {
  const hints: string[] = [];
  if (/^\p{Lu}/u.test(word)) {
    const before = text.slice(Math.max(0, index - MAX_WORD_LENGTH), index);
    const context = before.match(/(?:[\p{L}\p{M}]+[ \t]+){0,2}[\p{L}\p{M}]*\p{Ll}[ \t]+$/u);
    if (context) {
      hints.push(
        `mid-sentence “${context[0]}___”: use lowercase unless capitalization is required`,
      );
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
        hint: word.length > MAX_WORD_LENGTH ? '' : spellingHint(word, text, index),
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
    ...findings.map(({ line, word, hint }) =>
      word.length > MAX_WORD_LENGTH ? `Line ${line}` : `Line ${line}: ${word}${hint}`,
    ),
    truncated ? 'More words are affected. Check the entire draft.' : undefined,
    'Check all occurrences. Use nearby spelling and sentence case. Preserve intentional spellings, names, code and URLs.',
  ]
    .filter(Boolean)
    .join('\n');
  const editable = !truncated && findings.every((item) => item.offset != null);
  return { feedback, edits: editable ? findings : undefined };
}

export type PendingEdits = { body: string; findings: Finding[] };

/** Apply only the reported spans, in source order. Never search and replace globally. */
export function replaceWords(
  { body, findings }: PendingEdits,
  replacements: string[],
): string | undefined {
  if (replacements.length !== findings.length) return;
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
    result += body.slice(cursor, offset) + replacement;
    cursor = offset + word.length;
  }
  return result + body.slice(cursor);
}
