// AKB48劇場の公演情報を公式サイトのHTMLから取り出し、推しメンごとのiCalendar(.ics)を作る。
//
// 公式サイトで読める情報は3種類:
//  - トップページの「劇場スケジュール」一覧 … 日付・開演時刻・公演名
//      ページの後ろの方に、一覧と同じ順番で各公演の詳細（出演メンバー）が日付なしで並んでいる
//  - 「AKB48劇場 公演スケジュール更新のお知らせ」 … 1か月分の日付・公演名・開演時刻・出演メンバー
//      例) 11/1(日) 「ＲＥＳＥＴ」公演 13:00開演/17:30開演
//          【出演メンバー】
//          太田有紀・工藤華純・…
//  - 「10月26日 「ＲＥＳＥＴ」公演のご案内」 … 1公演ぶんの最新の出演メンバー（開演時刻がないこともある）
// 出演メンバーは トップページ（劇場の最新データ）＞「ご案内」＞「スケジュール更新」の順に優先し、
// 開演時刻が書かれていなければ一覧から補う。

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ' };

export function htmlToLines(html) {
  const text = html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    // チケットセンター（ZAIKO）へのリンクは、リンク先を「⟨URL⟩」として本文に残す
    .replace(/<a\b[^>]*href=["']([^"']*zaiko\.io[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ⟨$1⟩')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|li|ul|ol|tr|td|th|dt|dd|dl|h[1-6]|section|article|table|time)\b[^>]*>/gi, '\n')
    // 文字の途中で区切られる飾りのタグ（ブログの「17</span><span>:30開演」など）は詰める
    .replace(/<\/?(span|font|b|strong|em|i|u)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(code);
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
  return text
    .split('\n')
    .map((l) => normalizeWidth(l).replace(/[ \t　]+/g, ' ').trim())
    .filter(Boolean);
}

// 全角英数字・記号（「ＲＥＳＥＴ」「１８：３０」「～」など）を半角に寄せる
export function normalizeWidth(s) {
  return s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

// 年が書かれていない日付は、基準日に一番近くなる年を選ぶ（12月に翌1月の予定が出ても大丈夫なように）
export function resolveYear(month, day, today) {
  const base = today.getUTCFullYear();
  let best = null;
  for (const y of [base - 1, base, base + 1]) {
    const diff = Math.abs(Date.UTC(y, month - 1, day) - today.getTime());
    if (!best || diff < best.diff) best = { y, diff };
  }
  return best.y;
}

const weekdayOf = (y, m, d) => '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];

function parseTimes(s) {
  return [...s.matchAll(/(\d{1,2}):(\d{2})/g)].map((m) => ({ hour: Number(m[1]), minute: Number(m[2]) }));
}

// 「「ＲＥＳＥＴ」公演 初日」→「「RESET」公演」のように、照合用の公演名にそろえる
export function normalizeTitle(s) {
  const m = s.match(/「[^」]+」公演/);
  return (m ? m[0] : s).replace(/\s+/g, ' ').trim();
}

// 「2026 年 10 月 31 日 土 17:30~」。メンテナンス明けから曜日と時刻の間の空白がない（「土17:30~」）
const SCHEDULE_RE = /^(20\d{2}) ?年 ?(\d{1,2}) ?月 ?(\d{1,2}) ?日 ?\S*? ?(\d{1,2}):(\d{2}) ?[~～]$/;
const MONTHLY_RE = /^(\d{1,2})\/(\d{1,2}) ?\(.\) ?(.+?) ((?:\d{1,2}:\d{2}開演 ?\/? ?)+)$/;
const SINGLE_DATE_RE = /^(20\d{2})年(\d{1,2})月(\d{1,2})日 ?\((.)(?:・[^)]*)?\)$/; // 「(火・祝)」も
// 周年記念公演などOGも出る公演は「【出演メンバー・OG】」と書かれる
const CAST_HEAD_RE = /^【(?:(\d{1,2}:\d{2})公演 ?)?出演メンバー(?:・OG)?】$/;

// 公演ごとの申込ページへのリンク（htmlToLines が残した ⟨URL⟩）。チケットセンターのトップへのリンクは除く
const APPLY_LINK_RE = /⟨(https:\/\/akb48\.zaiko\.io\/(?:[a-z]{2}\/)?e\/[^⟩\s]+)⟩/;

// 「【(1)～(3)枠の販売スケジュール】」の次の「＜受付期間＞2026年10月18日(日)16:00まで」を締切として読む。
// ロビー観覧チケットの締切は lobby: true を付けて返し、座席の締切（deadlines）とは別に持つ
const SALE_LABEL_RE = /^【(.+)の販売スケジュール】$/;
const DEADLINE_RE = /^[<＜]受付期間[>＞]\s*(20\d{2})年(\d{1,2})月(\d{1,2})日\s*\(.\)\s*(\d{1,2}):(\d{2})まで/;
function readDeadline(line, label) {
  const m = line.match(DEADLINE_RE);
  if (!m || !label) return null;
  return {
    label: label.replace(/[~～]/g, '〜'),
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Number(m[4]), minute: Number(m[5]),
    ...(/ロビー/.test(label) ? { lobby: true } : {}),
  };
}

