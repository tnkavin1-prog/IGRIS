// Display only. Keep the original audio, session text and tool arguments intact.
const vowels: Record<string, string> = {
  அ: 'a',
  ஆ: 'aa',
  இ: 'i',
  ஈ: 'ee',
  உ: 'u',
  ஊ: 'oo',
  எ: 'e',
  ஏ: 'e',
  ஐ: 'ai',
  ஒ: 'o',
  ஓ: 'o',
  ஔ: 'au',
  ஃ: 'h',
};
const signs: Record<string, string> = {
  'ா': 'aa',
  'ி': 'i',
  'ீ': 'ee',
  'ு': 'u',
  'ூ': 'oo',
  'ெ': 'e',
  'ே': 'e',
  'ை': 'ai',
  'ொ': 'o',
  'ோ': 'o',
  'ௌ': 'au',
  '்': '',
};
const bases: Record<string, string> = {
  க: 'k',
  ங: 'ng',
  ச: 's',
  ஞ: 'nj',
  ட: 't',
  ண: 'n',
  த: 'th',
  ந: 'n',
  ப: 'p',
  ம: 'm',
  ய: 'y',
  ர: 'r',
  ல: 'l',
  வ: 'v',
  ழ: 'zh',
  ள: 'l',
  ற: 'r',
  ன: 'n',
  ஜ: 'j',
  ஷ: 'sh',
  ஸ: 's',
  ஹ: 'h',
  ஶ: 'sh',
};

export function romanizeTamil(text: string): string {
  return text.replace(/[\u0B80-\u0BFF]+/g, (raw) => {
    const word = raw.normalize('NFC');
    let result = '';
    for (let i = 0; i < word.length; i++) {
      const ch = word[i]!;
      const next = word[i + 1] ?? '';
      const prev = word[i - 1] === '்' ? word[i - 2] : undefined;
      if (ch >= '௦' && ch <= '௯') {
        result += String(ch.charCodeAt(0) - 0x0be6);
        continue;
      }
      if (!bases[ch]) {
        result += vowels[ch] ?? signs[ch] ?? '';
        continue;
      }
      let base = bases[ch];
      if (ch === 'த' && prev === 'ந') base = 'dh';
      if (ch === 'க' && prev === 'ங') base = '';
      if (ch === 'க' && i && !prev && next !== '்') base = 'g';
      if (ch === 'ட' && i && prev !== 'ட' && next !== '்') base = 'd';
      if (ch === 'ச' && (prev === 'ச' || next === '்')) base = prev === 'ச' ? 'ch' : 'c';
      result += base + (signs[next] ?? 'a');
      if (next in signs) i++;
    }
    return result;
  });
}
