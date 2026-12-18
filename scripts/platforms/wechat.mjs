// 公众号：平台不公开粉丝数，没有可核验的免费涨粉榜。榜单用新榜公众号日榜（新榜指数，免登录接口），全站榜 = 24 个分类合并
// 按新榜指数排序、去掉时事 / 政务 / 企业。文章列表走新榜账号详情接口（要登录新榜）；没登录或接口失败时退到
// 百度 site:mp.weixin.qq.com 收录（按 __biz 认本人，只能找到一部分）。文案 = 文章页正文。

import crypto from 'node:crypto';

export const label = '公众号';

const GW = 'https://gw.newrank.cn';
const WWW = 'https://www.newrank.cn';
const TOKEN = '3b2f8f99af0545cc989cfae76477d9bf'; // 新榜前端包里的公开 N-Token
const DAY = 86_400_000;
const CST = 8 * 3_600_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cstISO = (ms) => new Date(ms + CST).toISOString().replace(/\.\d+Z$/, '+08:00');
const cstDay = (ms) => new Date(ms + CST).toISOString().slice(0, 10);
const num = (s) => {
  const m = String(s ?? '').replace(/[,+\s]/g, '').match(/^([\d.]+)(w|万)?$/i);
  return m ? Math.round(parseFloat(m[1]) * (m[2] ? 1e4 : 1)) : null;
};
const entities = (s) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- 榜单 ----------

// 新榜公众号日榜的分类（请求体 rank_name_group / rank_name，取自新榜前端）。另加两个：
// 互联网 = 新榜「创业」分类（36氪、钛媒体、刘润……）；母婴育儿 = 全部分类合并后按名字和简介关键词筛
const NATIVE = {
  资讯: '文化 百科 健康 时尚 美食 乐活 旅行 幽默 情感 体娱 美体 文摘 时事 政务',
  生活: '民生 财富 科技 创业 汽车 楼市 职场 教育 学术 企业',
};
export const CATEGORIES = {
  ...Object.fromEntries(Object.entries(NATIVE).flatMap(([group, names]) => names.split(' ').map((name) => [name, { group, name }]))),
  互联网: { group: '生活', name: '创业', note: '取新榜「创业」分类' },
  母婴育儿: { keyword: /育儿|母婴|宝宝|宝妈|妈妈|孕|带娃|亲子|早教|辅食|奶粉|儿童|父母|家长/, note: '按简介关键词筛出' },
};
// 机构为主的分类：这几个分类榜上的号记作机构（精选会跳过）；全站榜再去掉民生（地方新闻号居多）。
// 其余分类新榜不给认证类型，交给精选按名字判断
const ORG = ['时事', '政务', '企业'];
const SITE_SKIP = [...ORG, '民生'];

async function rankList(ctx, date, group, name) {
  await sleep(500);
  const j = await ctx.http.json(`${GW}/api/main/xdnphb/main/v1/day/rank`, {
    method: 'POST',
    headers: { 'N-Token': TOKEN, 'Content-Type': 'application/x-www-form-urlencoded', Origin: WWW, Referer: `${WWW}/` },
    body: new URLSearchParams({ start: date, end: date, rank_name: name, rank_name_group: group }),
  });
  if (!j.success) throw new Error(`新榜公众号日榜返回 ${JSON.stringify(j).slice(0, 120)}`);
  return Array.isArray(j.value) ? j.value : j.value?.datas ?? [];
}

// 榜期：查榜接口要登录，所以从昨天往前逐天试，第一期有数据的就是最新一期；一轮内各榜共用
let latest;
async function latestList(ctx, group, name) {
  const today = cstDay(Date.now());
  const days = latest ? [latest] : [1, 2, 3, 4, 5].map((n) => cstDay(Date.parse(today) - n * DAY));
  for (const date of days) {
    const rows = await rankList(ctx, date, group, name);
    if (rows.length) return { date: (latest = date), rows };
  }
  throw new Error(latest ? `新榜公众号日榜 ${latest} 期「${name}」没有数据` : '新榜公众号日榜近 5 天都没有数据');
}