// 公演名の下に書かれる「坂川陽香 生誕祭」「女性限定公演」などの但し書き（tag。現場の予定の note とは別）。
// 「17:30公演；女性限定公演」のように時刻が付いていたら、その回だけのもの
const NOTE_RE = /生誕祭|女性限定/;
function readNote(line) {
  if (/^[【※(]/.test(line) || !NOTE_RE.test(line)) return null;
  const m = line.match(/^(\d{1,2}):(\d{2})公演\s*[;；:：、]\s*(.+)$/);
  return m ? { hour: Number(m[1]), minute: Number(m[2]), text: m[3].trim() } : { hour: null, minute: null, text: line.trim() };
}
const noteFor = (notes, t) => notes.find((n) => n.hour == null || (n.hour === t.hour && n.minute === t.minute))?.text ?? null;

// 「各公演、応募締め切りは、会員枠が各公演日の7日前の16時、一般枠が5日前の16時となります。」
// 会員枠は (1)〜(3)枠（100発98中権利・柱の会会員枠・映像倉庫会員枠）、一般枠は (4)〜(6)枠として扱う
const RELATIVE_DEADLINE_RE = /会員枠が各公演日の\d+日前/;
function readRelativeDeadlines(line) {
  const out = [];
  const member = line.match(/会員枠が各公演日の(\d+)日前の(\d{1,2})時/);
  const general = line.match(/一般枠が(?:各公演日の)?(\d+)日前の(\d{1,2})時/);
  if (member) out.push({ label: '(1)〜(3)枠', days: Number(member[1]), hour: Number(member[2]) });
  if (general) out.push({ label: '(4)〜(6)枠', days: Number(general[1]), hour: Number(general[2]) });
  return out;
}

const SCHEDULE_DAY_RE = /^(20\d{2}) ?年 ?(\d{1,2}) ?月 ?(\d{1,2}) ?日 ?\S*?(?: ?(\d{1,2}):(\d{2}) ?[~～])?$/;

/**
 * トップページの出演メンバー。
 * 劇場スケジュール一覧（休館日も含む）と、その後ろに日付なしで並ぶ詳細を順番に対応させる。
 * 申込が始まっている公演は、詳細に書かれた申込ページのリンク（applyUrl）も返す。
 * 公演名・開演時刻・休館日が1つでも食い違ったら、対応がずれているので何も返さない。
 */
export function extractTopCasts(lines, { sourceUrl = '' } = {}) {
  const entries = [];
  let last = -1;
  lines.forEach((line, i) => {
    const m = line.match(SCHEDULE_DAY_RE);
    if (!m || !lines[i + 1]) return;
    entries.push({
      year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
      hour: m[4] ? Number(m[4]) : null, minute: m[5] ? Number(m[5]) : null,
      title: m[4] ? normalizeTitle(lines[i + 1]) : null, // 時刻がない日は休館日
    });
    last = i + 1;
  });
  const details = [];
  for (let i = last + 1; i < lines.length; i++) {
    const l = lines[i];
    const t = l.match(/^(\d{1,2}):(\d{2})開演$/);
    if (details.length && l.startsWith('【')) details.at(-1).header = false;
    let n;
    if (t && /公演|イベント/.test(lines[i - 1])) {
      details.push({ title: normalizeTitle(lines[i - 1]), hour: Number(t[1]), minute: Number(t[2]), names: [], applyUrl: null, deadlines: [], lobby: null, label: null, notes: [], header: true });
    } else if (details.length && details.at(-1).header && (n = readNote(l))) {
      details.at(-1).notes.push(n);
    } else if (l === '休館日') {
      details.push({ title: null, names: [], applyUrl: null, deadlines: [], label: null });
    } else if (l === '【出演メンバー】' && details.length && !details.at(-1).names.length) {
      details.at(-1).names = readMembers(lines, i + 1);
    } else if (APPLY_LINK_RE.test(l) && details.length && !details.at(-1).applyUrl) {
      // 申込が始まった公演には「★お申し込みはコチラ」などのリンクが付く
      details.at(-1).applyUrl = l.match(APPLY_LINK_RE)[1];
    } else if (details.length && SALE_LABEL_RE.test(l)) {
      details.at(-1).label = l.match(SALE_LABEL_RE)[1];
    } else if (details.length && DEADLINE_RE.test(l)) {
      const d = readDeadline(l, details.at(-1).label);
      if (d?.lobby) details.at(-1).lobby = d;
      else if (d) details.at(-1).deadlines.push(d);
    }
  }
  if (!entries.length || entries.length !== details.length) return [];
  const same = entries.every((e, i) => {
    const d = details[i];
    return e.title === null ? d.title === null : e.title === d.title && e.hour === d.hour && e.minute === d.minute;
  });
  if (!same) return [];
  return entries
    .map((e, i) => ({ ...e, names: details[i].names, applyUrl: details[i].applyUrl, deadlines: details[i].deadlines, lobby: details[i].lobby ?? null, tag: noteFor(details[i].notes ?? [], e), kind: 'top', sourceUrl }))
    .filter((c) => c.title !== null && c.names.length);
}

/** トップページの劇場スケジュール一覧: 日付・時刻・公演名 */
export function extractSchedule(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(SCHEDULE_RE);
    if (!m || !lines[i + 1]) return;
    out.push({
      year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
      hour: Number(m[4]), minute: Number(m[5]),
      title: normalizeTitle(lines[i + 1]),
    });
  });
  return out;
}

// 【出演メンバー】の次の行から、メンバーの並び（「・」区切り）を読む
function readMembers(lines, start) {
  const names = [];
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (/^[【※]/.test(l) || MONTHLY_RE.test(l) || SINGLE_DATE_RE.test(l) || !l.includes('・') && names.length) break;
    names.push(...l.split('・').map((n) => n.trim()).filter(Boolean));
    if (!l.includes('・')) break;
  }
  return names;
}

/**
 * お知らせ記事から出演メンバーを読む。
 * 返り値は1公演（1開演時刻）ごと。開演時刻が分からないものは hour: null。
 */
