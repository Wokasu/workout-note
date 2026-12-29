#!/usr/bin/env node
// 使い方: node akb48-calendar/update.mjs --out <出力フォルダ> [--dump <デバッグ用フォルダ>] [--config <設定ファイル>]
// --config を省くと config.json（推しメンの設定）を使う。知人用は config-friend.json
// 出力フォルダに <calendar.id>.ics と events.json（前回までの記録）を書き出す。
// config に allShowsCalendar があれば、推しメンに関係なく全公演を入れた <allShowsCalendar.id>.ics と all-shows.json（その記録）も書き出す。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAllShows, buildAllShowsIcs, updateAllShows, applicationClosed, lobbyOpen, buildAnnouncement, mentionedMembers, parseRss, buildDeadlineIcs, buildIcs, dueDeadlineReminders, onlyFrame, newlyOpened, openedMessage, openedPlain, buildShows, eventsFromApi, extractArticleEvents, isMeetEvent, extractCasts, extractSchedule, extractTopCasts, htmlToLines, mergeShows, performanceKey, showKey, manualEvents, dropDuplicatedManual } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const outDir = args.out ?? join(here, 'feed');
const dumpDir = args.dump;
const config = JSON.parse(await readFile(join(here, args.config ?? 'config.json'), 'utf8'));
const allMembers = config.calendars.flatMap((c) => c.members);
const today = args.today ? new Date(args.today) : new Date(); // --today は動作確認用

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (akb48-calendar; personal use)', 'Accept-Language': 'ja' };

async function fetchHtml(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

function collectLinks(html, baseUrl) {
  const links = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = new URL(m[1], baseUrl).href;
    const text = m[2].replace(/<[^>]+>/g, '');
    if (
      href.includes(config.followLinkPattern) &&
      new RegExp(config.followLinkTextPattern).test(text) &&
      !new RegExp(config.followLinkExcludePattern).test(text)
    ) {
      links.push(href);
    }
  }
  return links;
}