export async function board(ctx, { category } = {}) {
  const c = category == null ? {} : CATEGORIES[category];
  if (!c) throw new Error(`新榜公众号日榜没有「${category}」这个分类（可选：${Object.keys(CATEGORIES).join('、')}）`);
  let date, rows;
  if (c.group) {
    ({ date, rows } = await latestList(ctx, c.group, c.name));
  } else {
    // rank_name_group=全部 返回 24 个分类各前 100 名
    ({ date, rows } = await latestList(ctx, '全部', '总排名'));
    const skip = new Set();
    for (const name of SITE_SKIP) for (const x of await rankList(ctx, date, CATEGORIES[name].group, name)) skip.add(x.uuid);
    rows = rows.filter((x) => !skip.has(x.uuid) && (!c.keyword || c.keyword.test(`${x.name} ${x.description}`)))
      .sort((x, y) => y.log1p_mark - x.log1p_mark);
  }
  return {
    date,
    period: `热度日榜${category ? `·${category}` : ''}（新榜指数，非涨粉${c.note ? `，${c.note}` : ''}）`,
    url: `${WWW}/ranklist`,
    entries: rows.slice(0, ctx.opts.top).map((x, i) => ({
      rank: c.group ? +x.a : i + 1,
      name: x.name,
      gain: null, // 公众号不公开粉丝数
      followers: null,
      ref: {
        id: x.uuid, account: x.account, biz: x.biz_info,
        org: ORG.includes(c.name) || null,
        index: +(+x.log1p_mark).toFixed(1),
        // 榜期当天：发布次数 / 文章数、总阅读、头条阅读、平均阅读、最高阅读、总点赞、总在看（阅读 10 万以上记作 100000）
        day: { posts: +x.b, articles: +x.c, reads: +x.d, top_reads: +x.h, avg_reads: +x.f, max_reads: +x.i, likes: +x.article_pre_like, looks: +x.g },
      },
    })),
  };
}

// ---------- 文章列表 ----------

// 新榜登录态：一轮查一次。getLoginUser 未登录返回 value=-999
let login;
let newrankDown = null; // 新榜文章接口失败过就记下原因，本轮其余账号直接走百度
async function newrankCookie(ctx) {
  if (!login) {
    const cookie = await (await ctx.browser()).cookieHeader('gw.newrank.cn');
    const j = await ctx.http.json(`${GW}/api/internalUser/nr/user/info/getLoginUser?n-token=${TOKEN}`, {
      headers: { Cookie: cookie, Origin: WWW, Referer: `${WWW}/` },
    }).catch(() => null);
    login = { cookie, ok: /(^|; )token=/.test(cookie) && j?.value != null && j.value !== -999 };
    if (!login.ok) ctx.log('新榜文章列表不可确认，改用百度收录（只找得到一部分）');
  }
  return login.ok ? login.cookie : null;
}

const idOf = (url) => {
  const u = new URL(url);
  return u.searchParams.get('sn') || u.pathname.split('/s/')[1] || crypto.createHash('md5').update(url).digest('hex').slice(0, 16);
};

