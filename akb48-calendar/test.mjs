// node --test akb48-calendar/test.mjs で実行
// fixtures/ は公式サイト（2026年10月18日時点）から読み取ったテキスト
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildAllShows, buildAllShowsIcs, updateAllShows, applicationClosed, lobbyOpen, parseApplied, unappliedShows, unappliedMessage, buildAnnouncement, mentionedMembers, parseRss, buildDeadlineIcs, buildIcs, dueDeadlineReminders, onlyFrame, newlyOpened, openedMessage, buildShows, eventsFromApi, extractArticleEvents, isMeetEvent, extractCasts, extractSchedule, extractTopCasts, htmlToLines, normalizeWidth, manualEvents, dropDuplicatedManual, carryManualNotes } from './lib.mjs';

const today = new Date('2026-10-18T09:00:00Z');
const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const members = config.calendars.flatMap((c) => c.members);
const fixture = (name) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').split('\n').map(normalizeWidth).filter(Boolean);
const fmt = (s) => `${s.month}/${s.day} ${s.hour ?? '--'}:${String(s.minute ?? '--').padStart(2, '0')} ${s.title} ${s.members.join(',')}`;

test('トップページの劇場スケジュール一覧から日付・時刻・公演名を読む', () => {
  const schedule = extractSchedule(fixture('top-schedule.txt'));
  assert.deepEqual(schedule[0], { year: 2026, month: 10, day: 18, hour: 13, minute: 0, title: '「RESET」公演' });
  assert.ok(schedule.some((s) => s.month === 10 && s.day === 25 && s.hour === 17 && s.minute === 30));
});

test('スケジュール更新のお知らせ: 1日2公演と、時刻ごとに違うメンバー表', () => {
  const casts = extractCasts(fixture('schedule-notice.txt'), { today });
  const { shows } = buildShows(casts, [], members);
  assert.deepEqual(shows.map(fmt), [
    '11/2 18:30 「ここからだ」公演 奥本カイリ',
    '11/3 13:00 「ここからだ」公演 渡邉葵心',
    '11/3 17:30 「ここからだ」公演 渡邉葵心',
    '11/5 18:30 「ここからだ」公演 奥本カイリ,渡邉葵心',
    '11/6 18:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '11/8 13:00 「ここからだ」公演 奥本カイリ',
    '11/8 17:30 「ここからだ」公演 奥本カイリ',
    '11/9 18:30 「ここからだ」公演 伊藤百花',
    '11/13 18:30 「夢のポップスター」公演 伊藤百花,奥本カイリ',
    '11/15 14:00 柱の会限定イベント 渡邉葵心',
    '11/15 19:00 柱の会限定イベント 伊藤百花,奥本カイリ',
    '11/23 13:00 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '11/23 17:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '11/26 18:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '11/29 18:30 「M.T.に捧ぐ」公演 伊藤百花',
    '11/30 18:30 「手をつなぎながら」公演 奥本カイリ',
  ]);
});

test('公演のご案内: 開演時刻がなければ一覧から補い、推しが出ない公演は入れない', () => {
  const schedule = extractSchedule(fixture('top-schedule.txt'));
  const casts = [
    ...extractCasts(fixture('single-notice-1025.txt'), { today }),
    ...extractCasts(fixture('single-notice-1026.txt'), { today }),
  ];
  const { shows, covered } = buildShows(casts, schedule, members);
  assert.deepEqual(shows.map(fmt), [
    '10/25 13:00 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '10/25 17:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
  ]);
  assert.ok(covered.has('2026-10-26|「RESET」公演'));
});

test('同じ公演は「ご案内」の出演メンバーを優先する（メンバー変更）', () => {
  const monthly = ['11/5(木) 「ここからだ」公演 18:30開演', '【出演メンバー】', '伊藤百花・佐藤綺星'];
  const single = ['2026年11月5日(木)', '「ここからだ」公演 18:30開演', '【出演メンバー】', '佐藤綺星・渡邉葵心'];
  const casts = [
    ...extractCasts(monthly, { today, sourceUrl: 'monthly' }),
    ...extractCasts(single, { today, sourceUrl: 'single' }),
  ];
  const { shows } = buildShows(casts, [], members);
  assert.deepEqual(shows.map(fmt), ['11/5 18:30 「ここからだ」公演 渡邉葵心']);
});

test('年が書かれていない1月の予定は翌年として扱う', () => {
  const casts = extractCasts(['1/5(月) 「RESET」公演 18:30開演', '【出演メンバー】', '伊藤百花・佐藤綺星'], {
    today: new Date('2026-12-20T00:00:00Z'),
  });
  assert.equal(casts[0].year, 2027);
});

test('HTMLをテキスト行にし、全角英数字を半角にする', () => {
  assert.deepEqual(htmlToLines('<p>「ＲＥＳＥＴ」公演&nbsp;１８：３０開演</p><br>【出演メンバー】'), [
    '「RESET」公演 18:30開演',
    '【出演メンバー】',
  ]);
});