export function extractCasts(lines, { today = new Date(), sourceUrl = '' } = {}) {
  const out = [];
  let cur = null; // { year, month, day, title, times, kind }
  let relative = []; // 公演日から数えた締切（受付開始のお知らせ）
  const push = (times, names) => {
    for (const t of times.length ? times : [{ hour: null, minute: null }]) {
      const cast = { year: cur.year, month: cur.month, day: cur.day, title: cur.title, ...t, names, applyUrl: null, deadlines: cur.deadlines, lobby: cur.lobby, tag: noteFor(cur.notes, t), kind: cur.kind, sourceUrl };
      out.push(cast);
      cur.casts.push(cast);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (cur && line.startsWith('【')) cur.header = false;
    if (RELATIVE_DEADLINE_RE.test(line)) {
      // 「受付開始のお知らせ」: 公演ごとの締切は書かれず、「会員枠が各公演日の7日前の16時、一般枠が5日前の16時」とだけある
      relative = readRelativeDeadlines(line);
    } else if ((m = line.match(MONTHLY_RE))) {
      const month = Number(m[1]);
      const day = Number(m[2]);
      const year = resolveYear(month, day, today);
      const deadlines = relative.map((r) => {
        const d = new Date(Date.UTC(year, month - 1, day - r.days));
        return { label: r.label, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: r.hour, minute: 0 };
      });
      cur = { year, month, day, title: normalizeTitle(m[3]), times: parseTimes(m[4]), kind: 'monthly', casts: [], deadlines, lobby: {}, label: null, notes: [], header: true };
    } else if ((m = line.match(SINGLE_DATE_RE)) && lines[i + 1]) {
      const next = lines[i + 1];
      const year = Number(m[1]);
      let [month, day] = [Number(m[2]), Number(m[3])];
      // 公式の記事には日付の書き間違いがある（例: 10月27日の公演の記事に「2026年10月28日(火)」、
      // 10月29日の公演の記事に「2026年10月15日(木)」）。記事の見出しや本文にある「10月29日」と合わないとき、
      // または曜日が日付と合わないときは、見出しや本文の日付のうち曜日が合うものを使う
      const mentioned = lines
        .slice(0, i)
        .flatMap((l) => [...l.matchAll(/(\d{1,2})月(\d{1,2})日/g)])
        .map((x) => [Number(x[1]), Number(x[2])]);
      const agrees = !mentioned.length || mentioned.some(([mo, d]) => mo === month && d === day);
      if (!agrees || weekdayOf(year, month, day) !== m[4]) {
        const fixed = mentioned.find(([mo, d]) => weekdayOf(year, mo, d) === m[4]);
        if (!fixed) {
          cur = null;
          continue;
        }
        [month, day] = fixed;
      }
      cur = {
        year, month, day,
        title: normalizeTitle(next.replace(/\d{1,2}:\d{2}.*$/, '')),
        times: parseTimes(next), kind: 'single', casts: [], deadlines: [], lobby: {}, label: null, notes: [], header: true,
      };
      i++;
    } else if (cur?.header && !cur.times.length && (m = line.match(/^(?:<\d+回目>\s*)?(\d{1,2}):(\d{2})開演$/))) {
      // 開演時刻が公演名の行になく「<1回目> 13:00開演」のように別の行にある記事（ブログなど）
      cur.pendingTimes = [...(cur.pendingTimes ?? []), { hour: Number(m[1]), minute: Number(m[2]) }];
    } else if (cur?.header && (m = readNote(line))) {
      cur.notes.push(m);
    } else if (cur && (m = line.match(CAST_HEAD_RE))) {
      const names = readMembers(lines, i + 1);
      if (!names.length) continue;
      if (m[1]) {
        // 【14:00公演 出演メンバー】のように、時刻ごとにメンバーが違う場合
        push(parseTimes(m[1]), names);
      } else {
        push(cur.times.length ? cur.times : cur.pendingTimes ?? [], names);
      }
    } else if (cur && SALE_LABEL_RE.test(line)) {
      cur.label = line.match(SALE_LABEL_RE)[1];
    } else if (cur && DEADLINE_RE.test(line)) {
      // 締切はその日の公演（昼夜とも）に共通。cur.deadlines は cast と同じ配列なので、後から読んだ分も反映される
      const d = readDeadline(line, cur.label);
      if (d?.lobby) {
        Object.assign(cur.lobby, d); // cast と同じオブジェクトなので、後から読んだ分も反映される
      } else if (d) cur.deadlines.push(d);
    } else if (cur && APPLY_LINK_RE.test(line)) {
      // 申込ページへのリンクは、まだリンクのない公演に書かれた順に付ける
      const cast = cur.casts.find((c) => !c.applyUrl);
      if (cast) cast.applyUrl = line.match(APPLY_LINK_RE)[1];
    } else if (/^\d{1,2}\/\d{1,2} ?\(.\)/.test(line)) {
      cur = null; // 休館日など
    }
  }
  return out;
}

const dateKey = (s) => `${s.year}-${s.month}-${s.day}`;
export const performanceKey = (s) => `${dateKey(s)}|${s.title}`;
const compact = (s) => s.replace(/[\s　]/g, '');

/**
 * 出演情報と一覧を突き合わせて公演の一覧を作る。
 * 同じ日・同じ公演の情報が複数あれば トップページ(top)＞「ご案内」(single)＞「スケジュール更新」(monthly) の順に優先する。
 * 返り値: { shows: 推しメンが出る公演, covered: 出演情報が見つかった「日付|公演名」 }
 */
export function buildShows(casts, schedule, members) {
  // 申込ページのリンクは、どの記事に書かれていたものでも使う（日付・公演名・開演時刻で対応させる）
  const timeKey = (s) => `${performanceKey(s)}|${s.hour}:${s.minute}`;
  const urls = new Map(casts.filter((c) => c.applyUrl && c.hour != null).map((c) => [timeKey(c), c.applyUrl]));
  // 申込締切は日付・公演名ごと（昼夜の公演で共通）
  const deadlines = new Map();
  for (const c of casts) if (c.deadlines?.length && !deadlines.has(performanceKey(c))) deadlines.set(performanceKey(c), c.deadlines);
  const lobbies = new Map();
  for (const c of casts) if (c.lobby?.year && !lobbies.has(performanceKey(c))) lobbies.set(performanceKey(c), c.lobby);
  // 生誕祭・女性限定公演などの但し書きも、どの記事に書かれていたものでも使う
  const tags = new Map(casts.filter((c) => c.tag && c.hour != null).map((c) => [timeKey(c), c.tag]));
  const groups = new Map();
  for (const c of casts) {
    const key = performanceKey(c);
    const g = groups.get(key) ?? { top: [], single: [], monthly: [] };
    g[c.kind].push(c);
    groups.set(key, g);
  }
  const shows = [];
  for (const g of groups.values()) {
    for (const c of [g.top, g.single, g.monthly].find((list) => list.length)) {
      // 「AKB48 全メンバー」「全員出演」のような書き方は、推しメン全員が出るものとして扱う
      const everyone = c.names.some((x) => /全メンバー|全員/.test(x));
      const hits = members
        .filter((m) => everyone || [m.name, ...(m.aliases ?? [])].some((n) => c.names.some((x) => compact(x) === compact(n))))
        .map((m) => m.name);
      if (!hits.length) continue;
      const times = c.hour != null
        ? [{ hour: c.hour, minute: c.minute }]
        : schedule.filter((s) => performanceKey(s) === performanceKey(c)).map(({ hour, minute }) => ({ hour, minute }));
      for (const t of times.length ? times : [{ hour: null, minute: null }]) {
        const show = { year: c.year, month: c.month, day: c.day, ...t, title: c.title, members: hits, cast: c.names, sourceUrl: c.sourceUrl };
        shows.push({ ...show, applyUrl: urls.get(timeKey(show)) ?? null, deadlines: deadlines.get(performanceKey(show)) ?? [], lobby: lobbies.get(performanceKey(show)) ?? null, tag: tags.get(timeKey(show)) ?? c.tag ?? null });
      }
    }
  }
  return { shows: mergeShows(shows), covered: new Set(groups.keys()) };
}

export function showKey(s) {
  const pad = (n) => String(n).padStart(2, '0');
  const time = s.hour == null ? 'xxxx' : `${pad(s.hour)}${pad(s.minute)}`;
  return `${s.year}${pad(s.month)}${pad(s.day)}-${time}-${s.title}`;
}

/** 同じ公演（同じ開演時刻）が重なったら1つにまとめる */
export function mergeShows(list) {
  const map = new Map();
  for (const s of list) {
    const key = showKey(s);
    const prev = map.get(key);
    if (!prev) map.set(key, { ...s, members: [...new Set(s.members)] });
    else {
      prev.members = [...new Set([...prev.members, ...s.members])];
      prev.applyUrl ??= s.applyUrl;
      prev.tag ??= s.tag;
      prev.cast ??= s.cast;
      if (!prev.deadlines?.length) prev.deadlines = s.deadlines;
      prev.lobby ??= s.lobby;
    }
  }
  return [...map.values()].sort((a, b) => showKey(a).localeCompare(showKey(b)));
}

// ---- 全公演カレンダー（推しメンで絞らない）----
// 公演名の表記ゆれ（「「16期生デビュー10周年公演」公演」と「16期生デビュー10周年公演」など）をそろえた照合用の名前
export const looseTitle = (t) => t.replace(/[「」\s　]/g, '').replace(/(?:公演)+$/, '');
export const loosePerformanceKey = (s) => `${dateKey(s)}|${looseTitle(s.title)}`;
// 予定の UID に使うキー。showKey の公演名だけを表記ゆれのない形にする（出典が変わっても同じ予定のままにするため）
export const allShowKey = (s) => showKey({ ...s, title: looseTitle(s.title) });

// 劇場公演とみなす公演名（劇場スケジュール一覧にあるものは名前に関係なく劇場公演）。握手会などは入れない
const THEATER_TITLE_RE = /公演|劇場|柱の会限定/;
const NOT_THEATER_RE = /握手|お話し会|写真会|撮影会|サイン会|お見送り|ハイタッチ|ミーグリ/;
// 【出演メンバー】の次に「後日発表」などとだけ書かれていたら未発表として扱う
const UNANNOUNCED_RE = /未定|未発表|後日|近日/;
// 出演メンバーの出典の新しさ: トップページ（劇場の最新データ）＞「ご案内」＞「スケジュール更新」
const CAST_RANK = { top: 3, single: 2, monthly: 1 };

/**
 * 公式から読めた劇場公演を、推しメンに関係なく全部返す。
 * 出演メンバーが読めた公演は cast に公式の並び順で全員を入れ、一覧（schedule）にしかない公演は memberUnknown: true で返す。
 * 返り値: { shows, covered: 今回公式で見つかった「日付|公演名（表記ゆれをそろえたもの）」 }
 */
export function buildAllShows(casts, schedule) {
  const inSchedule = new Set(schedule.map(loosePerformanceKey));
  const theater = casts.filter((c) => inSchedule.has(loosePerformanceKey(c)) || (THEATER_TITLE_RE.test(c.title) && !NOT_THEATER_RE.test(c.title)));
  const timeKey = (s) => `${loosePerformanceKey(s)}|${s.hour}:${s.minute}`;
  const urls = new Map(theater.filter((c) => c.applyUrl && c.hour != null).map((c) => [timeKey(c), c.applyUrl]));
  const tags = new Map(theater.filter((c) => c.tag && c.hour != null).map((c) => [timeKey(c), c.tag]));
  const groups = new Map();
  for (const c of theater) {
    const key = loosePerformanceKey(c);
    const g = groups.get(key) ?? { top: [], single: [], monthly: [] };
    g[c.kind].push(c);
    groups.set(key, g);
  }
  const shows = [];
  for (const [key, g] of groups) {
    for (const c of [g.top, g.single, g.monthly].find((list) => list.length)) {
      const unknown = !c.names.length || c.names.every((n) => UNANNOUNCED_RE.test(n));
      const times = c.hour != null
        ? [{ hour: c.hour, minute: c.minute }]
        : schedule.filter((s) => loosePerformanceKey(s) === key).map(({ hour, minute }) => ({ hour, minute }));
      for (const t of times.length ? times : [{ hour: null, minute: null }]) {
        const show = { year: c.year, month: c.month, day: c.day, ...t, title: c.title, members: [], cast: unknown ? [] : c.names, memberUnknown: unknown, castRank: unknown ? 0 : CAST_RANK[c.kind] ?? 0, sourceUrl: c.sourceUrl || null };
        shows.push({ ...show, applyUrl: urls.get(timeKey(show)) ?? null, tag: tags.get(timeKey(show)) ?? c.tag ?? null });
      }
    }
  }
  for (const s of schedule) {
    if (groups.has(loosePerformanceKey(s))) continue;
    // 「公演内容未定」の回は開演時刻が 00:00 と書かれるので、終日の予定にする
    const noTime = s.hour === 0 && s.minute === 0;
    shows.push({ year: s.year, month: s.month, day: s.day, hour: noTime ? null : s.hour, minute: noTime ? null : s.minute, title: s.title, members: [], cast: [], memberUnknown: true, castRank: 0, sourceUrl: s.sourceUrl || null, applyUrl: null, tag: null });
  }
  // 劇場スケジュール一覧に載っている日は、その日の公演が全部載っているので、日付ごと今回の内容で置き換える
  // （「公演内容未定」から公演名が決まった回、中止になった回などの古い記録を残さないため）
  const days = schedule.map((s) => `day:${dateKey(s)}`);
  return { shows: mergeAllShows(shows), covered: new Set([...groups.keys(), ...inSchedule, ...days]) };
}

// 「<2回目> 17:30開演 女性限定公演」のように開演時刻つきで読めてしまった但し書きは、その時刻の回にだけ付ける
function tagForShow(s) {
  const m = s.tag?.match(/^(?:<\d+回目>\s*)?(\d{1,2}):(\d{2})(?:開演|公演)\s*[;；:：、]?\s*(.+)$/);
  if (!m) return s.tag ?? null;
  return Number(m[1]) === s.hour && Number(m[2]) === s.minute ? m[3].trim() : null;
}

function mergeAllShows(list) {
  const map = new Map();
  for (const raw of list) {
    const s = { ...raw, tag: tagForShow(raw) };
    const key = allShowKey(s);
    const prev = map.get(key);
    if (!prev) map.set(key, { ...s });
    else {
      prev.applyUrl ??= s.applyUrl;
      prev.tag ??= s.tag;
    }
  }
  return [...map.values()].sort((a, b) => allShowKey(a).localeCompare(allShowKey(b)));
}

/**
 * 前回までの記録（all-shows.json）と今回読めた公演を合わせる。
 * 今回公式で見つかった公演（covered）は今回の内容で置き換え、見つからなかった公演（公式から消えた過去の公演など）は前回のまま残す。
 * 今回の出演メンバーの出典が前回より古い（例: 終わった公演がトップページから消え、前月の「スケジュール更新」にだけ残っている）ときや、
 * 今回は申込リンク・生誕祭などが読めなかったときは、前回の分を使う。
 * fallback（推しメンのカレンダーの記録 events.json の公演）は、出演メンバーが分からない公演の出演メンバーを補うためだけに読む
 */
export function updateAllShows(previous, current, covered, fallback = []) {
  const before = new Map(previous.map((s) => [allShowKey(s), s]));
  const casts = new Map(fallback.filter((s) => s.kind !== 'event' && s.cast?.length).map((s) => [allShowKey(s), s]));
  const now = current.map((s) => {
    const p = before.get(allShowKey(s));
    const out = { ...s, applyUrl: s.applyUrl ?? p?.applyUrl ?? null, tag: s.tag ?? p?.tag ?? null };
    if (p && (p.castRank ?? 0) > (s.castRank ?? 0)) Object.assign(out, { cast: p.cast, memberUnknown: p.memberUnknown, castRank: p.castRank, sourceUrl: p.sourceUrl });
    const f = casts.get(allShowKey(s));
    if (out.memberUnknown && f) Object.assign(out, { cast: f.cast, memberUnknown: false, castRank: 0.5, sourceUrl: f.sourceUrl ?? out.sourceUrl, applyUrl: out.applyUrl ?? f.applyUrl ?? null, tag: out.tag ?? f.tag ?? null });
    return out;
  });
  const kept = previous.filter((s) => !covered.has(loosePerformanceKey(s)) && !covered.has(`day:${dateKey(s)}`));
  return mergeAllShows([...kept, ...now]);
}

// ---- SNS告知文 ----
// 例)
//   11月出演公演🧤🤍
//
//   「ここからだ」
//   3日㈫ 13:00／17:30
//
//   ○柱の会限定イベント
//   15日㈰ 14:00
const ENCLOSED_WEEKDAYS = ['㈰', '㈪', '㈫', '㈬', '㈭', '㈮', '㈯'];

/**
 * 1人ぶん・1か月ぶんの出演告知文を作る。shows は劇場の公演（kind が 'event' でないもの）。
 * 「」の付く公演は初めて出る日の順に、それ以外（柱の会限定イベントなど）は「○」を付けて後ろに並べる。
 */
export function buildAnnouncement(name, shows, year, month, emoji = '') {
  const pad = (n) => String(n).padStart(2, '0');
  const mine = shows
    .filter((s) => s.kind !== 'event' && s.year === year && s.month === month && s.members.includes(name))
    .sort((a, b) => a.day - b.day || (a.hour ?? 0) - (b.hour ?? 0) || (a.minute ?? 0) - (b.minute ?? 0));
  if (!mine.length) return null;
  const groups = new Map();
  for (const s of mine) {
    const m = s.title.match(/^「(.+)」公演$/);
    const key = m ? `「${m[1]}」` : `○${s.title}`;
    if (!groups.has(key)) groups.set(key, new Map());
    const days = groups.get(key);
    if (!days.has(s.day)) days.set(s.day, []);
    if (s.hour != null) days.get(s.day).push(`${s.hour}:${pad(s.minute)}`);
  }
  const keys = [...groups.keys()].sort((a, b) => (a[0] === '○') - (b[0] === '○'));
  const blocks = keys.map((key) => {
    const lines = [...groups.get(key)].map(([day, times]) => {
      const wd = ENCLOSED_WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
      return `${day}日${wd}${times.length ? ` ${times.join('／')}` : ''}`;
    });
    return [key, ...lines].join('\n');
  });
  return [`${month}月出演公演${emoji}`, ...blocks].join('\n\n') + '\n';
}

// ---- 公式スケジュール（握手会・ライブ・イベントなど）----
// 公式サイトの「スケジュール」ページが読んでいるデータ（/public/api/schedule/calendar/）。
// 1件ごとに日時・カテゴリ・出演メンバーID・本文がある。parent_category は
// 1=劇場公演（別に読む） 2=メディア（テレビ・ラジオ・雑誌など） 3=イベント・ライブ 7=握手会・写真会。

const ONLINE_RE = /オンライン|配信|リモート/;
const PUBLIC_RECORDING_RE = /公開(?:収録|録音|生放送|放送)|観覧/;
const VENUE_RE = /【会場】|会場[＞>:：]/;

function bodyText(body) {
  return htmlToLines(body.replace(/\\\//g, '/')).join('\n');
}

// 本文から詳細ページのURLを選ぶ（＜詳細＞ ＞ 【公式サイト】 ＞ 最初のURL）
function pickDetailUrl(text) {
  const urls = (label) => text.match(new RegExp(`${label}[^\\n]*\\n?\\s*(https?:\\/\\/[^\\s⟨⟩]+)`));
  const any = text.match(/https?:\/\/[^\s⟨⟩]+/);
  return (urls('＜詳細＞') || urls('【公式サイト】') || urls('＜申込ページはこちら＞'))?.[1] ?? any?.[0] ?? null;
}

/**
 * カレンダーに入れる現場かどうか。
 * 握手会・写真会・お話し会（オンラインも含む）、イベント・ライブ（オンライン・配信を除く）、
 * 会場が書かれた予定、テレビ・ラジオの公開収録を入れる。
 */
export function isInPerson(item, text) {
  const pc = String(item.parent_category);
  if (pc === '1' || pc === '999') return false;
  if (pc === '7') return true;
  const title = bodyText(item.title);
  if (ONLINE_RE.test(title)) return false;
  if (pc === '3') return true;
  return PUBLIC_RECORDING_RE.test(`${title}\n${text}`) || (pc !== '2' && VENUE_RE.test(text));
}

/**
 * スケジュールのデータから、推しメンが出る現場を取り出す。
 * members: [{ name, mid }]。出演メンバーが空の予定（グループ全体の出演など）は memberUnknown: true で返す
 */
export function eventsFromApi(json, members) {
  const out = [];
  const days = json?.data?.thismonth;
  if (!days || Array.isArray(days)) return out;
  for (const item of Object.values(days).flat()) {
    const text = bodyText(item.body ?? '');
    if (!isInPerson(item, text)) continue;
    const ids = String(item.member ?? '').split(',').filter(Boolean);
    const hits = members.filter((m) => ids.includes(String(m.mid))).map((m) => m.name);
    if (ids.length && !hits.length) continue;
    const [d, t] = item.date.split(' ');
    const [year, month, day] = d.split('-').map(Number);
    const [hour, minute] = t.split(':').map(Number);
    const [, et] = (item.end_date ?? '').split(' ');
    const [endHour, endMinute] = (et ?? '00:00').split(':').map(Number);
    const allDay = hour === 0 && minute === 0;
    const hasEnd = !allDay && endHour * 60 + endMinute > hour * 60 + minute;
    out.push({
      year, month, day,
      hour: allDay ? null : hour,
      minute: allDay ? null : minute,
      endHour: hasEnd ? endHour : null,
      endMinute: hasEnd ? endMinute : null,
      title: bodyText(item.title).replace(/\s+/g, ' ').trim(),
      members: hits,
      memberUnknown: !ids.length,
      detailUrl: pickDetailUrl(text),
      location: text.match(/(?:【会場】|会場[：:])\s*\n?\s*([^\n]+)/)?.[1]?.trim() ?? null,
      note: text.slice(0, 600),
      kind: 'event',
      sourceUrl: 'https://www.akb48.co.jp/about/schedule',
    });
  }
  return out;
}

// ---- 公式ニュースの握手会・イベント記事 ----
// 例1)  ◆「福岡握手会」 / 開催日:2027年2月28日(日) / 会場:福岡国際会議場 / 参加メンバー:… / 秋山由奈、伊藤百花、…
// 例2)  ■2月27日(土) / ・「グループ握手会」 / 会場:全国4都市(…) / ・参加メンバー / 【仙台会場】 / 岩立沙穂、福岡聖菜、伊藤百花、…
// 推しメンが参加メンバーに書かれている回だけを、終日の予定（kind: 'event'）として返す。
// 参加メンバーが「後日発表」の回は入れない（メンバーが載った記事が出たら入る）
// 例3) サイン会: ■2月14日(日) / 【1部】9:00~10:15 / 伊藤百花、森川優、… / 久保姫菜乃&奥本カイリ、…（「&」はペアでの出演）
//      推しメンが出る部ごとに、時刻付きの予定を1件返す。ペアの相手は note（予定のメモ）に書く。
//      「■1月13日(水)13:00~2月14日(日)…」のような受付期間の日付は開催日とみなさない
const SESSION_RE = /^【(\d+)部】\s*(\d{1,2}):(\d{2})\s*[~〜]\s*(\d{1,2}):(\d{2})$/;
const nameKey = (s) => s.replace(/[\s　]/g, '');

export function extractArticleEvents(lines, { today = new Date(), sourceUrl = '', members = [] } = {}) {
  const start = lines.findIndex((l, i) => /^\d{4}\.\d{2}\.\d{2}$/.test(lines[i + 1] ?? '') && /握手|お話し会|写真会|イベント|お見送り|サイン会/.test(l));
  if (start < 0) return [];
  const articleTitle = lines[start];
  const signing = normalizeWidth(articleTitle).match(/[^\s『』「」【】]*サイン会/)?.[0].replace(/^.*発売記念/, '');
  // 「69thシングル」のような作品名があればタイトルの頭につける（どの握手会か分かるように）
  const release = normalizeWidth(articleTitle).match(/\d+(?:st|nd|rd|th)シングル|\d+(?:st|nd|rd|th)アルバム/)?.[0];
  const out = [];
  let date = null;
  let name = null;
  let venue = null;
  let city = null;
  let session = null; // サイン会の「【1部】9:00~10:15」。次の行から出演者が続く
  const pushSession = () => {
    if (!session) return;
    const { no, text, ...when } = session;
    session = null;
    const hits = [];
    const notes = [];
    const groups = text.split('、').filter(Boolean).map((g) => g.split('&').filter(Boolean));
    for (const mm of members) {
      const names = [mm.name, mm.display, ...(mm.aliases ?? [])].filter(Boolean).map(nameKey);
      for (const group of groups) {
        if (!group.some((n) => names.includes(n))) continue;
        const partners = group.filter((n) => !names.includes(n));
        hits.push(mm.name);
        notes.push(`${mm.name}: ${partners.length ? `ペアの相手 ${partners.join('・')}` : 'ソロ'}`);
      }
    }
    if (!hits.length) return;
    out.push({
      ...when,
      title: `${release ? `${release} ` : ''}${signing} ${no}部`,
      session: no,
      members: [...new Set(hits)],
      memberUnknown: false,
      detailUrl: sourceUrl || null,
      location: venue,
      note: [...notes, articleTitle].join('\n'),
      kind: 'event',
      sourceUrl,
    });
  };
  for (const raw of lines.slice(start + 2)) {
    const line = normalizeWidth(raw).trim();
    if (/^◆イベントに関するお問い合わせ|^SHARE ME|^一覧に戻る/.test(line)) break;
    let m;
    if (session) {
      // 出演者は「、」「&」区切りで何行かに分かれて続く。名前だけの行でなくなったら、その部は終わり
      const names = nameKey(line);
      if ((!session.text || /[、&]/.test(names) || /[、&]$/.test(session.text)) && names.split(/[、&]/).every((n) => /^[^\d:!?。※■◆【】()~]{0,12}$/.test(n))) {
        session.text += (!session.text || /[、&]$/.test(session.text) || /^[、&]/.test(names) ? '' : '、') + names;
        continue;
      }
      pushSession();
    }
    if (signing && /^■/.test(line) && !/^■\s*\d{1,2}月\d{1,2}日\s*(?:\([^)]*\))?$/.test(line)) {
      // 「■■ 対象商品 ■■」などの見出しや受付期間: 開催日の並びは終わり
      [date, name, venue, city] = [null, null, null, null];
    } else if (signing && date && (m = line.match(SESSION_RE))) {
      session = { ...date, hour: Number(m[2]), minute: Number(m[3]), endHour: Number(m[4]), endMinute: Number(m[5]), no: Number(m[1]), text: '' };
    } else if ((m = line.match(/^■\s*(\d{1,2})月(\d{1,2})日/))) {
      const [month, day] = [Number(m[1]), Number(m[2])];
      date = { year: resolveYear(month, day, today), month, day };
      [name, venue, city] = [null, null, null];
    } else if ((m = line.match(/^◆\s*「(.+?)」/))) {
      [date, name, venue, city] = [null, m[1].trim(), null, null];
    } else if ((m = line.match(/^・\s*「(.+?)」/))) {
      [name, venue, city] = [m[1].trim(), null, null];
    } else if ((m = line.match(/^開催日\s*[:：]\s*(?:(\d{4})年)?\s*(\d{1,2})月(\d{1,2})日/))) {
      const [month, day] = [Number(m[2]), Number(m[3])];
      date = { year: m[1] ? Number(m[1]) : resolveYear(month, day, today), month, day };
    } else if ((m = line.match(/^会場\s*[:：]\s*(.+)/))) {
      venue = m[1].trim();
    } else if ((m = line.match(/^【(.+?)会場】$/))) {
      city = m[1].trim();
    } else if (date && name && line.split('、').length >= 3) {
      const listed = new Set(line.split('、').map(nameKey));
      const hits = members.filter((mm) => listed.has(nameKey(mm.name)) || (mm.display && listed.has(nameKey(mm.display)))).map((mm) => mm.name);
      if (!hits.length) continue;
      out.push({
        ...date,
        hour: null, minute: null, endHour: null, endMinute: null,
        title: `${release ? `${release} ` : ''}${city ? `${name}（${city}会場）` : name}`,
        members: hits,
        memberUnknown: false,
        detailUrl: sourceUrl || null,
        location: city ?? venue,
        note: articleTitle,
        kind: 'event',
        sourceUrl,
      });
    }
  }
  pushSession();
  return out;
}

// ---- iCalendar ----

function escapeText(s) {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
}

// RFC 5545: 1行75オクテットまで。UTF-8の文字を途中で切らないよう折り返す
function fold(line) {
  const out = [];
  let buf = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length ? 74 : 75)) {
      out.push(buf);
      buf = '';
      bytes = 0;
    }
    buf += ch;
    bytes += b;
  }
  out.push(buf);
  return out.join('\r\n ');
}