// 新榜账号详情的文章列表（RSSHub newrank 路由同款签名）：近一周左右的文章，带阅读、在看
async function newrankArticles(ctx, account, cookie) {
  await sleep(1000);
  const nonce = [...crypto.randomBytes(9)].map((b) => '0123456789abcdef'[b % 16]).join('');
  const xyz = crypto.createHash('md5').update(`/xdnphb/detail/v1/rank/article/lists?AppKey=joker&account=${account}&nonce=${nonce}`).digest('hex');
  const res = await ctx.http.request(`${GW}/api/wechat/xdnphb/detail/v1/rank/article/lists`, {
    method: 'POST',
    headers: { 'N-Token': TOKEN, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', Origin: WWW, Referer: `${WWW}/` },
    body: new URLSearchParams({ account, nonce, xyz }),
  });
  const j = await res.json().catch(() => null);
  const v = j?.value;
  if (!v?.articles && !v?.realTimeArticles) throw new Error(`新榜文章接口返回 HTTP ${res.status} ${j?.msg ?? ''}`.trim());
  const seen = new Set();
  const all = [...(v.realTimeArticles ?? []), ...(v.articles ?? [])].flat(Infinity).filter(Boolean);
  const list = all.filter((x) => /^https?:/.test(x.url ?? '') && !seen.has(x.url) && seen.add(x.url));
  if (all.length && !list.length) throw new Error('新榜返回的文章没有链接，原因待核');
  return list.map((x) => {
    const url = x.url.replace(/^http:/, 'https:').replace(/#.*$/, '');
    return {
      id: idOf(url), url, title: x.title ?? '', type: 'note',
      published_at: x.publicTime ? cstISO(Date.parse(`${x.publicTime.replace(' ', 'T')}+08:00`)) : null,
      duration: null,
      // 新榜的 likeCount 是「在看」；公众号没有播放，阅读记在 plays
      metrics: { plays: num(x.clicksCount), likes: num(x.likeCount), comments: null, collects: null, shares: null },
      desc: null,
      media: null,
    };
  });
}

// 百度收录兜底：site:mp.weixin.qq.com + 时间筛选，先搜 __biz、没有再搜名字，链接里 __biz 等于本号的才算。百度出验证码后本轮不再用
let baiduBlocked = null;
async function baiduArticles(ctx, name, biz, start, end) {
  if (!biz) throw new Error('没有 __biz，免登录认不出本人的文章');
  for (const q of [biz, name]) {
    const list = await baiduSearch(ctx, q, biz, start, end);
    if (list.length) return list;
  }
  return [];
}

async function baiduSearch(ctx, q, biz, start, end) {
  if (baiduBlocked) throw new Error(baiduBlocked);
  await sleep(3000 + Math.random() * 2000);
  const gpc = `stf=${Math.floor(start / 1000)},${Math.floor(end / 1000)}|stftype=1`;
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(`site:mp.weixin.qq.com ${q}`)}&gpc=${encodeURIComponent(gpc)}&rn=50`;
  const page = await (await ctx.browser()).open(url, { waitMs: 1500 });
  let r;
  try {
    r = await page.eval(`(() => ({ title: document.title, rows: [...document.querySelectorAll('#content_left > div[mu]')].map((d) => ({
      url: d.getAttribute('mu'), title: d.querySelector('h3')?.innerText ?? '',
      when: (d.innerText.match(/\\d{4}年\\d{1,2}月\\d{1,2}日|\\d+(?:天|小时|分钟)前|昨天|前天/) || [''])[0] })) }))()`);
  } finally {
    await page.close();
  }
  if (/安全验证/.test(r.title)) throw new Error((baiduBlocked = '百度出了安全验证，本轮不再用百度找文章'));
  const now = Date.now();
  const when = (s) => {
    const m = s.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (m) return Date.parse(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T00:00:00+08:00`);
    const n = s.match(/(\d+)(天|小时|分钟)前/);
    if (n) return now - +n[1] * { 天: DAY, 小时: 3_600_000, 分钟: 60_000 }[n[2]];
    return { 昨天: now - DAY, 前天: now - 2 * DAY }[s] ?? null;
  };
  const seen = new Set();
  return r.rows.filter((x) => {
    try { return new URL(x.url).searchParams.get('__biz') === biz && !seen.has(idOf(x.url)) && seen.add(idOf(x.url)); } catch { return false; }
  }).map((x) => {
    const t = when(x.when);
    return {
      id: idOf(x.url), url: x.url, title: x.title.replace(/\s+/g, ' ').trim(), type: 'note',
      published_at: t ? cstISO(t) : null, // 百度只给到日；取文案时按文章页改成精确时间
      duration: null,
      metrics: { plays: null, likes: null, comments: null, collects: null, shares: null },
      desc: null,
      media: null,
    };
  });
}

// 新榜只返回近期样本，百度只覆盖已收录文章。仅当列表确实覆盖起点才可能完整。
export function articleWindow(list, start, end, source) {
  const times = list.map((w) => Date.parse(w.published_at));
  const works = list.filter((_, i) => times[i] >= start && times[i] <= end);
  const incomplete = source === 'baidu' || !works.length || !times.some((t) => t <= start)
    || times.some((t) => !Number.isFinite(t));
  return { works, works_source: source, incomplete };
}

export async function works(ctx, entry, board) {
  const end = Date.parse(`${board.date}T23:59:59+08:00`);
  const start = end + 1000 - (ctx.opts.window + 1) * DAY;
  const { account, biz } = entry.ref;
  const name = entry.ref.nickname ?? entry.name;
  let list, note = '';
  const cookie = account && !newrankDown && (await newrankCookie(ctx));
  if (cookie) {
    try {
      list = await newrankArticles(ctx, account, cookie);
    } catch (e) {
      // 2026-11 起这个接口对所有人回 503「服务暂时不可用」；失败一次本轮就不再试
      newrankDown = `新榜文章列表失败（${e.message}），改用百度收录，可能不全`;
    }
  }
  if (newrankDown) note = newrankDown;
  const from = list ? '新榜' : '百度';
  list ??= await baiduArticles(ctx, name, biz, start, end);
  const result = articleWindow(list, start, end, from === '新榜' ? 'newrank' : 'baidu');
  if (from === '新榜' && result.incomplete) note = '新榜仅提供近期文章，取数窗口可能不全';
  if (from === '百度' && !note) note = '新榜文章列表未取得，来自百度收录，可能不全';
  ctx.log(`${entry.name}：${from}文章 ${list.length} 篇，窗口内 ${result.works.length} 篇`);
  return {
    // id 用 __biz（榜单和文章链接都有，微信号可能改）；主页链接：新榜账号详情（登录后可看），关注账号没有新榜 uuid 就用微信号
    creator: {
      id: biz ?? account, name, followers: null, org: entry.ref.org ?? null,
      url: entry.ref.id ? `${WWW}/profile/gongzhonghao/${entry.ref.id}` : account ? `${WWW}/new/?account=${account}` : null,
    },
    ...result,
    note,
  };
}

