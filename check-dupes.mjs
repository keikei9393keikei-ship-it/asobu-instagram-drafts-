// weeks/*/caption.txt と cards.json（と threads/*.txt）をつきあわせて、
// そのまま使い回されている文を洗い出す。
//
//   npm run dupes            … 未投稿分どうしの重複だけ（既定）
//   npm run dupes -- --all   … 投稿済みも含めた全件
//
// CLAUDE.md の文章ルール5（決まり文句を全投稿に入れない）の見張り役。
// 同じ文が2本以上に出たら、言い方を変えるか、1本に絞る。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ALL = process.argv.includes('--all');
const MIN_LEN = 12;          // これより短い文は定型句として扱わない
// 冒頭の名乗りは毎回同じで入れる決まりなので、重複として数えない
const GREETING_RE = /^(こんにちは|こんばんは)！和歌山市でバドミントンサークルをしています🏸/;
const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

const weeks = readdirSync('weeks')
  .filter((w) => /^\d{4}-\d{2}-\d{2}$/.test(w))
  .filter((w) => ALL || w >= today)
  .sort();

/** キャプションとカード本文から、比較したい文だけを取り出す */
function sentences(week) {
  const out = [];
  const capPath = join('weeks', week, 'caption.txt');
  if (existsSync(capPath)) {
    const body = readFileSync(capPath, 'utf8').split('#バドミントン')[0];
    for (const line of body.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('▫️')) continue;   // 箇条書きは重なって当然なので外す
      if (GREETING_RE.test(t)) continue;         // 冒頭の名乗りは毎回同じでよい
      for (const s of t.split(/(?<=。)/)) {
        const v = s.trim();
        if (v.length >= MIN_LEN) out.push(v);
      }
    }
  }
  const cardPath = join('weeks', week, 'cards.json');
  if (existsSync(cardPath)) {
    for (const c of JSON.parse(readFileSync(cardPath, 'utf8'))) {
      for (const s of String(c.body || '').split(/(?<=。)/)) {
        const v = s.trim();
        if (v.length >= MIN_LEN) out.push(v);
      }
    }
  }
  return out;
}

// Threads（threads/<日付>.txt）も同じ物差しで見る。ファイル名が投稿予定日
const threads = existsSync('threads')
  ? readdirSync('threads')
      .map((f) => f.match(/^(\d{4}-\d{2}-\d{2})\.txt$/)?.[1])
      .filter((d) => d && (ALL || d >= today))
      .sort()
  : [];

function threadSentences(day) {
  const out = [];
  for (const line of readFileSync(join('threads', `${day}.txt`), 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('・')) continue;
    for (const s of t.split(/(?<=。)/)) {
      const v = s.trim();
      if (v.length >= MIN_LEN) out.push(v);
    }
  }
  return out;
}

const seen = new Map();
const add = (label, list) => {
  for (const s of new Set(list)) {
    if (!seen.has(s)) seen.set(s, []);
    seen.get(s).push(label);
  }
};
for (const w of weeks) add(w, sentences(w));
for (const d of threads) add(`threads/${d}`, threadSentences(d));

const dupes = [...seen.entries()]
  .filter(([, ws]) => ws.length >= 2)
  .sort((a, b) => b[1].length - a[1].length);

const scope = ALL ? '全件' : `未投稿分（${today} 以降）`;
if (dupes.length === 0) {
  console.log(`使い回されている文はありません。（${scope} ${weeks.length + threads.length}本）`);
  process.exit(0);
}

console.log(`そのまま使い回されている文が ${dupes.length} 件あります。（${scope} ${weeks.length + threads.length}本）\n`);
for (const [s, ws] of dupes) {
  console.log(`  ${ws.length}回  ${s}`);
  console.log(`        ${ws.join(' ')}`);
}
console.log('\n言い方を変えるか、1本に絞ってください。');
process.exit(1);