function utcStamp(d) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// 劇場の時刻は日本時間(UTC+9, サマータイムなし)
function jstToUtc(y, mo, d, h, mi) {
  return new Date(Date.UTC(y, mo - 1, d, h - 9, mi));
}

export function buildIcs(calendar, shows, { durationMinutes = 120, location = '', now = new Date() } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//workout-note//akb48-calendar//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calendar.name)}`,
    'X-WR-TIMEZONE:Asia/Tokyo',
    `X-APPLE-CALENDAR-COLOR:${calendar.color}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ];
  for (const s of shows) {
    const uid = `${showKey(s).replace(/[^\w-]/g, '')}-${Buffer.from(s.title).toString('hex').slice(0, 24)}@akb48-calendar`;
    const desc = [
      s.memberUnknown ? '出演メンバー: 未発表' : `推しメン: ${s.members.join('、')}`,
      // 劇場公演は、推しメン以外も含めた出演メンバー全員を公式の並び順で書く
      s.cast?.length ? `出演メンバー: ${s.cast.join('・')}` : '',
      s.applyUrl ? `申込: ${s.applyUrl}` : '',
      s.detailUrl ? `詳細: ${s.detailUrl}` : '',
      s.sourceUrl ? `出典: ${s.sourceUrl}` : '',
      s.note ? `\n${s.note}` : '',
      s.manualNote ? `\n${s.manualNote}` : '',
      '※出演メンバーは変更になる場合があります',
    ]
      .filter(Boolean)
      .join('\n');
    lines.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${utcStamp(now)}`);
    if (s.hour == null) {
      const next = new Date(Date.UTC(s.year, s.month - 1, s.day + 1));
      lines.push(
        `DTSTART;VALUE=DATE:${s.year}${pad(s.month)}${pad(s.day)}`,
        `DTEND;VALUE=DATE:${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}`,
      );
    } else {
      const start = jstToUtc(s.year, s.month, s.day, s.hour, s.minute);
      const end = s.endHour != null
        ? jstToUtc(s.year, s.month, s.day, s.endHour, s.endMinute)
        : new Date(start.getTime() + durationMinutes * 60_000);
      lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end)}`);
    }
    lines.push(
      `SUMMARY:${escapeText(`${s.title}${s.tag ? `【${s.tag}】` : ''}（${s.memberUnknown ? '出演メンバー未発表' : s.members.join('・')}）`)}`,
      `DESCRIPTION:${escapeText(desc)}`,
    );
    const place = s.kind === 'event' ? s.location : location;
    if (place) lines.push(`LOCATION:${escapeText(place)}`);
    const url = s.applyUrl || s.detailUrl || s.sourceUrl;
    if (url) lines.push(`URL:${url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/**
 * 全公演カレンダー。予定名は「「公演名」公演【生誕祭など】」、メモに出演メンバー全員（公式の並び順）・申込URL・出典URL。
 * 場所と長さは推しメンのカレンダーと同じ
 */
export function buildAllShowsIcs(calendar, shows, { durationMinutes = 120, location = '', now = new Date() } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//workout-note//akb48-calendar//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calendar.name)}`,
    'X-WR-TIMEZONE:Asia/Tokyo',
    `X-APPLE-CALENDAR-COLOR:${calendar.color}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ];
  for (const s of shows) {
    const key = allShowKey(s);
    const uid = `all-${key.replace(/[^\w-]/g, '')}-${Buffer.from(key).toString('hex').slice(0, 32)}@akb48-calendar`;
    const desc = [
      s.memberUnknown || !s.cast?.length ? '出演メンバー未発表' : `出演メンバー: ${s.cast.join('・')}`,
      s.applyUrl ? `申込: ${s.applyUrl}` : '',
      s.sourceUrl ? `出典: ${s.sourceUrl}` : '',
      '※出演メンバーは変更になる場合があります',
    ]
      .filter(Boolean)
      .join('\n');
    lines.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${utcStamp(now)}`);
    if (s.hour == null) {
      const next = new Date(Date.UTC(s.year, s.month - 1, s.day + 1));
      lines.push(
        `DTSTART;VALUE=DATE:${s.year}${pad(s.month)}${pad(s.day)}`,
        `DTEND;VALUE=DATE:${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}`,
      );
    } else {
      const start = jstToUtc(s.year, s.month, s.day, s.hour, s.minute);
      lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(new Date(start.getTime() + durationMinutes * 60_000))}`);
    }
    lines.push(
      `SUMMARY:${escapeText(`${s.title}${s.tag ? `【${s.tag}】` : ''}`)}`,
      `DESCRIPTION:${escapeText(desc)}`,
    );
    if (location) lines.push(`LOCATION:${escapeText(location)}`);
    const url = s.applyUrl || s.sourceUrl;
    if (url) lines.push(`URL:${url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// ---- 申込締切カレンダー ----
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const md = (y, m, d) => `${m}/${d}(${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;

/**
 * 推しが出る公演の申込締切を、締切日時と応募枠ごとに1つの予定にまとめる（締切の1日前に通知）。
 * 予定は締切の30分前から締切まで。
 */
export function buildDeadlineIcs(calendar, shows, { now = new Date() } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const groups = new Map();
  for (const s of shows) {
    if (s.kind === 'event') continue;
    for (const d of s.deadlines ?? []) {
      const end = jstToUtc(d.year, d.month, d.day, d.hour, d.minute);
      if (end <= now) continue;
      const key = `${end.toISOString()}|${d.label}`;
      if (!groups.has(key)) groups.set(key, { end, d, shows: [] });
      groups.get(key).shows.push(s);
    }
  }
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//workout-note//akb48-calendar//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calendar.name)}`,
    'X-WR-TIMEZONE:Asia/Tokyo',
    `X-APPLE-CALENDAR-COLOR:${calendar.color}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ];
  const sorted = [...groups.values()].sort((a, b) => a.end - b.end || a.d.label.localeCompare(b.d.label));
  for (const { end, d, shows: list } of sorted) {
    list.sort((a, b) => showKey(a).localeCompare(showKey(b)));
    const first = list[0];
    const summary = `📝申込締切 ${d.label} ${md(first.year, first.month, first.day)}${first.title}${list.length > 1 ? ` ほか${list.length - 1}公演` : ''}`;
    const desc = [
      `${d.label}の受付は ${md(d.year, d.month, d.day)} ${d.hour}:${pad(d.minute)} までです。`,
      '',
      ...list.flatMap((s) => [
        `${md(s.year, s.month, s.day)} ${s.hour == null ? '' : `${s.hour}:${pad(s.minute)} `}${s.title}（${s.members.join('・')}）`,
        s.applyUrl ? `申込: ${s.applyUrl}` : '',
      ]).filter(Boolean),
    ].join('\n');
    const start = new Date(end.getTime() - 30 * 60_000);
    lines.push(
      'BEGIN:VEVENT',
      `UID:deadline-${utcStamp(end)}-${Buffer.from(d.label).toString('hex').slice(0, 16)}@akb48-calendar`,
      `DTSTAMP:${utcStamp(now)}`,
      `DTSTART:${utcStamp(start)}`,
      `DTEND:${utcStamp(end)}`,
      `SUMMARY:${escapeText(summary)}`,
      `DESCRIPTION:${escapeText(desc)}`,
      ...(first.applyUrl ? [`URL:${first.applyUrl}`] : []),
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(`明日締切: ${summary}`)}`,
      'TRIGGER:-PT23H30M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** 前回は申込リンクがなく、今回ついた推しの公演（＝申込が始まった公演） */
export function newlyOpened(previous, current) {
  const before = new Map(previous.map((s) => [showKey(s), s]));
  return current.filter((s) => s.kind !== 'event' && s.applyUrl && !before.get(showKey(s))?.applyUrl);
}

/**
 * 申込開始のプッシュ通知（ntfy）用の1行。まとめて始まった公演を1つの通知にする。
 * 例) 10/27(火)〜11/9(月) の推しの公演 5件
 */
export function openedPlain(list) {
  const sorted = [...list].sort((a, b) => showKey(a).localeCompare(showKey(b)));
  const [first, last] = [sorted[0], sorted.at(-1)];
  const from = md(first.year, first.month, first.day);
  const to = md(last.year, last.month, last.day);
  return `${from === to ? from : `${from}〜${to}`} の推しの公演 ${sorted.length}件`;
}

/** 申込開始の通知文（GitHub Issue 用の Markdown） */
export function openedMessage(list) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    '推しが出る劇場公演の申込が始まりました。',
    '',
    ...list.flatMap((s) => {
      const dl = (s.deadlines ?? []).map((d) => `${d.label} ${md(d.year, d.month, d.day)} ${d.hour}:${pad(d.minute)}まで`).join(' ／ ');
      return [
        `- **${md(s.year, s.month, s.day)} ${s.hour == null ? '' : `${s.hour}:${pad(s.minute)} `}${s.title}**（${s.members.join('・')}）`,
        `  - 申込: ${s.applyUrl}`,
        ...(dl ? [`  - 締切: ${dl}`] : []),
      ];
    }),
  ].join('\n') + '\n';
}