// ---------- 文案 ----------

// 文章页：永久链接（__biz/mid/idx/sn）直接 HTTP 就能取；搜狗那种临时链接或偶发的「环境异常」验证页，
// 改在无头 Chrome 里打开（带日常 Chrome 的 mp.weixin.qq.com Cookie）
async function article(ctx, url) {
  const res = await ctx.http.request(url);
  const h = await res.text();
  if (!/wappoc_appmsgcaptcha|环境异常/.test(res.url + h.slice(0, 5000))) {
    const body = h.match(/id="js_content"[^>]*>([\s\S]*?)<\/div>\s*<script/)?.[1] ?? '';
    const text = entities(body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|section|h\d|li|blockquote)>/gi, '\n').replace(/<[^>]+>/g, ''));
    return {
      title: entities(h.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? ''),
      ct: +h.match(/var ct = "(\d+)"/)?.[1] || null,
      biz: h.match(/var biz = "[^"]*" \|\| "([^"]+)"/)?.[1] ?? h.match(/var biz = "([^"]+)"/)?.[1] ?? null,
      account: h.match(/alias: '([^']+)'/)?.[1] || h.match(/var user_name = "([^"]+)"/)?.[1] || null,
      nickname: entities(h.match(/var nickname = htmlDecode\("([^"]*)"\)/)?.[1] ?? ''),
      text: text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n') || entities(h.match(/var msg_desc = htmlDecode\("([^"]*)"\)/)?.[1] ?? ''),
      gone: /该内容已被发布者删除|此内容因违规无法查看|内容已删除/.test(h.slice(0, 20000)),
    };
  }
  const page = await (await ctx.browser()).open(url, { waitMs: 0 });
  try {
    await page.waitFor(`window.biz && document.querySelector('#js_content')?.innerText.trim() || /wappoc_appmsgcaptcha/.test(location.href)`, 15_000).catch(() => null);
    const r = await page.eval(`({ blocked: /wappoc_appmsgcaptcha/.test(location.href), title: document.querySelector('meta[property="og:title"]')?.content ?? '',
      ct: +window.ct || null, biz: window.biz || null, account: window.alias || window.user_name || null, nickname: window.nickname || '',
      text: (document.querySelector('#js_content')?.innerText ?? '').split('\\n').map((l) => l.trim()).filter(Boolean).join('\\n') })`);
    if (r.blocked) throw new Error('公众号文章页要求验证（环境异常），稍后重跑');
    return r;
  } finally {
    await page.close();
  }
}

export async function copy(ctx, work) {
  const a = await article(ctx, work.url);
  if (a.gone) throw new Error('文章已删除或违规不可见');
  if (a.title) work.title = a.title;
  if (a.ct) work.published_at = cstISO(a.ct * 1000);
  if (!a.text) throw new Error('文章页没有正文');
  return { source: 'text', text: a.text };
}

// 关注账号：给这个号任意一篇文章的链接（mp.weixin.qq.com/s…），或新榜详情页链接（newrank.cn/new/?account=微信号）
export async function parseUrl(ctx, url) {
  const u = new URL(url);
  if (/(^|\.)newrank\.cn$/.test(u.hostname) && u.searchParams.get('account')) return { account: u.searchParams.get('account') };
  if (u.hostname !== 'mp.weixin.qq.com') throw new Error('公众号只支持文章链接（mp.weixin.qq.com/s…）或新榜详情页链接');
  // 不带 chksm 的长链接常被要求验证；链接里有 __biz 就够认人，页面打不开只是少了昵称和微信号
  const a = await article(ctx, url).catch((e) => (u.searchParams.get('__biz') ? {} : Promise.reject(e)));
  const biz = a.biz || u.searchParams.get('__biz');
  if (!biz) throw new Error('文章页里没找到公众号 __biz');
  return { biz, ...(a.account ? { account: a.account } : {}), ...(a.nickname ? { nickname: a.nickname } : {}) };
}
