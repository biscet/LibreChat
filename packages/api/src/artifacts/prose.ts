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

export function mixedScriptFeedback(
  body: string,
  firstLine = 1,
  title?: string,
): string | undefined {
  const latinOnly = /^[\p{sc=Latin}\p{sc=Common}\p{sc=Inherited}]*$/u;
  if (latinOnly.test(title ?? '') && latinOnly.test(body)) return;

  const examples = new Set<string>();
  const check = (text: string, start: number) => {
    let line = start;
    for (const [word] of text.matchAll(/[\p{L}\p{M}]+|\n/gu)) {
      if (word === '\n') {
        line++;
      } else if (hasMixedScripts(word)) {
        examples.add(word.length > MAX_WORD_LENGTH ? `Line ${line}` : `Line ${line}: ${word}`);
        if (examples.size >= MAX_EXAMPLES) return;
      }
    }
  };

  if (title != null) check(title, 1);
  for (const { value, line } of markdownProse(body)) {
    if (examples.size >= MAX_EXAMPLES) break;
    check(value, firstLine + line - 1);
  }
  if (examples.size === 0) return;

  return [
    'Check these words for accidental changes of writing system:',
    ...examples,
    'Restore only the affected words in the language intended by the surrounding text. Preserve natural combinations of scripts, proper names, URLs and code.',
  ].join('\n');
}