/**
 * 締切を、対象の応募枠（例: (2)柱の会会員枠）を含むものだけにし、表示名をその枠の名前にする。
 * 締切の表記は「(1)〜(3)枠」のような範囲なので、枠の番号が範囲に入るものを残す
 */
export function onlyFrame(shows, frame) {
  if (!frame) return shows;
  return shows.map((s) => ({
    ...s,
    deadlines: (s.deadlines ?? [])
      .filter((d) => {
        const m = d.label.match(/\((\d+)\)\s*[〜~～-]\s*\((\d+)\)/);
        return m ? Number(m[1]) <= frame.number && frame.number <= Number(m[2]) : d.label.includes(`(${frame.number})`);
      })
      .map((d) => ({ ...d, label: frame.name })),
  }));
}

// ---- 申込締切の1日前のプッシュ通知（ntfy）----
/**
 * これから horizonMs 以内に「締切の24時間前」を迎える、まだ送っていない通知（1公演・1応募枠につき1通）。
 * 自動チェックが遅れて24時間前を過ぎていても、締切前ならすぐ送る。
 */
/**
 * 申込受付（座席）が終わった公演か。どの応募枠の締切も過ぎていたら終わり（ロビー観覧チケットは数えない）。
 * 締切が分からない公演は、公式の決まり（一般枠は公演日の fallback.daysBefore 日前の fallback.hour 時）で判断する
 */