test('ICSは日本時間をUTCに直し、色とカレンダー名を入れる', () => {
  const ics = buildIcs(
    { name: 'AKB48 伊藤百花', color: '#AF52DE' },
    [{ year: 2026, month: 11, day: 9, hour: 18, minute: 30, title: '「ここからだ」公演', members: ['伊藤百花'] }],
    { now: today },
  );
  assert.match(ics, /X-WR-CALNAME:AKB48 伊藤百花/);
  assert.match(ics, /X-APPLE-CALENDAR-COLOR:#AF52DE/);
  assert.match(ics, /DTSTART:20261109T093000Z/);
  assert.match(ics, /DTEND:20261109T113000Z/);
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
});

test('トップページ: 一覧と同じ順番に並ぶ詳細から、日付ごとの出演メンバーを読む', () => {
  const lines = fixture('top-page.txt');
  const casts = extractTopCasts(lines);
  assert.equal(casts.length, 36); // 39件のうち休館日3件を除く
  const { shows } = buildShows(casts, extractSchedule(lines), members);
  assert.deepEqual(shows.filter((s) => s.month === 10 && s.day >= 18).map(fmt), [
    '10/19 18:30 「ここからだ」公演 奥本カイリ',
    '10/21 18:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '10/25 13:00 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '10/25 17:30 「手をつなぎながら」公演 奥本カイリ,渡邉葵心',
    '10/27 18:30 「ここからだ」公演 渡邉葵心',
    '10/29 18:30 「ここからだ」公演 奥本カイリ',
    '10/31 17:30 「夢のポップスター」公演 伊藤百花',
  ]);
  // 申込ページのリンクは公式に書かれたものだけ。URLの形は公演ごとにばらばら
  assert.deepEqual(
    shows.filter((s) => s.month === 10 && s.day >= 18).map((s) => s.applyUrl),
    [
      'https://akb48.zaiko.io/ja/e/s2026-1019-1830',
      'https://akb48.zaiko.io/ja/e/2026w-1021-1830',
      'https://akb48.zaiko.io/ja/e/te2026-1025-1300',
      'https://akb48.zaiko.io/ja/e/te2026-1025-1730',
      'https://akb48.zaiko.io/ja/e/ko2026-1027-1830',
      'https://akb48.zaiko.io/ja/e/k2026-1029-1830',
      'https://akb48.zaiko.io/ja/e/p2026-1031',
    ],
  );
  // まだ申込が始まっていない公演（「お申し込み等は改めてお知らせ致します」）にはリンクがない
  assert.ok(casts.filter((c) => c.month === 11).every((c) => c.applyUrl === null));
});

test('お知らせ記事: 公演ごとの申込リンクを拾い、チケットセンターのトップへのリンクは無視する', () => {
  const casts = extractCasts(
    [
      '2026年11月2日(月)',
      '「ここからだ」公演 18:30開演',
      '【出演メンバー】',
      '奥本カイリ・小栗有以',
      '【お申し込みについて】',
      'AKB48チケットセンター ⟨https://akb48.zaiko.io/⟩にて現在受け付け中です。',
      '★お申し込みはコチラ ⟨https://akb48.zaiko.io/ja/e/x2026-1102-1830⟩',
    ],
    { today },
  );
  assert.equal(casts[0].applyUrl, 'https://akb48.zaiko.io/ja/e/x2026-1102-1830');
});

test('トップページ: 一覧と詳細の対応がずれていたら使わない', () => {
  const lines = fixture('top-page.txt');
  const i = lines.indexOf('休館日', lines.indexOf('一覧を見る'));
  assert.deepEqual(extractTopCasts([...lines.slice(0, i), ...lines.slice(i + 1)]), []);
});

test('公式スケジュール: 推しが出る握手会・お話し会（オンラインも）・イベントを拾い、テレビ・ラジオは入れない', () => {
  const api = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
  const events = [...eventsFromApi(api('api-2026-10.json'), members), ...eventsFromApi(api('api-2026-12.json'), members)];
  assert.deepEqual(
    events.map((e) => `${e.month}/${e.day} ${e.hour ?? '終日'} ${e.title} ${e.members.join(',')}`),
    [
      '10/4 終日 68thSG『好きish』初回限定盤 発売記念「東京握手会」 伊藤百花,奥本カイリ,渡邉葵心',
      '10/11 終日 【AKB48】福島応援イベント「どうしても福島が好きだ」 渡邉葵心',
      '10/17 11 ロナルド・マクドナルド・ハウス 支援募金活動 渡邉葵心',
      '10/17 14 ロナルド・マクドナルド・ハウス 支援募金活動 渡邉葵心',
      '10/18 11 ロナルド・マクドナルド・ハウス 支援募金活動(青いマックの日・名古屋まつり) 渡邉葵心',
      '12/19 終日 【2ショット写真会】AKB48~studio recordings コレクション~Team A 7th Stage 「M.T.に捧ぐ」(Standard Edition) 伊藤百花,奥本カイリ,渡邉葵心',
      '12/26 終日 AKB48 69thシングル OS盤 【オンラインお話し会】 伊藤百花,奥本カイリ,渡邉葵心',
      '12/27 終日 AKB48 69thシングル OS盤 【オンラインお話し会】 伊藤百花,奥本カイリ,渡邉葵心',
    ],
  );
  // 詳細ページのURLと会場
  assert.equal(events[0].detailUrl, 'https://ameblo.jp/akihabara48/entry-12969991436.html');
  assert.equal(events[0].location, '幕張メッセ');
  assert.equal(events[1].detailUrl, 'https://dousitemosukida.com');
});

test('ICS: 現場の予定は会場と詳細ページのURLを入れる（劇場の住所は入れない）', () => {
  const ics = buildIcs(
    { name: 'AKB48 奥本カイリ・渡邉葵心', color: '#5AC8FA' },
    [{ year: 2026, month: 10, day: 17, hour: 11, minute: 10, endHour: 11, endMinute: 40, title: '支援募金活動', members: ['渡邉葵心'], kind: 'event', location: 'セブンパーク天美', detailUrl: 'https://example.com/a' }],
    { now: today, location: 'AKB48劇場' },
  );
  assert.match(ics, /DTSTART:20261017T021000Z/);
  assert.match(ics, /DTEND:20261017T024000Z/);
  assert.match(ics, /LOCATION:セブンパーク天美/);
  assert.match(ics, /URL:https:\/\/example.com\/a/);
  assert.doesNotMatch(ics, /AKB48劇場/);
});

test('公式スケジュール: 握手会以外のオンライン・配信の予定は入れない', () => {
  const json = { data: { thismonth: { '2026_11_1': [
    { parent_category: '3', title: '配信イベント', body: '', member: '1093', date: '2026-11-01 20:00:00', end_date: '2026-11-01 21:00:00' },
    { parent_category: '2', title: 'ラジオ', body: '', member: '1093', date: '2026-11-01 25:00:00', end_date: '2026-11-01 25:30:00' },
    { parent_category: '2', title: 'ラジオ公開収録', body: '【会場】渋谷', member: '1093', date: '2026-11-01 13:00:00', end_date: '2026-11-01 14:00:00' },
  ] } } };
  assert.deepEqual(eventsFromApi(json, members).map((e) => e.title), ['ラジオ公開収録']);
});

test('SNS告知文: 演目ごとに出演日と開演時刻を並べ、柱の会限定イベントは後ろに○付きで', () => {
  const casts = extractCasts(fixture('schedule-notice.txt'), { today });
  const { shows } = buildShows(casts, [], members);
  assert.equal(
    buildAnnouncement('渡邉葵心', shows, 2026, 11, '🧤🤍'),
    [
      '11月出演公演🧤🤍',
      '',
      '「ここからだ」',
      '3日㈫ 13:00／17:30',
      '5日㈭ 18:30',
      '',
      '「手をつなぎながら」',
      '6日㈮ 18:30',
      '23日㈪ 13:00／17:30',
      '26日㈭ 18:30',
      '',
      '○柱の会限定イベント',
      '15日㈰ 14:00',
      '',
    ].join('\n'),
  );
  assert.equal(buildAnnouncement('渡邉葵心', shows, 2026, 12), null);
});

test('X: 日本語は2文字、半角は1文字として数え、280を超えたら演目ごとにスレッドへ分ける', async () => {
  const { weightedLength, splitForX } = await import('./x.mjs');
  assert.equal(weightedLength('ab12'), 4);
  assert.equal(weightedLength('「ここからだ」'), 14);
  assert.equal(weightedLength('🧤🤍'), 4);
  const casts = extractCasts(fixture('schedule-notice.txt'), { today });
  const { shows } = buildShows(casts, [], members);
  for (const name of ['伊藤百花', '奥本カイリ', '渡邉葵心']) {
    const posts = splitForX(buildAnnouncement(name, shows, 2026, 11), `【${name}】`);
    assert.ok(posts[0].startsWith(`【${name}】\n11月出演公演`));
    assert.ok(posts.every((p) => weightedLength(p) <= 280));
    // 分けても内容は欠けない
    assert.equal(posts.join('\n\n').replace(`【${name}】\n`, ''), buildAnnouncement(name, shows, 2026, 11).trim());
  }
});

test('X: OAuth 1.0a の署名（X の公式ドキュメントの例と同じ値になる）', async () => {
  const { oauthHeader } = await import('./x.mjs');
  const header = oauthHeader(
    'POST',
    'https://api.twitter.com/1.1/statuses/update.json',
    {
      apiKey: 'xvz1evFS4wEEPTGEFPHBog',
      apiSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
      accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
      accessTokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
    },
    { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' },
    'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
    1318622958,
  );
  assert.match(header, /oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/);
});

test('申込締切: トップページと公演のご案内から応募枠ごとの締切を読む（ロビー観覧は除く）', () => {
  const top = extractTopCasts(fixture('top-page.txt'));
  const c1019 = top.find((c) => c.month === 10 && c.day === 19);
  assert.deepEqual(c1019.deadlines.map((d) => `${d.label} ${d.month}/${d.day} ${d.hour}:${d.minute}`), [
    '(1)〜(3)枠 10/12 16:0',
    '(4)〜(6)枠 10/14 16:0',
  ]);
  const casts = extractCasts(fixture('single-notice-1025.txt'), { today });
  const { shows } = buildShows(casts, extractSchedule(fixture('top-schedule.txt')), members);
  // 昼夜2公演とも同じ締切
  assert.equal(shows.length, 2);
  for (const s of shows) assert.deepEqual(s.deadlines.map((d) => `${d.month}/${d.day}`), ['10/18', '10/20']);
});

test('申込締切カレンダー: 同じ締切の公演を1つにまとめ、1日前に通知する', () => {
  const base = { year: 2026, month: 11, hour: 18, minute: 30, members: ['奥本カイリ'], applyUrl: 'https://akb48.zaiko.io/ja/e/x' };
  const dl = (day) => [{ label: '(1)〜(3)枠', year: 2026, month: 10, day, hour: 16, minute: 0 }];
  const ics = buildDeadlineIcs(
    { name: 'AKB48 申込締切', color: '#FF9500' },
    [
      { ...base, day: 2, title: '「ここからだ」公演', deadlines: dl(25) },
      { ...base, day: 3, title: '「ここからだ」公演', deadlines: dl(25) },
      { ...base, day: 30, title: '「RESET」公演', deadlines: dl(10) }, // 締切が過ぎている
    ],
    { now: today },
  );
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, 1);
  assert.match(ics, /DTEND:20261025T070000Z/);
  assert.match(ics, /TRIGGER:-PT23H30M/);
  assert.match(ics.replace(/\r\n /g, ''), /SUMMARY:📝申込締切 \(1\)〜\(3\)枠 11\/2\(月\)「ここからだ」公演 ほか1公演/);
});

test('申込開始: 前回リンクがなく今回ついた公演だけを知らせる', () => {
  const s = { year: 2026, month: 11, day: 2, hour: 18, minute: 30, title: '「ここからだ」公演', members: ['奥本カイリ'], deadlines: [] };
  const opened = newlyOpened([{ ...s, applyUrl: null }, { ...s, day: 3, applyUrl: 'u3' }], [{ ...s, applyUrl: 'u2' }, { ...s, day: 3, applyUrl: 'u3' }]);
  assert.deepEqual(opened.map((x) => x.day), [2]);
  assert.match(openedMessage(opened), /11\/2\(月\) 18:30 「ここからだ」公演\*\*（奥本カイリ）\n  - 申込: u2/);
});

test('公演のご案内: 日付の書き間違い（曜日が合わない）は、見出しの曜日が合う日付に直す', () => {
  const lines = [
    '10月27日 「ここからだ」公演のご案内',
    '10月27日(火)にAKB48劇場にて実施いたします「ここからだ」公演についてご案内いたします。',
    '2026年10月28日(火)',
    '「ここからだ」公演 18:30開演',
    '【出演メンバー】',
    '秋山由奈・渡邉葵心',
  ];
  assert.deepEqual(extractCasts(lines, { today }).map((c) => `${c.month}/${c.day}`), ['10/27']);
  // 直せないときは読まない
  assert.deepEqual(extractCasts(lines.slice(2), { today }), []);
});

test('申込開始のプッシュ通知文（ntfy）', async () => {
  const { openedPlain } = await import('./lib.mjs');
  const s = {
    year: 2026, month: 10, day: 27, hour: 18, minute: 30, title: '「ここからだ」公演', members: ['渡邉葵心'], applyUrl: 'https://akb48.zaiko.io/ja/e/ko2026-1027-1830',
    deadlines: [{ label: '(1)〜(3)枠', year: 2026, month: 10, day: 20, hour: 16, minute: 0 }],
  };
  assert.equal(openedPlain([{ ...s, month: 11, day: 9 }, s, { ...s, day: 29 }]), '10/27(火)〜11/9(月) の推しの公演 3件');
  assert.equal(openedPlain([s]), '10/27(火) の推しの公演 1件');
});

test('締切1日前のプッシュ通知: 4時間以内に24時間前を迎える分だけ、1公演・1応募枠ごとに', () => {
  const s = {
    year: 2026, month: 10, day: 27, hour: 18, minute: 30, title: '「ここからだ」公演', members: ['渡邉葵心'], applyUrl: 'https://akb48.zaiko.io/ja/e/ko2026-1027-1830',
    deadlines: [
      { label: '(1)〜(3)枠', year: 2026, month: 10, day: 20, hour: 16, minute: 0 },
      { label: '(4)〜(6)枠', year: 2026, month: 10, day: 22, hour: 16, minute: 0 },
    ],
  };
  // 10/19 14:00 JST: (1)〜(3)枠の24時間前（10/19 16:00）が2時間後
  const now = new Date('2026-10-19T05:00:00Z');
  const due = dueDeadlineReminders([s], {}, now);
  assert.equal(due.length, 1);
  assert.equal(due[0].at.toISOString(), '2026-10-19T07:00:00.000Z');
  assert.equal(due[0].body, '10/27(火) 18:30 「ここからだ」公演（渡邉葵心）\n(1)〜(3)枠 10/20(火) 16:00締切');
  assert.equal(due[0].click, 'https://akb48.zaiko.io/ja/e/ko2026-1027-1830');
  // 送った記録があれば送らない
  assert.equal(dueDeadlineReminders([s], { [due[0].key]: 'x' }, now).length, 0);
  // チェックが遅れて24時間前を過ぎていても、締切前ならすぐ送る（at なし）
  const late = dueDeadlineReminders([s], {}, new Date('2026-10-20T01:00:00Z'));
  assert.deepEqual(late.map((r) => r.at), [null]);
  // 締切を過ぎたら送らない
  assert.equal(dueDeadlineReminders([s], {}, new Date('2026-10-23T00:00:00Z')).length, 0);
});

test('申込締切: 柱の会会員枠（(2)）を含む「(1)〜(3)枠」の締切だけを、枠の名前で扱う', () => {
  const s = {
    year: 2026, month: 10, day: 27, title: '「ここからだ」公演', members: ['渡邉葵心'],
    deadlines: [
      { label: '(1)〜(3)枠', year: 2026, month: 10, day: 20, hour: 16, minute: 0 },
      { label: '(4)〜(6)枠', year: 2026, month: 10, day: 22, hour: 16, minute: 0 },
    ],
  };
  const [only] = onlyFrame([s], { number: 2, name: '柱の会会員枠' });
  assert.deepEqual(only.deadlines.map((d) => `${d.label} ${d.month}/${d.day}`), ['柱の会会員枠 10/20']);
  assert.equal(onlyFrame([s], null)[0].deadlines.length, 2);
});

test('生誕祭・女性限定公演の但し書きを読む（時刻付きはその回だけ）', () => {
  const top = extractTopCasts(fixture('top-page.txt'));
  assert.equal(top.find((c) => c.month === 10 && c.day === 19).tag, '坂川陽香 生誕祭');
  assert.equal(top.find((c) => c.month === 10 && c.day === 11 && c.hour === 17).tag, '女性限定公演');
  assert.equal(top.find((c) => c.month === 10 && c.day === 18 && c.hour === 13).tag, null);
  const casts = extractCasts(fixture('schedule-notice.txt'), { today });
  const nov8 = casts.filter((c) => c.month === 11 && c.day === 8).map((c) => [c.hour, c.tag]);
  assert.deepEqual(nov8, [[13, null], [17, '女性限定公演']]);
  const { shows } = buildShows(casts, [], members);
  assert.equal(shows.find((s) => s.month === 11 && s.day === 8 && s.hour === 17).tag, '女性限定公演');
  assert.equal(shows.find((s) => s.month === 11 && s.day === 2).tag, '長友彩海 生誕祭');
});

test('カレンダーの予定名にも生誕祭・女性限定公演を付ける', () => {
  const show = { year: 2026, month: 11, day: 8, hour: 17, minute: 30, title: '「ここからだ」公演', members: ['奥本カイリ'], tag: '女性限定公演' };
  const ics = buildIcs({ name: 'x', color: '#000000' }, [show, { ...show, hour: 13, minute: 0, tag: null }], { durationMinutes: 120, location: '', now: today }).replace(/\r\n /g, '');
  assert.match(ics, /SUMMARY:「ここからだ」公演【女性限定公演】（奥本カイリ）/);
  assert.match(ics, /SUMMARY:「ここからだ」公演（奥本カイリ）/);
});

test('現場の予定の説明文（note）は予定名に付けない', () => {
  const ev = { year: 2026, month: 11, day: 21, hour: 10, minute: 0, title: '2ショット写真会', members: ['伊藤百花'], kind: 'event', note: '<詳細> https://example.com\n長い説明' };
  const ics = buildIcs({ name: 'x', color: '#000000' }, [ev], { durationMinutes: 120, location: '', now: today }).replace(/\r\n /g, '');
  assert.match(ics, /SUMMARY:2ショット写真会（伊藤百花）\r\n/);
});

test('カレンダーの説明に推しメン以外も含む出演メンバー全員を書く', () => {
  const { shows } = buildShows(extractCasts(fixture('schedule-notice.txt'), { today }), [], members);
  const s = shows.find((x) => x.month === 11 && x.day === 6);
  assert.deepEqual(s.cast, ['岩立沙穂', '奥本カイリ', '大賀彩姫', '近藤沙樹', '丸山ひなた', '田中沙友利', '牧戸愛茉', '渡邉葵心']);
  const ics = buildIcs({ name: 'x', color: '#000000' }, [s], { durationMinutes: 120, location: '', now: today }).replace(/\r\n /g, '');
  assert.match(ics, /DESCRIPTION:推しメン: 奥本カイリ、渡邉葵心\\n出演メンバー: 岩立沙穂・奥本カイリ・大賀彩姫・近藤沙樹・丸山ひなた・田中沙友利・牧戸愛茉・渡邉葵心\\n/);
});

test('申込受付が終わったか: どの応募枠の締切も過ぎていたら終わり', () => {
  const show = { deadlines: [
    { label: '(1)〜(3)枠', year: 2026, month: 10, day: 18, hour: 16, minute: 0 },
    { label: '(4)〜(6)枠', year: 2026, month: 10, day: 20, hour: 16, minute: 0 },
  ] };
  assert.equal(applicationClosed(show, new Date('2026-10-19T00:00:00+09:00')), false);
  assert.equal(applicationClosed(show, new Date('2026-10-20T16:00:00+09:00')), true);
  assert.equal(applicationClosed({ deadlines: [] }, new Date('2030-01-01T00:00:00Z')), false);
});

test('受付開始のお知らせ: 「会員枠が各公演日の7日前の16時、一般枠が5日前の16時」から公演ごとの締切を作る', () => {
  const casts = extractCasts(fixture('open-notice-1101.txt'), { today });
  const nov9 = casts.find((c) => c.month === 11 && c.day === 9);
  assert.deepEqual(nov9.deadlines, [
    { label: '(1)〜(3)枠', year: 2026, month: 11, day: 2, hour: 16, minute: 0 },
    { label: '(4)〜(6)枠', year: 2026, month: 11, day: 4, hour: 16, minute: 0 },
  ]);
  assert.equal(nov9.applyUrl, 'https://akb48.zaiko.io/e/2026d-1109-1830');
  const nov1 = casts.find((c) => c.month === 11 && c.day === 1 && c.hour === 13);
  assert.deepEqual(nov1.deadlines[0], { label: '(1)〜(3)枠', year: 2026, month: 10, day: 25, hour: 16, minute: 0 });
  assert.equal(casts.find((c) => c.month === 11 && c.day === 8 && c.hour === 17).tag, '女性限定公演');
  // 柱の会会員枠の締切として通知・カレンダーに使える
  const { shows } = buildShows(casts, [], members);
  const framed = onlyFrame(shows, config.targetFrame).find((s) => s.month === 11 && s.day === 9);
  assert.deepEqual(framed.deadlines.map((d) => `${d.label} ${d.month}/${d.day} ${d.hour}`), ['柱の会会員枠 11/2 16']);
});

test('公演のご案内: 見出しと違う日付（曜日は合う）が書かれていたら、見出しの日付を使う', () => {
  const casts = extractCasts(fixture('single-notice-1029.txt'), { today });
  assert.equal(casts.length, 1);
  assert.equal(`${casts[0].month}/${casts[0].day} ${casts[0].hour}`, '10/29 18');
  assert.deepEqual(casts[0].deadlines.map((d) => `${d.label} ${d.month}/${d.day}`), ['(1)〜(3)枠 10/22', '(4)〜(6)枠 10/24']);
});

test('申込受付が終わったか: 締切が分からない公演は、一般枠の決まり（5日前の16時）で判断する', () => {
  const show = { year: 2026, month: 10, day: 31, deadlines: [] };
  const rule = { daysBefore: 5, hour: 16 };
  assert.equal(applicationClosed(show, new Date('2026-10-26T15:59:00+09:00'), rule), false);
  assert.equal(applicationClosed(show, new Date('2026-10-26T16:00:00+09:00'), rule), true);
  assert.equal(applicationClosed({ year: 2026, month: 11, day: 3, deadlines: [] }, new Date('2026-10-27T09:00:00+09:00'), rule), false);
});

test('公式スタッフブログ（RSS）: 公演のご案内は劇場公演として読み、それ以外で推しメンが出てくる記事はイベント候補にする', () => {
  const items = parseRss(readFileSync(new URL('./fixtures/blog-rss.xml', import.meta.url), 'utf8'));
  assert.equal(items.length, 5);
  const notice = items.find((i) => i.title.includes('公演のご案内'));
  const casts = extractCasts([notice.title, ...htmlToLines(notice.html)], { today, sourceUrl: notice.link });
  // 「2026年11月3日(火・祝)」と、別の行の「<1回目> 13:00開演」「<2回目> 17</span><span>:30開演」
  assert.deepEqual(casts.map((c) => `${c.month}/${c.day} ${c.hour}:${c.minute}`), ['11/3 13:0', '11/3 17:30']);
  assert.equal(casts[0].deadlines.length, 2);
  const os = items.find((i) => i.title.includes('69thシングル'));
  assert.deepEqual(mentionedMembers([os.title, ...htmlToLines(os.html)].join('\n'), members), ['伊藤百花']);
});

test('ロビー観覧チケット: 締切を座席とは別に読み、座席が締め切られても受付中かどうか分かる', () => {
  const casts = extractCasts(fixture('single-notice-1029.txt'), { today });
  assert.deepEqual(casts[0].deadlines.map((d) => d.label), ['(1)〜(3)枠', '(4)〜(6)枠']);
  const { shows } = buildShows(casts, [], members);
  const s = shows[0];
  assert.equal(`${s.lobby.month}/${s.lobby.day} ${s.lobby.hour}`, '10/26 16');
  const at = (t) => new Date(`${t}+09:00`);
  assert.equal(applicationClosed(s, at('2026-10-25T12:00:00')), true); // 座席は 10/24 16:00 まで
  assert.equal(lobbyOpen(s, at('2026-10-25T12:00:00')), true);
  assert.equal(lobbyOpen(s, at('2026-10-26T16:00:00')), false);
  // 締切が分からない公演は、公演日の3日前の16時まで受付中とみなす
  const rule = { daysBefore: 3, hour: 16 };
  assert.equal(lobbyOpen({ year: 2026, month: 10, day: 31 }, at('2026-10-28T15:59:00'), rule), true);
  assert.equal(lobbyOpen({ year: 2026, month: 10, day: 31 }, at('2026-10-28T16:00:00'), rule), false);
});

test('トップページ: 曜日と時刻の間に空白がない一覧（「土17:30~」）も読む', () => {
  const lines = fixture('top-page.txt').map((l) => l.replace(/^(20\d{2} 年 \d{1,2} 月 \d{1,2} 日 \S) (\d)/, '$1$2'));
  assert.ok(lines.some((l) => /日 土13:00~$/.test(l)));
  assert.deepEqual(extractSchedule(lines), extractSchedule(fixture('top-page.txt')));
  assert.deepEqual(extractTopCasts(lines), extractTopCasts(fixture('top-page.txt')));
  assert.ok(extractTopCasts(lines).length > 10);
});

test('申込していない公演: 座席の応募が受付中で、申込済みの一覧にない推しの公演（ロビー観覧・女性限定は見ない）', () => {
  const now = new Date('2026-10-28T10:00:00+09:00');
  const dl = (gd) => [
    { label: '(1)〜(3)枠', year: 2026, month: 10, day: gd - 2, hour: 16, minute: 0 },
    { label: '(4)〜(6)枠', year: 2026, month: 10, day: gd, hour: 16, minute: 0 },
  ];
  const base = { year: 2026, hour: 18, minute: 30, members: ['奥本カイリ'], applyUrl: 'https://akb48.zaiko.io/e/x' };
  const shows = [
    { ...base, month: 11, day: 2, title: '「ここからだ」公演', tag: '長友彩海 生誕祭', deadlines: dl(28) }, // 一般枠が今日まで
    { ...base, month: 11, day: 3, title: '「ここからだ」公演', deadlines: dl(29) }, // 申込済み
    { ...base, month: 10, day: 31, title: '「夢のポップスター」公演', deadlines: dl(26) }, // 座席は締切済み（ロビー観覧のみ）
    { ...base, month: 11, day: 8, hour: 17, title: '「ここからだ」公演', tag: '女性限定公演', deadlines: dl(30) },
    { ...base, month: 11, day: 13, title: '「夢のポップスター」公演', applyUrl: null, deadlines: [] }, // 申込前
  ];
  const applied = parseApplied('11月3日 18:30, 10/31 17:30', now);
  assert.deepEqual(applied, ['2026-11-03 18:30', '2026-10-31 17:30']);
  const list = unappliedShows(shows, applied, now, { frameNames: { '(1)〜(3)枠': '柱の会会員枠', '(4)〜(6)枠': '一般枠' } });
  assert.equal(unappliedMessage(list), '11/2(月) 18:30 「ここからだ」公演【長友彩海 生誕祭】（奥本カイリ） 一般枠 10/28 16:00締切');
  assert.equal(unappliedShows(shows, [...applied, '2026-11-02 18:30'], now).length, 0);
});

test('ニュースの握手会記事: 推しメンが参加する回だけを終日の現場として読む（日付の書き方2通り・会場別メンバー）', () => {
  const lines = [
    '69thシングル『タイトル未定』発売記念 初回限定盤対象イベント開催のご案内', '2026.11.28', '公式ニュース',
    '◆「福岡握手会」', '開催日:2027年2月28日(日)', '会場:福岡国際会議場', '参加メンバー:69thシングル 選抜メンバー16名',
    '秋山由奈、伊藤百花、小栗有以、森川優',
    '◆「東京握手会」', '開催日:2027年5月4日(火・祝)', '会場:東京ビッグサイト', '参加メンバー:AKB48 全メンバー',
    '秋山由奈、伊藤百花、奥本カイリ、森川優',
    '■2月23日(火・祝)', '・「グループ握手会」', '会場:東京都23区内 CDショップ3店舗',
    '■2月27日(土)', '・「グループ握手会」', '会場:全国4都市', '・参加メンバー',
    '【仙台会場】', '岩立沙穂、福岡聖菜、伊藤百花、奥本カイリ',
    '【大阪会場】', '太田有紀、佐藤綺星、森川 優、渡邉葵心',
    '◆イベントに関するお問い合わせ', '伊藤百花、奥本カイリ、渡邉葵心',
  ];
  const members = [{ name: '伊藤百花' }, { name: '奥本カイリ' }];
  const got = extractArticleEvents(lines, { today: new Date('2026-11-28T00:00:00Z'), sourceUrl: 'https://www.akb48.co.jp/news/detailpage/1', members });
  assert.deepEqual(got.map((e) => [e.year, e.month, e.day, e.title, e.members.join('・'), e.location, e.hour]), [
    [2027, 2, 28, '69thシングル 福岡握手会', '伊藤百花', '福岡国際会議場', null],
    [2027, 5, 4, '69thシングル 東京握手会', '伊藤百花・奥本カイリ', '東京ビッグサイト', null],
    [2027, 2, 27, '69thシングル グループ握手会（仙台会場）', '伊藤百花・奥本カイリ', '仙台', null],
  ]);
  assert.ok(got.every((e) => e.kind === 'event' && e.note.includes('発売記念')));
  const friend = extractArticleEvents(lines, { today: new Date('2026-11-28T00:00:00Z'), members: [{ name: '森川優' }] });
  assert.deepEqual(friend.map((e) => e.title), ['69thシングル 福岡握手会', '69thシングル 東京握手会', '69thシングル グループ握手会（大阪会場）']);
});

test('会えるイベントの記事か: 握手会・サイン会・ライブは入れ、テレビ・雑誌・配信・オンラインは入れない', () => {
  assert.equal(isMeetEvent('69thシングル『タイトル未定』発売記念イベント開催のご案内'), true);
  assert.equal(isMeetEvent('「○○フェス2027」出演決定'), true);
  assert.equal(isMeetEvent('写真集発売記念 お渡し会のお知らせ', '会場:書泉ブックタワー 整理券'), true);
  assert.equal(isMeetEvent('「週刊○○」12月号 掲載のお知らせ'), false);
  assert.equal(isMeetEvent('日本テレビ「○○」出演のお知らせ', '観覧'), false);
  assert.equal(isMeetEvent('オンラインお話し会 開催のお知らせ'), false);
  assert.equal(isMeetEvent('ラジオ番組出演のお知らせ'), false);
  assert.equal(isMeetEvent('【八木愛月】ABEMA新番組「アナザーゾーン」に出演決定!', 'イベント'), false);
});

test('出演メンバーが「AKB48 全メンバー」の公演（周年記念公演など）は推しメン全員が出るものとして入れる', () => {
  const casts = [{ year: 2026, month: 12, day: 8, hour: 18, minute: 0, title: 'AKB48劇場21周年特別記念公演', names: ['AKB48 全メンバー', '研究生'], applyUrl: 'https://akb48.zaiko.io/ja/e/x', deadlines: [], lobby: null, tag: null, kind: 'top', sourceUrl: '' }];
  const { shows } = buildShows(casts, [], [{ name: '伊藤百花' }, { name: '奥本カイリ' }]);
  assert.equal(shows.length, 1);
  assert.deepEqual(shows[0].members, ['伊藤百花', '奥本カイリ']);
  assert.equal(shows[0].applyUrl, 'https://akb48.zaiko.io/ja/e/x');
});

// ---- 全公演カレンダー ----
const allFmt = (s) => `${s.month}/${s.day} ${s.hour ?? '--'}:${String(s.minute ?? '--').padStart(2, '0')} ${s.title}${s.tag ? `【${s.tag}】` : ''} ${s.memberUnknown ? '未発表' : s.cast.length}`;

test('全公演: トップページの公演を推しメンに関係なく全部入れ、出演メンバーは公式の並び順で全員', () => {
  const lines = fixture('top-page.txt');
  const schedule = extractSchedule(lines);
  const top = extractTopCasts(lines, { sourceUrl: 'https://www.akb48.co.jp/' });
  const { shows } = buildAllShows(top, schedule);
  assert.equal(shows.length, 36); // 一覧39件のうち休館日3件を除く
  assert.equal(shows.length, schedule.length);
  const first = shows.find((s) => s.month === 10 && s.day === 18 && s.hour === 13);
  assert.equal(first.title, '「RESET」公演');
  assert.deepEqual(first.cast, top.find((c) => c.month === 10 && c.day === 18 && c.hour === 13).names);
  assert.ok(first.cast.length > 5);
  assert.equal(first.memberUnknown, false);
  // 推しメンが出ない公演も入る
  assert.ok(shows.some((s) => s.month === 10 && s.day === 26 && !buildShows(top, schedule, members).shows.some((o) => o.day === 26 && o.month === 10)));
});

test('全公演: 一覧にしかない公演は出演メンバー未発表、握手会などの劇場公演以外は入れない', () => {
  const schedule = [
    { year: 2026, month: 12, day: 20, hour: 13, minute: 0, title: '「RESET」公演', sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 20, hour: 17, minute: 30, title: '「RESET」公演', sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 21, hour: 18, minute: 30, title: '「ここからだ」公演', sourceUrl: 'https://www.akb48.co.jp/' },
  ];
  const casts = [
    // 開演時刻のない「ご案内」は一覧から時刻を補う
    { year: 2026, month: 12, day: 20, hour: null, minute: null, title: '「RESET」公演', names: ['B', 'A', 'C'], applyUrl: null, deadlines: [], tag: null, kind: 'single', sourceUrl: 'https://example.com/1220' },
    { year: 2026, month: 12, day: 20, hour: 17, minute: 30, title: '「RESET」公演', names: ['x'], applyUrl: 'https://akb48.zaiko.io/ja/e/r1730', deadlines: [], tag: '坂川陽香 生誕祭', kind: 'monthly', sourceUrl: 'https://example.com/12' },
    { year: 2026, month: 12, day: 22, hour: null, minute: null, title: '「グループ握手会」', names: ['A', 'B'], applyUrl: null, deadlines: [], tag: null, kind: 'single', sourceUrl: 'https://example.com/aku' },
    { year: 2026, month: 12, day: 23, hour: 18, minute: 30, title: '「手をつなぎながら」公演', names: ['後日発表'], applyUrl: null, deadlines: [], tag: null, kind: 'monthly', sourceUrl: 'https://example.com/12' },
    { year: 2026, month: 12, day: 24, hour: 18, minute: 30, title: '柱の会限定イベント', names: ['D', 'E'], applyUrl: null, deadlines: [], tag: null, kind: 'monthly', sourceUrl: 'https://example.com/12' },
  ];
  const { shows, covered } = buildAllShows(casts, schedule);
  assert.deepEqual(shows.map(allFmt), [
    '12/20 13:00 「RESET」公演 3',
    '12/20 17:30 「RESET」公演【坂川陽香 生誕祭】 3',
    '12/21 18:30 「ここからだ」公演 未発表',
    '12/23 18:30 「手をつなぎながら」公演 未発表',
    '12/24 18:30 柱の会限定イベント 2',
  ]);
  assert.deepEqual(shows[0].cast, ['B', 'A', 'C']);
  assert.equal(shows[1].applyUrl, 'https://akb48.zaiko.io/ja/e/r1730');
  assert.equal(shows[2].sourceUrl, 'https://www.akb48.co.jp/');
  assert.ok(covered.has('2026-12-21|ここからだ'));
});

test('全公演: 公演名の表記ゆれ（「「16期生…公演」公演」と「16期生…公演」）は同じ公演として1つにする', () => {
  const casts = [
    { year: 2026, month: 12, day: 18, hour: 12, minute: 30, title: '16期生デビュー10周年公演', names: ['A', 'B'], applyUrl: 'https://akb48.zaiko.io/ja/e/16', deadlines: [], tag: null, kind: 'top', sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 18, hour: 12, minute: 30, title: '「16期生デビュー10周年公演」公演', names: ['A'], applyUrl: null, deadlines: [], tag: null, kind: 'monthly', sourceUrl: 'https://example.com/12' },
  ];
  const { shows } = buildAllShows(casts, []);
  assert.deepEqual(shows.map(allFmt), ['12/18 12:30 16期生デビュー10周年公演 2']);
});

test('全公演: 公式から消えた公演は前回のまま残し、出典が古くなっても新しい出演メンバーを使う', () => {
  const sched = (day, title) => ({ year: 2026, month: 12, day, hour: 18, minute: 30, title, sourceUrl: 'https://www.akb48.co.jp/' });
  const cast = (day, names, kind, extra = {}) => ({ year: 2026, month: 12, day, hour: 18, minute: 30, title: '「RESET」公演', names, applyUrl: null, deadlines: [], tag: null, kind, sourceUrl: kind, ...extra });
  // 前回: 12/1・12/2 はトップページ（最新）、12/3 は一覧だけ（未発表）
  const first = buildAllShows(
    [cast(1, ['A', 'B'], 'top', { applyUrl: 'https://akb48.zaiko.io/ja/e/1201' }), cast(2, ['C', 'D'], 'top'), cast(2, ['C'], 'monthly')],
    [sched(1, '「RESET」公演'), sched(2, '「RESET」公演'), sched(3, '「RESET」公演')],
  );
  const previous = updateAllShows([], first.shows, first.covered);
  // 今回: 12/1 は公式から消えた。12/2 はトップページから消え「スケジュール更新」だけ。12/3 は出演メンバーが出た
  const second = buildAllShows([cast(2, ['C'], 'monthly'), cast(3, ['E', 'F'], 'top')], [sched(3, '「RESET」公演')]);
  const merged = updateAllShows(previous, second.shows, second.covered);
  assert.deepEqual(merged.map(allFmt), ['12/1 18:30 「RESET」公演 2', '12/2 18:30 「RESET」公演 2', '12/3 18:30 「RESET」公演 2']);
  assert.equal(merged[0].applyUrl, 'https://akb48.zaiko.io/ja/e/1201');
  assert.deepEqual(merged[1].cast, ['C', 'D']);
  assert.deepEqual(merged[2].cast, ['E', 'F']);
  // 時刻が分からなかった公演に時刻が付いたら、前回の終日の予定は置き換える
  const noTime = buildAllShows([{ ...cast(5, ['A'], 'single'), hour: null, minute: null }], []);
  const timed = buildAllShows([cast(5, ['A'], 'single')], []);
  assert.deepEqual(updateAllShows(updateAllShows([], noTime.shows, noTime.covered), timed.shows, timed.covered).map(allFmt), ['12/5 18:30 「RESET」公演 1']);
});

test('全公演カレンダー: 予定名は公演名【生誕祭】、メモに出演メンバー全員・申込・出典、UIDは公演ごとに固定', () => {
  const shows = [
    { year: 2026, month: 12, day: 23, hour: 18, minute: 30, title: '「手をつなぎながら」公演', tag: '田中沙友利 生誕祭', cast: ['田中沙友利', '伊藤百花', '奥本カイリ'], memberUnknown: false, applyUrl: 'https://akb48.zaiko.io/ja/e/t1223', sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 28, hour: 18, minute: 30, title: '「RESET」公演', tag: null, cast: [], memberUnknown: true, applyUrl: null, sourceUrl: 'https://www.akb48.co.jp/theater' },
  ];
  const opts = { durationMinutes: config.durationMinutes, location: config.location, now: today };
  const ics = buildAllShowsIcs(config.allShowsCalendar, shows, opts);
  const text = ics.replace(/\r\n /g, '');
  assert.match(text, /X-WR-CALNAME:AKB48 劇場公演（全公演）/);
  assert.match(text, /SUMMARY:「手をつなぎながら」公演【田中沙友利 生誕祭】\r\n/);
  assert.match(text, /SUMMARY:「RESET」公演\r\n/);
  assert.match(text, /DESCRIPTION:出演メンバー: 田中沙友利・伊藤百花・奥本カイリ\\n申込: https:\/\/akb48\.zaiko\.io\/ja\/e\/t1223\\n出典: https:\/\/www\.akb48\.co\.jp\/\\n※出演メンバーは変更になる場合があります/);
  assert.match(text, /DESCRIPTION:出演メンバー未発表\\n出典: https:\/\/www\.akb48\.co\.jp\/theater\\n※出演メンバーは変更になる場合があります/);
  assert.match(text, /DTSTART:20261223T093000Z\r\nDTEND:20261223T113000Z/);
  assert.equal((text.match(/LOCATION:AKB48劇場（ドン・キホーテ秋葉原店8F）/g) ?? []).length, 2);
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  // 出演メンバーや生誕祭が変わっても、表記ゆれのある公演名でも UID は同じ
  const uid = (s) => buildAllShowsIcs(config.allShowsCalendar, [s], opts).replace(/\r\n /g, '').match(/UID:(.+)/)[1];
  assert.equal(uid(shows[0]), uid({ ...shows[0], tag: null, cast: ['A'] }));
  assert.equal(uid({ ...shows[0], title: '「16期生デビュー10周年公演」公演' }), uid({ ...shows[0], title: '16期生デビュー10周年公演' }));
  assert.notEqual(uid(shows[0]), uid({ ...shows[0], hour: 13, minute: 0 }));
  assert.match(uid(shows[1]), /^all-20261228-1830-/);
});

test('全公演カレンダーの色は推しメンのカレンダー・申込締切カレンダーと違う', () => {
  const colors = [...config.calendars.map((c) => c.color), config.deadlineCalendar.color].map((c) => c.toUpperCase());
  assert.ok(!colors.includes(config.allShowsCalendar.color.toUpperCase()));
  assert.equal(config.allShowsCalendar.id, 'all-shows');
});

test('全公演: 「公演内容未定」（00:00）は終日の予定にし、公演名が決まったらその日の古い予定は消す', () => {
  const top = 'https://www.akb48.co.jp/';
  const first = buildAllShows([], [{ year: 2026, month: 12, day: 28, hour: 0, minute: 0, title: '公演内容未定', sourceUrl: top }]);
  assert.deepEqual(first.shows.map(allFmt), ['12/28 --:-- 公演内容未定 未発表']);
  const previous = updateAllShows([], first.shows, first.covered);
  const second = buildAllShows([], [{ year: 2026, month: 12, day: 28, hour: 18, minute: 30, title: '「RESET」公演', sourceUrl: top }]);
  assert.deepEqual(updateAllShows(previous, second.shows, second.covered).map(allFmt), ['12/28 18:30 「RESET」公演 未発表']);
});

test('全公演: 出演メンバーが読めない公演は、推しメンのカレンダーの記録（events.json）の出演メンバー全員で補う', () => {
  const { shows, covered } = buildAllShows([], [
    { year: 2026, month: 12, day: 9, hour: 18, minute: 30, title: '「ここからだ」公演', sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 10, hour: 18, minute: 30, title: '「RESET」公演', sourceUrl: 'https://www.akb48.co.jp/' },
  ]);
  const events = [
    { year: 2026, month: 12, day: 9, hour: 18, minute: 30, title: '「ここからだ」公演', members: ['伊藤百花'], cast: ['A', '伊藤百花', 'B'], applyUrl: 'https://akb48.zaiko.io/ja/e/k1209', tag: null, sourceUrl: 'https://www.akb48.co.jp/' },
    { year: 2026, month: 12, day: 10, hour: null, minute: null, title: '握手会', members: ['伊藤百花'], kind: 'event', cast: ['X'] },
  ];
  const merged = updateAllShows([], shows, covered, events);
  assert.deepEqual(merged.map(allFmt), ['12/9 18:30 「ここからだ」公演 3', '12/10 18:30 「RESET」公演 未発表']);
  assert.deepEqual(merged[0].cast, ['A', '伊藤百花', 'B']);
  assert.equal(merged[0].applyUrl, 'https://akb48.zaiko.io/ja/e/k1209');
});

test('全公演: 開演時刻つきで読めた但し書き（「<2回目> 17:30開演 女性限定公演」）はその回にだけ付ける', () => {
  const cast = (hour, minute) => ({ year: 2026, month: 12, day: 6, hour, minute, title: '「ここからだ」公演', names: ['A'], applyUrl: null, deadlines: [], tag: '<2回目> 17:30開演 女性限定公演', kind: 'single', sourceUrl: '' });
  const { shows } = buildAllShows([cast(13, 0), cast(17, 30)], []);
  assert.deepEqual(shows.map(allFmt), ['12/6 13:00 「ここからだ」公演 1', '12/6 17:30 「ここからだ」公演【女性限定公演】 1']);
});

// ---- リミスタのサイン会（https://www.akb48.co.jp/news/detailpage/504430379）----
test('サイン会: 推しメンが出る部ごとに、時刻付きの予定を1件ずつ作る（ペアの相手はメモに書く）', () => {
  const url = 'https://www.akb48.co.jp/news/detailpage/504430379';
  const lines = fixture('signing-notice-0214.txt');
  const now = new Date('2026-12-23T00:00:00Z');
  const got = extractArticleEvents(lines, { today: now, sourceUrl: url, members });
  const hm = (h, m) => `${h}:${String(m).padStart(2, '0')}`;
  assert.deepEqual(got.map((e) => [`${e.year}/${e.month}/${e.day}`, `${hm(e.hour, e.minute)}-${hm(e.endHour, e.endMinute)}`, e.title, e.members.join('・')]), [
    ['2027/2/14', '9:00-10:15', '69thシングル リミスタインターネットサイン会 1部', '伊藤百花・奥本カイリ'],
    ['2027/2/14', '10:30-11:45', '69thシングル リミスタインターネットサイン会 2部', '伊藤百花・奥本カイリ'],
    ['2027/2/14', '13:30-14:45', '69thシングル リミスタインターネットサイン会 4部', '伊藤百花・奥本カイリ'],
    ['2027/2/14', '16:30-17:45', '69thシングル リミスタインターネットサイン会 6部', '渡邉葵心'],
    ['2027/2/14', '18:00-19:15', '69thシングル リミスタインターネットサイン会 7部', '渡邉葵心'],
    ['2027/2/14', '21:00-22:15', '69thシングル リミスタインターネットサイン会 9部', '渡邉葵心'],
  ]);
  assert.deepEqual(got.map((e) => e.note.split('\n').slice(0, -1)), [
    ['伊藤百花: ソロ', '奥本カイリ: ペアの相手 久保姫菜乃'],
    ['伊藤百花: ソロ', '奥本カイリ: ペアの相手 福岡聖菜'],
    ['伊藤百花: ペアの相手 工藤華純', '奥本カイリ: ペアの相手 岩立沙穂'],
    ['渡邉葵心: ペアの相手 丸山ひなた'],
    ['渡邉葵心: ペアの相手 髙橋舞桜'],
    ['渡邉葵心: ペアの相手 山口結愛'],
  ]);
  const ics = buildIcs(config.calendars[0], got, { now }).replace(/\r\n /g, '');
  assert.ok(ics.includes('DTSTART:20270214T000000Z') && ics.includes('DTEND:20270214T011500Z'));
  assert.ok(ics.includes('ペアの相手 久保姫菜乃') && ics.includes(`詳細: ${url}`));
  assert.equal(new Set(ics.match(/^UID:.*$/gm)).size, 6);
  // 手動で入れてあった終日の予定とは重ならない（公式から読めた方を使う）
  const manual = manualEvents(JSON.parse(readFileSync(new URL('./manual-events.json', import.meta.url), 'utf8')));
  const dropped = manual.filter((m) => !dropDuplicatedManual(got, manual).includes(m));
  assert.deepEqual(dropped.map((m) => m.title), ['AKB48 69thシングル リミスタインターネットサイン会']);
  // 手動の予定のメモとURLは、同じ推しメンが出る部に引き継ぐ。推しメンが違う部やほかの予定には付けない
  const [memo] = dropped;
  const carried = carryManualNotes(got, manual);
  assert.ok(carried.every((e) => e.manualNote === `${memo.note}\n${memo.detailUrl}`));
  assert.ok(buildIcs(config.calendars[0], carried, { now }).replace(/\r\n /g, '').includes(memo.detailUrl));
  assert.deepEqual(carryManualNotes(carried, []).map((e) => e.manualNote), Array(6).fill(null));
  const other = extractArticleEvents(lines, { today: now, sourceUrl: url, members: [{ name: '正鋳真優' }] });
  assert.ok(other.length === 3 && carryManualNotes(other, manual).every((e) => !e.manualNote));
  const plain = [{ ...got[0], session: undefined }];
  assert.deepEqual(carryManualNotes(plain, manual), plain);
});

test('サイン会: 二次受付の日付と出演者は、部の一覧がなくても予定にしない', () => {
  const lines = fixture('signing-notice-0214.txt');
  const from = lines.findIndex((l) => l.startsWith('■■ 二次受付'));
  assert.ok(from > 0 && lines.slice(from).some((l) => l.includes('伊藤百花')));
  assert.deepEqual(extractArticleEvents([...lines.slice(0, 3), ...lines.slice(from)], { today: new Date('2026-12-23T00:00:00Z'), members }), []);
});

// ---- 公演名に「」がない公演（https://ameblo.jp/akihabara48/entry-12988233044.html）----
test('スケジュール更新のお知らせ: 「」のない公演名と【出演メンバー・OG】の公演も読み、休館日・未定は入れない', () => {
  const casts = extractCasts(fixture('schedule-notice-2027-01.txt'), { today: new Date('2026-12-23T00:00:00Z') });
  assert.equal(casts.length, 19);
  const anniversary = casts.filter((c) => c.day === 13);
  assert.deepEqual(anniversary.map((c) => [c.year, c.month, c.hour, c.minute, c.title, c.names.length]), [
    [2027, 1, 14, 0, 'AKB48 13期生 15周年記念公演', 10],
    [2027, 1, 19, 0, 'AKB48 13期生 15周年記念公演', 10],
  ]);
  assert.equal(anniversary[0].names[0], '相笠萌');
  assert.deepEqual([...new Set(casts.map((c) => c.day))], [8, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 25, 26, 27, 28, 29]);
  const { shows } = buildAllShows(casts, []);
  assert.equal(shows.length, 19);
  assert.ok(shows.every((s) => !s.memberUnknown && !/休館日|未定/.test(s.title)));
});