// 調査用: --probe で、指定したページの本文とリンク一覧を dump に書き出すだけ
if (dumpDir && args.probe) {
  await mkdir(dumpDir, { recursive: true });
  let n = 0;
  for (const spec of args.probe.split(',')) {
    n++;
    try {
      // raw:URL → 加工せずに出す / post:URL|本文 → POSTして結果をそのまま出す
      if (/^(raw|post|form):/.test(spec)) {
        const [url, body] = spec.replace(/^(raw|post|form):/, '').split('|');
        let init = {};
        if (spec.startsWith('post:')) {
          init = { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
        } else if (spec.startsWith('form:')) {
          const form = new FormData();
          for (const [k, v] of new URLSearchParams(body ?? '')) form.append(k, v);
          init = { method: 'POST', body: form };
        }
        const res = await fetch(url, init);
        const text = await res.text();
        await writeFile(join(dumpDir, `probe-${n}.txt`), `${spec}\nHTTP ${res.status}\n\n${text.slice(0, 600000)}\n`);
        console.log(`probe ${spec}: HTTP ${res.status} ${text.length} bytes`);
        continue;
      }
      const url = spec;
      const html = await fetchHtml(url);
      const anchors = [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => `${new URL(m[1], url).href}\t${m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}`);
      const scripts = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|json)[^"']*)["']|["'](\/[\w\/.-]*api[\w\/.?=&-]*)["']/gi)].map((m) => m[1] || m[2]);
      await writeFile(join(dumpDir, `probe-${n}.txt`), `${url}\n\n=== links ===\n${anchors.join('\n')}\n\n=== scripts/api ===\n${scripts.join('\n')}\n\n=== text ===\n${htmlToLines(html).join('\n')}\n`);
      console.log(`probe ${url}: ${html.length} bytes`);
    } catch (e) {
      console.warn(`probe 失敗 ${spec}: ${e.message}`);
    }
  }
  process.exit(0);
}

const schedule = [];
const casts = [];
let fetchedPages = 0;
const queue = [...config.sources];
const seen = new Set();
let followed = 0;
const articleEvents = [];
const newsCandidates = [];
const articleUrls = new Set();
while (queue.length) {
  const url = queue.shift();
  if (seen.has(url)) continue;
  seen.add(url);
  let html;
  try {
    html = await fetchHtml(url);
  } catch (e) {
    console.warn(`取得失敗: ${e.message}`);
    continue;
  }
  fetchedPages++;
  const lines = htmlToLines(html);
  if (dumpDir) {
    await mkdir(dumpDir, { recursive: true });
    await writeFile(join(dumpDir, `${seen.size}.txt`), `${url}\n\n${lines.join('\n')}\n`);
  }
  const sch = extractSchedule(lines);
  schedule.push(...sch.map((s) => ({ ...s, sourceUrl: url })));
  if (config.sources.includes(url)) {
    const top = extractTopCasts(lines, { sourceUrl: url });
    casts.push(...top);
    console.log(`${url}: 劇場スケジュール ${sch.length} 件、出演情報 ${top.length} 件`);
    for (const link of collectLinks(html, url)) {
      if (followed >= config.maxFollowLinks) break;
      if (!seen.has(link) && !queue.includes(link)) {
        queue.push(link);
        followed++;
      }
    }
  } else {
    // 出演メンバーはお知らせ記事からだけ読む（トップページには日付のないメンバー表もあって紛らわしいため）
    const c = extractCasts(lines, { today, sourceUrl: url });
    casts.push(...c);
    // 握手会・イベントの案内記事: 推しメンが参加メンバーに書かれた回を現場として入れる
    const ev = extractArticleEvents(lines, { today, sourceUrl: url, members: allMembers });
    articleEvents.push(...ev);
    articleUrls.add(url);
    if (ev.length) console.log(`${url}: 握手会・イベント ${ev.length} 件`);
    // 推しメンの名前が出てくる「会えるイベント」の記事は ntfy で知らせる（劇場公演の案内は除く）
    const title = lines.find((l, i) => /^\d{4}\.\d{2}\.\d{2}$/.test(lines[i + 1] ?? '')) ?? '';
    const who = mentionedMembers(lines.join('\n'), allMembers);
    if (!c.length && title && who.length && isMeetEvent(title, lines.join('\n'))) {
      newsCandidates.push({ title, link: url, members: who, added: ev.length > 0 });
    }
    console.log(`${url}: 出演情報 ${c.length} 件 (${lines.find((l) => /公演|お知らせ/.test(l) && !/^AKB48公式/.test(l)) ?? ''})`);
  }
}

// 公式スタッフブログ（Ameba「akihabara48」）の新着記事（RSS）。
// 劇場公演の「公演のご案内」「受付開始のお知らせ」はお知らせ記事と同じように読む（公式サイトのニュースが止まっていても拾える）。
// 劇場公演以外で推しメンの名前が出てくる新しい記事は「イベント候補」として ntfy で知らせる（カレンダーには自動では入れない）
const blogFeeds = config.blogFeeds ?? ['https://rssblog.ameba.jp/akihabara48/rss20.xml'];
const blogIgnore = new RegExp(config.blogIgnorePattern ?? '放送|出演!|ラジオ|テレビ|雑誌|月号|Instagram|開設|モデル|MV|Music video|配信開始|公演のご案内|受付開始のお知らせ|スケジュール更新');
const blogCandidates = [];
const blogLinks = [];
for (const feed of blogFeeds) {
  let items;
  try {
    const res = await fetch(feed, { headers: HEADERS });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    items = parseRss(await res.text());
  } catch (e) {
    console.warn(`ブログ取得失敗 ${feed}: ${e.message}`);
    continue;
  }
  fetchedPages++;
  for (const item of items) {
    const lines = [item.title, ...htmlToLines(item.html)];
    const c = extractCasts(lines, { today, sourceUrl: item.link });
    casts.push(...c);
    blogLinks.push(item.link);
    const who = mentionedMembers(lines.join('\n'), allMembers);
    if (!c.length && who.length && !blogIgnore.test(item.title) && isMeetEvent(item.title, lines.join('\n'))) blogCandidates.push({ ...item, members: who });
  }
  console.log(`${feed}: 記事 ${items.length} 件（推しメンのイベント候補 ${blogCandidates.length} 件）`);
}

const { shows: found, covered } = buildShows(casts, schedule, allMembers);

// 公式スケジュールから、推しメンが出る握手会・ライブ・イベントなどを読む（今月から scheduleMonthsAhead か月先まで）
const apiEvents = [];
const fetchedMonths = new Set();
for (let i = 0; i <= (config.scheduleMonthsAhead ?? 3); i++) {
  const jst = new Date(today.getTime() + 9 * 3600_000);
  const d = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() + i, 1));
  const [year, month] = [d.getUTCFullYear(), d.getUTCMonth() + 1];
  try {
    const form = new FormData();
    form.append('month', String(month));
    form.append('year', String(year));
    form.append('category', '0');
    const res = await fetch(config.scheduleApi, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.result !== 'ok') throw new Error(`result=${json.result}`);
    const got = eventsFromApi(json, allMembers);
    apiEvents.push(...got);
    fetchedMonths.add(`${year}-${month}`);
    console.log(`スケジュール ${year}/${month}: 現場 ${got.length} 件`);
  } catch (e) {
    console.warn(`スケジュール ${year}/${month} 取得失敗: ${e.message}`);
  }
}