export function applicationClosed(show, now, fallback = null) {
  const ends = (show.deadlines ?? []).map((d) => jstToUtc(d.year, d.month, d.day, d.hour, d.minute).getTime());
  if (!ends.length && fallback) ends.push(jstToUtc(show.year, show.month, show.day - fallback.daysBefore, fallback.hour, 0).getTime());
  return ends.length > 0 && Math.max(...ends) <= now.getTime();
}

/**
 * ロビー観覧チケットの受付が続いているか。締切が分からない公演は、公式の決まり
 * （公演日の fallback.daysBefore 日前の fallback.hour 時。これまでの記事では一般枠の2日後＝3日前の16時）で判断する
 */
export function lobbyOpen(show, now, fallback = null) {
  const d = show.lobby?.year ? show.lobby : null;
  const end = d
    ? jstToUtc(d.year, d.month, d.day, d.hour, d.minute)
    : fallback && jstToUtc(show.year, show.month, show.day - fallback.daysBefore, fallback.hour, 0);
  return Boolean(end) && end.getTime() > now.getTime();
}

export function dueDeadlineReminders(shows, sent, now, horizonMs = 4 * 3600_000) {
  const pad = (n) => String(n).padStart(2, '0');
  const out = [];
  for (const s of shows) {
    if (s.kind === 'event') continue;
    for (const d of s.deadlines ?? []) {
      const deadline = jstToUtc(d.year, d.month, d.day, d.hour, d.minute);
      const at = new Date(deadline.getTime() - 24 * 3600_000);
      const key = `${showKey(s)}|${d.label}|${deadline.toISOString()}`;
      if (sent[key] || deadline <= now || at > new Date(now.getTime() + horizonMs)) continue;
      out.push({
        key,
        at: at > now ? at : null,
        click: s.applyUrl ?? 'https://akb48.zaiko.io/',
        title: '⏰ 明日が申込締切です',
        body: `${md(s.year, s.month, s.day)} ${s.hour == null ? '' : `${s.hour}:${pad(s.minute)} `}${s.title}（${s.members.join('・')}）\n${d.label} ${md(d.year, d.month, d.day)} ${d.hour}:${pad(d.minute)}締切`,
      });
    }
  }
  return out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

// ---- 公式スタッフブログ（RSS） ----

/** RSS の記事を { title, link, pubDate, html } の配列にする */
export function parseRss(xml) {
  const text = (tag, item) => {
    const m = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    if (!m) return '';
    const v = m[1].trim();
    const cdata = v.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
    return cdata ? cdata[1] : v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  };
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
    title: normalizeWidth(text('title', item)),
    link: text('link', item),
    pubDate: text('pubDate', item),
    html: text('description', item),
  }));
}

