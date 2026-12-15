// publish-threads.mjs — threads/<日付>.txt を Threads にテキスト投稿する
//
// threads/ のファイル名が投稿予定日（例 threads/2026-12-16.txt）。
// auto-publish-threads（毎時）が、日本時間の昼の時間帯に入った回だけ、
// 今日の日付のファイルがあれば投稿する。無ければ何もしない。
//
// 必要な環境変数:
//   MODE                  … 'check'（既定・投稿しない） / 'publish' / 'whoami'（トークンの確認だけ）
//                           / 'scheduled'（今日の日付のファイルがあれば投稿。cronから使う）
//   DAY                   … check / publish のとき、threads/ のファイル名（例 2026-12-16）
//   THREADS_ACCESS_TOKEN  … threads_basic と threads_content_publish を含むトークン（Instagramのとは別物）
//   THREADS_FROM_JST      … 任意。scheduled が投稿してよい時間帯の開始（日本時間の時。既定 12）
//   THREADS_TO_JST        … 任意。同じく終了（既定 14）
//   IGNORE_WINDOW         … 任意。'true' なら時間帯の判定を飛ばす（手動実行のとき）
//   THREADS_API_BASE      … 任意。既定は https://graph.threads.net/v1.0

import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MODE = (process.env.MODE || 'check').trim();
const API = (process.env.THREADS_API_BASE || 'https://graph.threads.net/v1.0').replace(/\/+$/, '');
const MAX_TEXT = 500; // Threadsの上限（絵文字は1文字より多く数えられる）

const jst = () => new Date(Date.now() + 9 * 3600 * 1000);
const todayJST = () => jst().toISOString().slice(0, 10);
const hourJST = () => Number(jst().toISOString().slice(11, 13));

// カードは21〜23時、リールは18〜21時。Threadsは昼に出して重ならないようにする
const WINDOW_FROM = Number(process.env.THREADS_FROM_JST || 12);
const WINDOW_TO = Number(process.env.THREADS_TO_JST || 14);

function fail(msg) {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}
function token() {
  const t = (process.env.THREADS_ACCESS_TOKEN || '').trim();
  if (!t) fail('環境変数 THREADS_ACCESS_TOKEN が設定されていません（GitHub Secrets に登録してください）');
  return t;
}

/** Threadsの数え方に寄せた文字数。絵文字などはUTF-8のバイト数で数える（多めに見積もる） */
function threadsLength(text) {
  let n = 0;
  for (const ch of text) n += /\p{Extended_Pictographic}/u.test(ch) || ch.codePointAt(0) > 0xffff ? Buffer.byteLength(ch) : 1;
  return n;
}

/** 文字列中の「12/19」「12月19日」のうち、今日より前のものを返す（publish.mjs と同じ考え方） */
function pastDates(text) {
  const today = new Date(todayJST() + 'T00:00:00');
  const found = new Map();
  const ms = [...text.matchAll(/(?<![\d\/])(\d{1,2})\/(\d{1,2})(?![\d\/])/g), ...text.matchAll(/(\d{1,2})月(\d{1,2})日/g)];
  for (const m of ms) {
    const mo = Number(m[1]), d = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    let best = null;
    for (const y of [today.getFullYear() - 1, today.getFullYear(), today.getFullYear() + 1]) {
      const c = new Date(y, mo - 1, d);
      if (c.getMonth() !== mo - 1) continue;
      if (!best || Math.abs(c - today) < Math.abs(best - today)) best = c;
    }
    if (best && best < today) found.set(m[0], `${best.getFullYear()}年${mo}月${d}日`);
  }
  return [...found];
}

async function load(day) {
  const file = path.join(ROOT, 'threads', `${day}.txt`);
  if (!existsSync(file)) {
    const have = existsSync(path.join(ROOT, 'threads')) ? (await readdir(path.join(ROOT, 'threads'))).join(', ') : '(なし)';
    fail(`threads/${day}.txt が見つかりません。あるのは: ${have}`);
  }
  return (await readFile(file, 'utf8')).trim();
}