// 前回の記録: 今回の記事に出演情報がなかった公演（過去の公演や、一覧から消えたお知らせの分）は前回のまま残す。
// 出演情報がある公演は今回の内容で置き換える（メンバー変更で推しが外れたら消える）
// 現場（kind: 'event'）は、今回読めた月の分を置き換え、読めなかった月の分は前回のまま残す
// 読み取り方を変えたら STATE_VERSION を上げて、古い読み取り結果を捨てる
const STATE_VERSION = 5;
let previous = [];
let stateReset = true; // 前回の記録が使えないとき（初回・読み取り方の変更）は、申込開始の通知を出さない
try {
  const state = JSON.parse(await readFile(join(outDir, 'events.json'), 'utf8'));
  if (state.version === STATE_VERSION) [previous, stateReset] = [state.events, false];
} catch {}
// startDate より前の公演は入れない（それまでの分は手動で登録済みのため）
const [sy, sm, sd] = (config.startDate ?? '2000-01-01').split('-').map(Number);
const afterStart = (s) => s.year * 10000 + s.month * 100 + s.day >= sy * 10000 + sm * 100 + sd;
const keptTheater = previous.filter((s) => s.kind !== 'event' && !covered.has(performanceKey(s)));
// 公式スケジュール由来の現場は読めた月の分を置き換え、ニュース記事由来の現場は今回読んだ記事の分を置き換える
const fromArticle = (s) => s.sourceUrl?.includes('/news/');
const keptEvents = previous.filter((s) => s.kind === 'event' && !s.manual &&
  (fromArticle(s) ? !articleUrls.has(s.sourceUrl) : !fetchedMonths.has(`${s.year}-${s.month}`)));
// 公式に出演メンバーが載っていない予定に、自分で分かっている出演者を補う（config.json の knownMembers）。
// 公式にメンバーが載ったら、そちらを使う
const withKnownMembers = (s) => {
  if (!s.memberUnknown) return s;
  const known = (config.knownMembers ?? []).find((k) => s.title.includes(k.titleIncludes) && (!k.date || k.date === `${s.year}-${String(s.month).padStart(2, '0')}-${String(s.day).padStart(2, '0')}`));
  return known ? { ...s, members: known.members, memberUnknown: false } : s;
};
// 今回読んだ記事に申込リンクや締切が書かれていなくても（ブログの「公演のご案内」はチケットセンターのトップへのリンクだけ）、
// 前回までに読めていたものは残す
const previousByKey = new Map(previous.filter((s) => s.kind !== 'event').map((s) => [showKey(s), s]));
for (const s of found) {
  const p = previousByKey.get(showKey(s));
  if (!p) continue;
  s.applyUrl ??= p.applyUrl ?? null;
  if (!s.deadlines?.length && p.deadlines?.length) s.deadlines = p.deadlines;
  s.lobby ??= p.lobby ?? null;
  s.tag ??= p.tag ?? null;
}
// 手動イベント（外部主催など公式に載らない現場）。manual-events.json がなければ何もしない
let manual = [];
try {
  manual = manualEvents(JSON.parse(await readFile(join(here, args.manual ?? 'manual-events.json'), 'utf8')));
  console.log(`手動イベント: ${manual.length} 件`);
} catch {}
const autoEvents = [...keptTheater, ...found, ...keptEvents, ...apiEvents, ...articleEvents];
const events = mergeShows([...autoEvents, ...dropDuplicatedManual(autoEvents, manual)].map(withKnownMembers)).filter(afterStart);

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'events.json'), JSON.stringify({ version: STATE_VERSION, events }, null, 2) + '\n');
// 複数の推しが出る予定は、config.json で先に書かれたカレンダー（伊藤百花）にだけ入れ、
// 予定のタイトルには出演する推しを全員書く
const ownerOf = (s) => config.calendars.find((c) => c.members.some((m) => s.members.includes(m.name)))?.id;
for (const cal of config.calendars) {
  const shows = events.filter((s) => s.memberUnknown || ownerOf(s) === cal.id);
  const ics = buildIcs(cal, shows, { durationMinutes: config.durationMinutes, location: config.location, now: today });
  await writeFile(join(outDir, `${cal.id}.ics`), ics);
  console.log(`${cal.id}.ics: ${shows.length} 件`);
}