/** 推しメンの名前（別表記も）が出てくるか。出てくる推しメンの名前を返す */
/**
 * 会えるイベント（握手会・お話し会・サイン会・お見送り・ライブ・観覧など、現地に行くもの）の記事かどうか。
 * テレビ・ラジオ・雑誌・配信など見るだけのもの、オンラインのものは入れない（タイトルで判断）
 */
export function isMeetEvent(title, text = '') {
  const t = normalizeWidth(title);
  if (/テレビ|TV|ラジオ|番組|ABEMA|雑誌|月号|誌面|掲載|放送|配信|Instagram|YouTube|TikTok|WEB|ウェブ|MV|Music ?video|CM|ドラマ|映画|オンライン|リモート/i.test(t)) return false;
  return /握手|お話し会|写真会|撮影会|サイン|お見送り|ハイタッチ|ミーグリ|ミート|観覧|ライブ|LIVE|コンサート|フェス|イベント|来場|入場|整理券/i.test(`${t}\n${normalizeWidth(text)}`);
}

export function mentionedMembers(text, members) {
  const compactText = text.replace(/[\s　]/g, '');
  return members
    .filter((m) => [m.name, ...(m.aliases ?? [])].some((n) => compactText.includes(n.replace(/[\s　]/g, ''))))
    .map((m) => m.name);
}