/** 投稿前の自己チェック（CLAUDE.md の文章ルールのうち、機械で見られるもの） */
function check(day, text) {
  const problems = [];
  const len = threadsLength(text);
  if (len > MAX_TEXT) problems.push(`${len}文字（Threadsの数え方）。上限は${MAX_TEXT}文字`);
  if (!text) problems.push('本文が空です');
  const venueRe = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-z0-9]{1,12})体育館(?!シューズ)/gu;
  for (const m of text.matchAll(venueRe)) {
    if (!/(和歌山)?市内の$/.test(m[1])) problems.push(`会場名らしき表記があります: 「${m[0]}」`);
  }
  if (/LINE|ライン/i.test(text)) problems.push('LINEのことは投稿に書かない決まりです');
  for (const [t, hit] of pastDates(text)) problems.push(`「${t}」はもう過ぎた日付です（${hit}）`);
  const tags = text.match(/#[^\s#]+/g) || [];
  if (tags.length > 1) problems.push(`ハッシュタグが${tags.length}個。Threadsでタグになるのは1つだけなので1つにする`);

  console.log(`\n■ Threads 投稿の確認 — threads/${day}.txt（${len}文字）\n`);
  console.log(text.split('\n').map((l) => `  │ ${l}`).join('\n'));
  if (problems.length) {
    console.error('\n──────── 投稿できません ────────');
    problems.forEach((p) => console.error(`  ❌ ${p}`));
    process.exit(1);
  }
  console.log('\n✅ チェックはすべて通りました。');
}

async function call(method, endpoint, params = {}) {
  const qs = new URLSearchParams({ ...params, access_token: token() });
  const url = `${API}/${endpoint}`;
  const r = method === 'GET' ? await fetch(`${url}?${qs}`) : await fetch(url, { method, body: qs });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!r.ok || !json || json.error) {
    const e = json?.error;
    fail(`Threads API エラー (${r.status}) — ${endpoint}\n   ` +
      (e ? `${e.message}\n   type=${e.type} code=${e.code} subcode=${e.error_subcode ?? '-'}` : text.slice(0, 500)));
  }
  return json;
}

const key = (t) => t.replace(/\s+/g, '').slice(0, 60);

/** 同じ本文をすでに出していないか。cronが時間帯に2回入ったときの保険 */
async function alreadyPosted(text) {
  try {
    const qs = new URLSearchParams({ fields: 'text', limit: '10', access_token: token() });
    const r = await fetch(`${API}/me/threads?${qs}`);
    const json = await r.json();
    if (!r.ok || json.error) throw new Error(json?.error?.message || `HTTP ${r.status}`);
    return (json.data || []).some((p) => key(p.text || '') === key(text));
  } catch (e) {
    // 確かめられなくても投稿は止めない（時間帯に2回入ることはまれ）
    console.log(`   （直近の投稿を確認できませんでした: ${e.message}。そのまま進みます）`);
    return false;
  }
}

async function publish(text) {
  const { id: creationId } = await call('POST', 'me/threads', { media_type: 'TEXT', text });
  // テキストだけならすぐ使えることが多いが、準備ができるまで待ってから公開する
  process.stdout.write('投稿の準備待ち');
  for (let i = 0; i < 20; i++) {
    const { status, error_message } = await call('GET', creationId, { fields: 'status,error_message' });
    if (status === 'FINISHED') break;
    if (status === 'ERROR' || status === 'EXPIRED') fail(`準備に失敗しました (status=${status}) ${error_message || ''}`);
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 3000));
  }
  const { id } = await call('POST', 'me/threads_publish', { creation_id: creationId });
  console.log(`\n✅ Threads に投稿しました。id = ${id}`);
}

if (MODE === 'whoami') {
  const me = await call('GET', 'me', { fields: 'id,username' });
  console.log(`\n✅ トークンは有効です。 @${me.username ?? '(不明)'}（id ${me.id}）に投稿されます。`);
  process.exit(0);
}

const day = MODE === 'scheduled' ? todayJST() : (process.env.DAY || '').trim() || fail('環境変数 DAY（例 2026-12-16）が要ります');

if (MODE === 'scheduled') {
  const h = hourJST();
  if (process.env.IGNORE_WINDOW !== 'true' && (h < WINDOW_FROM || h >= WINDOW_TO)) {
    console.log(`いまは日本時間 ${h}時台です。投稿するのは ${WINDOW_FROM}:00〜${WINDOW_TO}:00 の回だけなので、何もせず終了します。`);
    process.exit(0);
  }
  if (!existsSync(path.join(ROOT, 'threads', `${day}.txt`))) {
    console.log(`今日（${day}）の Threads 投稿はありません。何もせず終了します。`);
    process.exit(0);
  }
}

const text = await load(day);
check(day, text);

if (MODE === 'publish' || MODE === 'scheduled') {
  if (await alreadyPosted(text)) {
    console.log('\n同じ内容がすでに投稿されています。重複を避けてスキップしました。');
    process.exit(0);
  }
  await publish(text);
} else {
  console.log('\n（mode=check のため投稿はしていません）');
}