// 全公演カレンダー（config.json の allShowsCalendar）: 推しメンに関係なく、公式から読めた劇場公演を全部入れる。
// 記録は events.json とは別の all-shows.json に持つ（申込開始の通知などには使わない）。
// 公式から消えた公演（終わった公演など）は前回のまま残す。startDate より前の公演は入れない
if (config.allShowsCalendar) {
  const ALL_SHOWS_VERSION = 1;
  const allPath = join(outDir, 'all-shows.json');
  let previousAll = [];
  try {
    const state = JSON.parse(await readFile(allPath, 'utf8'));
    if (state.version === ALL_SHOWS_VERSION) previousAll = state.shows;
  } catch {}
  const { shows: current, covered: coveredAll } = buildAllShows(casts, schedule);
  // 出演メンバーが読めなかった公演（トップページの出演メンバー表が読めない日など）は、推しメンのカレンダーの記録にある出演メンバー全員で補う（events.json は読むだけ）
  const updatedAll = updateAllShows(previousAll, current, coveredAll, events).filter(afterStart);
  // 手動イベントのうち劇場公演（13期生15周年記念公演など公式スケジュールで読めなかった回）は全公演カレンダーにも入れる。
  // 公式に同じ日付・タイトルが載ったらそちらを使う
  const manualTheater = dropDuplicatedManual(updatedAll, manual.filter((m) => m.location?.includes('AKB48劇場')))
    .map((m) => ({ year: m.year, month: m.month, day: m.day, hour: m.hour, minute: m.minute, title: m.title, members: [], cast: m.members, memberUnknown: !m.members.length, castRank: 0, sourceUrl: m.sourceUrl, applyUrl: null, tag: null, manual: true }));
  const allShows = [...updatedAll, ...manualTheater].sort((a, b) => a.year - b.year || a.month - b.month || a.day - b.day || (a.hour ?? 0) - (b.hour ?? 0) || (a.minute ?? 0) - (b.minute ?? 0));
  await writeFile(allPath, JSON.stringify({ version: ALL_SHOWS_VERSION, shows: allShows }, null, 2) + '\n');
  const ics = buildAllShowsIcs(config.allShowsCalendar, allShows, { durationMinutes: config.durationMinutes, location: config.location, now: today });
  await writeFile(join(outDir, `${config.allShowsCalendar.id}.ics`), ics);
  console.log(`${config.allShowsCalendar.id}.ics: ${allShows.length} 件（今回公式で読めた公演 ${current.length} 件、出演メンバー未発表 ${allShows.filter((s) => s.memberUnknown).length} 件）`);
}

// 申込締切は対象の応募枠（config.json の targetFrame、例: 柱の会会員枠）だけを扱う
const frameEvents = onlyFrame(events, config.targetFrame);

// 申込締切カレンダー（締切の1日前に通知）
if (config.deadlineCalendar) {
  const ics = buildDeadlineIcs(config.deadlineCalendar, frameEvents, { now: today });
  await writeFile(join(outDir, `${config.deadlineCalendar.id}.ics`), ics);
  console.log(`${config.deadlineCalendar.id}.ics: ${(ics.match(/BEGIN:VEVENT/g) ?? []).length} 件`);
}

// 申込開始の通知: 前回は申込リンクがなく、今回ついた推しの公演があれば --notify のファイルに書く
{
  const opened = newlyOpened(previous, frameEvents);
  if (opened.length && args.notify && !stateReset) {
    await writeFile(args.notify, openedMessage(opened));
    await writeFile(args.notify.replace(/\.md$/, '') + '.txt', openedPlain(opened));
    console.log(`申込開始: ${opened.length} 公演`);
  }
}