// ---- 申込していない公演（Gmail の「応募ありがとうございました」と突き合わせる） ----

/** 「11/3 13:00, 11/9 18:30」のような申込済みの一覧を「2026-11-03 13:00」の形にそろえる */
export function parseApplied(text, today) {
  return [...String(text ?? '').matchAll(/(\d{1,2})[/月](\d{1,2})日?\s*(\d{1,2}):(\d{2})/g)].map(([, mo, d, h, mi]) => {
    const y = resolveYear(Number(mo), Number(d), today);
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:${mi}`;
  });
}

/**
 * 申込していない推しの公演: 今日以降・申込リンクがある・座席の応募枠がまだ受付中で、申込済みの一覧にないもの。
 * ロビー観覧チケット、女性限定公演、exclude の公演は見ない。次に来る締切（応募枠の名前つき）も返す
 */
export function unappliedShows(shows, applied, now, { exclude = [], fallback = null, frameNames = {} } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const done = new Set(applied);
  return shows
    .filter((s) => s.kind !== 'event' && s.applyUrl && s.hour != null && !exclude.includes(s.title) && !s.tag?.includes('女性限定'))
    .filter((s) => !applicationClosed(s, now, fallback))
    .filter((s) => !done.has(`${s.year}-${pad(s.month)}-${pad(s.day)} ${pad(s.hour)}:${pad(s.minute)}`))
    .map((s) => {
      const next = (s.deadlines ?? [])
        .map((d) => ({ ...d, at: jstToUtc(d.year, d.month, d.day, d.hour, d.minute) }))
        .filter((d) => d.at.getTime() > now.getTime())
        .sort((a, b) => a.at - b.at)[0];
      return { ...s, next: next ? { ...next, label: frameNames[next.label] ?? next.label } : null };
    })
    .sort((a, b) => showKey(a).localeCompare(showKey(b)));
}

/** ntfy の本文: 1公演1行「11/2(月) 18:30 「ここからだ」公演（奥本カイリ） 一般枠 10/28 16:00締切」 */
export function unappliedMessage(list) {
  const pad = (n) => String(n).padStart(2, '0');
  return list
    .map((s) => {
      const dl = s.next ? ` ${s.next.label} ${s.next.month}/${s.next.day} ${s.next.hour}:${pad(s.next.minute)}締切` : '';
      return `${md(s.year, s.month, s.day)} ${s.hour}:${pad(s.minute)} ${s.title}${s.tag ? `【${s.tag}】` : ''}（${s.members.join('・')}）${dl}`;
    })
    .join('\n');
}

// ---- 手動イベント（外部主催など公式スケジュールに載らない現場）----
// manual-events.json に書いたものを kind: 'event' として返す。
// Muse が漏れを検知したらこのファイルに1件足すだけでカレンダーに入る。
export function manualEvents(list = []) {
  return list.map((e) => {
    const [year, month, day] = e.date.split('-').map(Number);
    const [hour, minute] = e.time ? e.time.split(':').map(Number) : [null, null];
    const [endHour, endMinute] = e.endTime ? e.endTime.split(':').map(Number) : [null, null];
    return {
      year, month, day, hour, minute, endHour, endMinute,
      title: e.title,
      members: e.members ?? [],
      memberUnknown: !(e.members?.length),
      detailUrl: e.url ?? null,
      location: e.location ?? null,
      note: e.note ?? '',
      kind: 'event',
      manual: true,
      sourceUrl: e.url ?? null,
    };
  });
}

// 自動で拾えた現場と日付・タイトルが重なる手動イベントは落とす（公式が載せたらそちらを使う）
const isSameEvent = (a, m) => {
  const norm = (s) => s.replace(/[\s　【】「」『』・]/g, '');
  return a.year === m.year && a.month === m.month && a.day === m.day &&
    (norm(a.title).includes(norm(m.title).slice(0, 12)) || norm(m.title).includes(norm(a.title).slice(0, 12)));
};
export function dropDuplicatedManual(auto, manual) {
  return manual.filter((m) => !auto.some((a) => isSameEvent(a, m)));
}

// サイン会の部ごとの予定に置き換わる手動イベントのメモとURL（申込済み・メッセージ変更の期限など）を、
// 同じ推しメンが出る部の予定に引き継ぐ。毎回 manual-events.json の今の内容で付け直す
export function carryManualNotes(auto, manual) {
  return auto.map((a) => {
    if (!a.session) return a;
    const same = manual.filter((m) => isSameEvent(a, m) && m.members.some((n) => a.members.includes(n)));
    const manualNote = same.flatMap((m) => [m.note, m.detailUrl]).filter(Boolean).join('\n');
    return { ...a, manualNote: manualNote || null };
  });
}