// 申込締切の1日前のプッシュ通知: 締切の24時間前に届くよう ntfy に予約送信する（環境変数 NTFY_TOPIC があるときだけ）。
// 送ったものは ntfy-sent.json に記録して二度は送らない
if (process.env.NTFY_TOPIC) {
  const sentPath = join(outDir, 'ntfy-sent.json');
  let sent = {};
  try {
    sent = JSON.parse(await readFile(sentPath, 'utf8'));
  } catch {}
  for (const r of dueDeadlineReminders(frameEvents, sent, today)) {
    // 日本語は HTTP ヘッダーに入れられないので、ntfy の URL パラメーターで渡す
    const params = new URLSearchParams({ title: r.title, click: r.click });
    const scheduled = r.at && r.at.getTime() - today.getTime() > 60_000;
    if (scheduled) params.set('at', String(Math.floor(r.at.getTime() / 1000)));
    try {
      const res = await fetch(`https://ntfy.sh/${encodeURIComponent(process.env.NTFY_TOPIC)}?${params}`, { method: 'POST', body: r.body });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sent[r.key] = (r.at ?? today).toISOString();
      console.log(`締切通知を${scheduled ? `${r.at.toISOString()} に予約` : '送信'}: ${r.body.split('\n')[0]}`);
    } catch (e) {
      console.warn(`締切通知の送信に失敗: ${e.message}`);
    }
  }
  // 締切を過ぎた記録は消す
  for (const [k, v] of Object.entries(sent)) if (new Date(v).getTime() < today.getTime() - 7 * 86400_000) delete sent[k];
  await writeFile(sentPath, JSON.stringify(sent, null, 2) + '\n');
}

// 公式ニュースの「会えるイベント」の記事: 初めて見た記事だけ ntfy で知らせる。news-seen.json に記録する（初回は記録するだけ）
if (articleUrls.size) {
  const seenPath = join(outDir, 'news-seen.json');
  let seenLinks = null;
  try {
    seenLinks = JSON.parse(await readFile(seenPath, 'utf8'));
  } catch {}
  const done = [...articleUrls];
  if (seenLinks && process.env.NTFY_TOPIC) {
    for (const c of newsCandidates.filter((x) => !seenLinks.includes(x.link))) {
      const params = new URLSearchParams({ title: c.added ? '📅 推しメンの握手会・イベント（カレンダーに追加）' : '📰 推しメンの会えるイベント', click: c.link });
      try {
        const res = await fetch(`https://ntfy.sh/${encodeURIComponent(process.env.NTFY_TOPIC)}?${params}`, { method: 'POST', body: `${c.title}（${c.members.join('・')}）` });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        console.log(`ニュースのイベントを通知: ${c.title}`);
      } catch (e) {
        console.warn(`ニュースのイベントの通知に失敗: ${e.message}`);
        done.splice(done.indexOf(c.link), 1); // 次の実行でもう一度送る
      }
    }
  }
  console.log(`ニュースの会えるイベント: ${newsCandidates.map((c) => `${c.title}（${c.members.join('・')}）`).join(' / ') || 'なし'}${seenLinks ? '' : '（初回なので記録だけ）'}`);
  const merged = [...new Set([...done, ...(seenLinks ?? [])])].slice(0, 300);
  await mkdir(outDir, { recursive: true });
  await writeFile(seenPath, JSON.stringify(merged, null, 2) + '\n');
}

// ブログのイベント候補: 初めて見た記事だけ ntfy で知らせる。blog-seen.json に見た記事を記録する（初回は記録するだけで知らせない）
if (blogLinks.length) {
  const seenPath = join(outDir, 'blog-seen.json');
  let seenLinks = null;
  try {
    seenLinks = JSON.parse(await readFile(seenPath, 'utf8'));
  } catch {}
  if (seenLinks && process.env.NTFY_TOPIC) {
    for (const c of blogCandidates.filter((x) => !seenLinks.includes(x.link))) {
      const params = new URLSearchParams({ title: '📰 推しメンのイベント候補', click: c.link });
      try {
        const res = await fetch(`https://ntfy.sh/${encodeURIComponent(process.env.NTFY_TOPIC)}?${params}`, { method: 'POST', body: `${c.title}（${c.members.join('・')}）` });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        console.log(`イベント候補を通知: ${c.title}`);
      } catch (e) {
        console.warn(`イベント候補の通知に失敗: ${e.message}`);
        blogLinks.splice(blogLinks.indexOf(c.link), 1); // 次の実行でもう一度送る
      }
    }
  }
  if (!seenLinks) console.log(`ブログ: 初回なので記事 ${blogLinks.length} 件を記録だけします（イベント候補: ${blogCandidates.map((c) => c.title).join(' / ') || 'なし'}）`);
  const merged = [...new Set([...blogLinks, ...(seenLinks ?? [])])].slice(0, 300);
  await mkdir(outDir, { recursive: true });
  await writeFile(seenPath, JSON.stringify(merged, null, 2) + '\n');
}

// SNS告知文: 来月以降の月ごと・推しメンごとに sns/YYYY-MM/<名前>.txt と、3人ぶんをまとめた sns/YYYY-MM.txt を作る
{
  const jst = new Date(today.getTime() + 9 * 3600_000);
  const thisMonth = jst.getUTCFullYear() * 12 + jst.getUTCMonth();
  const months = [...new Set(events.filter((s) => s.kind !== 'event' && s.year * 12 + s.month - 1 > thisMonth).map((s) => `${s.year}-${s.month}`))];
  for (const ym of months) {
    const [year, month] = ym.split('-').map(Number);
    const dir = join(outDir, 'sns', `${year}-${String(month).padStart(2, '0')}`);
    const parts = [];
    for (const m of config.calendars.flatMap((c) => c.members)) {
      const text = buildAnnouncement(m.name, events, year, month, m.snsEmoji ?? '');
      if (!text) continue;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${m.name}.txt`), text);
      parts.push(`■${m.name}\n\n${text}`);
    }
    if (parts.length) {
      await writeFile(`${dir}.txt`, parts.join('\n'));
      console.log(`SNS告知文 ${year}/${month}: ${parts.length} 人`);
    }
  }
}

// 申込ランチャー（Windows）が読む一覧: 今日以降の公演。launcherExclude の公演、女性限定公演、
// 申込受付が終わった公演（座席もロビー観覧も締切を過ぎたもの）は除く。座席が締め切られロビー観覧だけ受付中なら【ロビー観覧のみ】を付ける
const todayKey = Number(today.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).replace(/-/g, ''));
const pad = (n) => String(n).padStart(2, '0');
const toLinks = (list) => list
  .filter((s) => s.year * 10000 + s.month * 100 + s.day >= todayKey)
  .filter((s) => s.kind !== 'event' && !(config.launcherExclude ?? []).includes(s.title))
  .filter((s) => !s.tag?.includes('女性限定'))
  .map((s) => ({ ...s, lobbyOnly: applicationClosed(s, today, config.generalDeadline) }))
  .filter((s) => !s.lobbyOnly || lobbyOpen(s, today, config.lobbyDeadline ?? { daysBefore: 3, hour: 16 }))
  .sort((a, b) => showKey(a).localeCompare(showKey(b)))
  .map((s) => ({
    date: `${s.year}-${pad(s.month)}-${pad(s.day)}`,
    time: s.hour == null ? null : `${pad(s.hour)}:${pad(s.minute)}`,
    // 生誕祭・女性限定公演は公演名の後ろに【】で付ける
    title: `${s.title}${s.tag ? `【${s.tag}】` : ''}${s.lobbyOnly ? '【ロビー観覧のみ】' : ''}`,
    members: s.members,
    url: s.applyUrl,
  }));
const links = toLinks(events);
await writeFile(join(outDir, 'links.json'), JSON.stringify(links, null, 2) + '\n');
console.log(`links.json: ${links.length} 件（URLあり ${links.filter((l) => l.url).length} 件）`);

// 申込ランチャーの「全公演」用: 推しメンが出ていない公演も含めた一覧（links-all.json）。members は出演する推しメンだけ（いなければ空）
{
  const everyone = [...new Set(casts.flatMap((c) => c.names))].map((name) => ({ name }));
  const all = new Map(buildShows(casts, schedule, everyone).shows.map((s) => [showKey(s), s]));
  for (const s of all.values()) {
    s.members = allMembers
      .filter((m) => [m.name, ...(m.aliases ?? [])].some((n) => s.members.includes(n)))
      .map((m) => m.name);
  }
  // 推しメンが出る公演は、前回までに読めた申込リンク・締切を持つ events の方を使う
  for (const s of events) if (s.kind !== 'event') all.set(showKey(s), s);
  const linksAll = toLinks([...all.values()]);
  await writeFile(join(outDir, 'links-all.json'), JSON.stringify(linksAll, null, 2) + '\n');
  console.log(`links-all.json: ${linksAll.length} 件（URLあり ${linksAll.filter((l) => l.url).length} 件）`);
}
if (fetchedPages === 0) {
  console.error('公式サイトから1ページも取得できませんでした（前回の予定をそのまま残しています）');
  process.exitCode = 1;
}
