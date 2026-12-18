// 抖音：飞瓜日涨粉榜（免登录 HTTP）→ 飞瓜详情页拿 uid 和逐日涨粉 → 换成 sec_uid（缓存 → 直播用户接口 → 浏览器搜抖音号）
// → 浏览器打开创作者主页读作品列表（aweme/post 接口）→ 文案 = 简介 + 视频转写。
import { workList } from '../lib/source.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { cooldown, cooldownNote, trip } from '../lib/cooldown.mjs';

export const label = '抖音';

const FG = 'https://dy3.feigua.cn';
const DAY = 86_400_000;
const CST = 8 * 3_600_000;

// 飞瓜榜单分类（URL 里的数字）；默认 0 = 全站。--board douyin:教育校园 之类按名字取
export const CATEGORIES = { 全部: 0, 亲子: 3, 教育校园: 13, 母婴: 21, 情感: 11, 职场: 34, 生活记录: 26, 医疗健康: 10, 科技: 30, 科普: 31, 财经: 37 };
const rankUrl = (ymd, cat = 0) => `${FG}/rank/fans/${cat}/day/${ymd}.html`;
const unescape = (s) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
// '71.6w' → 716000；'-' 等认不出的给 null
const num = (s) => {
  const m = String(s).trim().match(/^([\d.]+)\s*(w|万|亿)?$/i);
  return m ? Math.round(parseFloat(m[1]) * ({ w: 1e4, 万: 1e4, 亿: 1e8 }[m[2]?.toLowerCase()] ?? 1)) : null;
};
// 北京时间的 ISO 串，便于直接按前 10 位取日期
const cstISO = (ms) => new Date(ms + CST).toISOString().replace('Z', '+08:00');

// 飞瓜对未发布的日期不报错，而是把最新一期的数据套上所请求日期返回。
// 但页面的日期下拉 #dateSel 只列已发布的期次（第一项最新），真实那一期在列表里会带 class="active"。
function periods(html) {
  const ul = html.match(/id="dateSel"[\s\S]*?<\/ul>/)?.[0] ?? '';
  return [...ul.matchAll(/<li([^>]*)>\s*<a href="\/rank\/fans\/\d+\/day\/(\d{8})\.html"/g)]
    .map(([, attr, ymd]) => ({ ymd, active: /active/.test(attr) }));
}

export async function board(ctx, { category } = {}) {
  const cat = category == null ? 0 : CATEGORIES[category];
  if (cat == null) throw new Error(`飞瓜没有「${category}」这个分类（可选：${Object.keys(CATEGORIES).join('、')}）`);
  const rankUrl_ = (ymd) => rankUrl(ymd, cat);
  // 先猜昨天（北京时间）；没发布就跟着下拉列表的第一项走
  const guess = cstISO(Date.now() - DAY).slice(0, 10).replaceAll('-', '');
  let html = await ctx.http.text(rankUrl_(guess));
  const latest = periods(html)[0]?.ymd;
  if (!latest) throw new Error('飞瓜榜单页里没找到期次列表，页面结构可能变了');
  if (latest !== guess) {
    ctx.log(`飞瓜 ${guess} 期还没发布，改取最新一期 ${latest}`);
    html = await ctx.http.text(rankUrl_(latest));
  }
  if (!periods(html).find((p) => p.active && p.ymd === latest)) throw new Error(`飞瓜 ${latest} 期页面没有标记为当前期，无法确认榜期`);

  const tbody = html.match(/<tbody id="js-blogger-container">([\s\S]*?)<\/tbody>/)?.[1] ?? '';
  const entries = [];
  for (const [, tr] of tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const rank = tr.match(/class="rank[^"]*">\s*(\d+)/)?.[1];
    const name = tr.match(/person-publicnum[\s\S]*?<span>([\s\S]*?)<\/span>/)?.[1];
    const detail = tr.match(/href="(\/bloggeropen\/[0-9A-Fa-f]+)"/)?.[1];
    const [gain, followers] = [...tr.matchAll(/<td>([^<]*)<\/td>/g)].map((m) => m[1]);
    if (rank && name && detail) entries.push({ rank: +rank, name: unescape(name), gain: num(gain), followers: num(followers), ref: { detail: FG + detail } });
  }
  if (!entries.length) throw new Error(`飞瓜 ${latest} 期榜单没解析出条目`);
  return {
    date: `${latest.slice(0, 4)}-${latest.slice(4, 6)}-${latest.slice(6)}`,
    period: cat ? `日榜·${category}` : '日榜',
    url: rankUrl_(latest),
    entries: entries.slice(0, ctx.opts.top),
  };
}

// 飞瓜详情页：抖音 uid、抖音号（未设置时是短 id）、昵称、近 90 天逐日涨粉（x 是北京时间零点）；没有 sec_uid
async function feiguaProfile(ctx, url) {
  const html = await ctx.http.text(url);
  const pick = (re) => html.match(re)?.[1];
  const uid = pick(/data-uid="(\d+)"/) ?? pick(/iesdouyin\.com\/share\/user\/(\d+)/);
  if (!uid) throw new Error(`飞瓜详情页没有抖音 uid：${url}`);
  let fansInc = [];
  try { fansInc = JSON.parse(pick(/var fansInc90 = (\[[^\]]*\])/)); } catch {}
  return { uid, douyinId: pick(/抖音号：<span>([^<]+)<\/span>/)?.trim(), nickname: unescape(pick(/data-nickname="([^"]*)"/) ?? ''), fansInc };
}

function peakDay(fansInc, board, window) {
  const end = Date.parse(`${board.date}T00:00:00+08:00`);
  let peak = null;
  for (const { x, y } of fansInc) {
    if (x >= end - window * DAY && x <= end && !(peak?.gain >= y)) peak = { date: cstISO(x).slice(0, 10), gain: y };
  }
  return peak;
}

const SEARCH = /aweme\/v1\/web\/discover\/search/;
const POST = /aweme\/v1\/web\/aweme\/post/;

// uid → sec_uid。直播的用户接口按 uid 直接给 sec_uid，纯 HTTP、免登录；搜索只作后备（搜多了会触发验证码）。
// 结果按 uid 缓存在 <out>/cache/douyin_sec_uid.json，同一作者再上榜就不用再找。
async function resolveSecUid(ctx, fg, entry) {
  const file = path.join(ctx.opts.out, 'cache', 'douyin_sec_uid.json');
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (cache[fg.uid]) return { secUid: cache[fg.uid] };

  let found;
  try {
    const { data } = await ctx.http.json(`https://live.douyin.com/webcast/user/?aid=6383&target_uid=${fg.uid}`);
    if (data?.id_str === fg.uid && data.sec_uid) found = { secUid: data.sec_uid, followers: data.follow_info?.follower_count };
    else ctx.log(`直播用户接口没有 uid=${fg.uid} 的 sec_uid，改用搜索`);
  } catch (e) {
    ctx.log(`直播用户接口失败（${e.message}），改用搜索`);
  }
  found ??= await searchUser(ctx, fg, entry);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...cache, [fg.uid]: found.secUid }, null, 1));
  return found;
}

// 浏览器里按抖音号（退而按昵称）搜用户，只认 uid 完全一致的那个。失败时说清是没登录、验证码还是没搜到。
async function searchUser(ctx, fg, entry) {
  const session = await ctx.browser();
  if (!(await session.cookieHeader('www.douyin.com')).includes('sessionid=')) {
    throw new Error('抖音搜索需要登录，日常 Chrome 里抖音没登录（登录 douyin.com 后重跑）');
  }
  for (const q of [fg.douyinId, fg.nickname || entry.name].filter(Boolean)) {
    const page = await session.open(`https://www.douyin.com/search/${encodeURIComponent(q)}?type=user`, { capture: [SEARCH], waitMs: 0 });
    try {
      const res = await page.waitFor(() => page.responses.find((r) => SEARCH.test(r.url)), 20_000).catch(() => null);
      const body = res?.body && typeof res.body === 'object' ? res.body : null;
      const nil = body?.search_nil_info?.search_nil_type ?? '';
      if (body && !body.status_code && !/verify/.test(nil)) {
        const user = body.user_list?.map((u) => u.user_info).find((u) => String(u?.uid) === fg.uid);
        if (user?.sec_uid) return { secUid: user.sec_uid, followers: user.follower_count };
        continue;
      }
      // 被拦下了：分清是验证码还是别的
      const captcha = /verify/.test(nil) || await page.eval(`[...document.querySelectorAll('[id*=captcha],[class*=captcha],iframe')]
        .some((e) => !/nocaptcha/.test(e.id + (e.src || '')) && /captcha|verify/i.test(e.id + e.className + (e.src || '')))`).catch(() => false);
      if (captcha) { trip('douyin', 6, '搜索弹了验证码'); throw new Error('抖音搜索弹了验证码（搜索风控），6 小时内不再访问抖音；急用就在日常 Chrome 里打开抖音搜一次、过掉验证后删掉 ~/.agent-chrome/cooldown/douyin.json 重跑'); }
      if (!res) throw new Error(`抖音搜索“${q}”20 秒没有响应`);
      throw new Error(`抖音搜索被拦截（${body ? `status_code=${body.status_code} ${body.status_msg ?? ''}`.trim() : '接口返回空响应'}），多半是搜索风控，隔几小时再跑`);
    } finally {
      await page.close();
    }
  }
  throw new Error(`抖音搜索抖音号 ${fg.douyinId ?? '（无）'} 和昵称都没有 uid=${fg.uid} 的账号`);
}

export async function works(ctx, entry, board) {
  const cd = cooldown('douyin');
  if (cd) throw new Error(`抖音风控熔断中（${cooldownNote(cd)}）`);
  // 关注账号（专精里的 accounts）：entry.ref.secUid 来自主页链接，不走飞瓜
  if (entry.ref?.secUid) return userWorks(ctx, entry, board);
  const fg = await feiguaProfile(ctx, entry.ref.detail);
  const { secUid, followers } = await resolveSecUid(ctx, fg, entry);

  // 作品列表按发布时间倒序（置顶的排最前），首屏会自己连着加载两三页。
  // 发得勤的号第一页可能全是榜期之后的作品，所以沿用首屏自己加载的后续页，碰到榜期就停，最多 3 页。
  const url = `https://www.douyin.com/user/${secUid}`;
  const end = Date.parse(`${board.date}T23:59:59.999+08:00`);
  const start = end + 1 - (ctx.opts.window + 1) * DAY;
  const session = await ctx.browser();
  const page = await session.open(url, { capture: [POST], waitMs: 0 });
  const list = [];
  let used = 0;
  let more = false;
  try {
    const posts = () => page.responses.filter((r) => r.body && typeof r.body === 'object');
    for (let i = 0; i < 3; i++) {
      if (i && !posts()[i]) await page.eval('window.scrollTo(0, document.documentElement.scrollHeight)').catch(() => {});
      const res = await page.waitFor(() => posts()[i], i ? 10_000 : 20_000).catch(() => null);
      if (!i && !res) throw new Error('主页没有返回作品列表（可能是私密账号或出了验证码）');
      if (!i && res.body.status_code !== 0) throw new Error(`作品接口返回 status_code=${res.body.status_code}`);
      if (res?.body.status_code !== 0) break;
      if (i && !Array.isArray(res.body.aweme_list)) break; // 保留已取页，more 仍为真
      list.push(...workList(res.body.aweme_list, '抖音', 'create_time'));
      used++;
      more = !!res.body.has_more;
      const oldest = Math.min(...list.filter((a) => !a.is_top).map((a) => a.create_time * 1000));
      if (!res.body.has_more || oldest <= end) break;
    }
  } finally {
    await page.close();
  }

  const inWindow = list.filter((a) => a.create_time * 1000 >= start && a.create_time * 1000 <= end);
  const own = list.find((a) => String(a.author?.uid) === fg.uid)?.author; // 共创作品的作者可能是别的号
  const earliest = Math.min(...list.filter((a) => !a.is_top).map((a) => a.create_time * 1000));
  ctx.log(`${entry.name}：主页取了 ${used} 页 ${list.length} 条，窗口内 ${inWindow.length} 条`);
  return {
    creator: { id: fg.uid, name: own?.nickname || fg.nickname || entry.name, url, followers: followers ?? entry.followers, org: orgOf(own) },
    works: inWindow.map(toWork),
    note: more && earliest > start ? `主页只取了 ${used} 页，窗口内至少 ${inWindow.length} 条` : '',
    peak: peakDay(fg.fansInc, board, ctx.opts.window),
  };
}

// 主页链接 → sec_uid。短链 v.douyin.com/xxx 跟随跳转后再取
export async function parseUrl(ctx, url) {
  let u = url.trim();
  if (/v\.douyin\.com|iesdouyin\.com\/share/.test(u)) {
    const res = await ctx.http.request(u, { redirect: 'manual' });
    u = res.headers.get('location') || u;
  }
  const secUid = u.match(/\/user\/([\w-]{20,})/)?.[1] ?? u.match(/sec_uid=([\w-]{20,})/)?.[1];
  if (!secUid) throw new Error('认不出抖音主页链接（要 douyin.com/user/ 开头的主页地址，或主页分享出来的 v.douyin.com 短链）');
  return { secUid };
}

// 指定账号：直接开主页取作品列表（和榜单路径同一套翻页逻辑），作者资料取自作品里的 author
async function userWorks(ctx, entry, board) {
  const { secUid } = entry.ref;
  const url = `https://www.douyin.com/user/${secUid}`;
  const end = Date.parse(`${board.date}T23:59:59.999+08:00`);
  const start = end + 1 - (ctx.opts.window + 1) * DAY;
  const page = await (await ctx.browser()).open(url, { capture: [POST], waitMs: 0 });
  const list = [];
  let more = false, used = 0;
  try {
    const posts = () => page.responses.filter((r) => r.body && typeof r.body === 'object');
    for (let i = 0; i < 3; i++) {
      if (i && !posts()[i]) await page.eval('window.scrollTo(0, document.documentElement.scrollHeight)').catch(() => {});
      const res = await page.waitFor(() => posts()[i], i ? 10_000 : 20_000).catch(() => null);
      if (!i && !res) throw new Error('主页没有返回作品列表（可能是私密账号或出了验证码）');
      if (!i && res.body.status_code !== 0) throw new Error(`作品接口返回 status_code=${res.body.status_code}`);
      if (res?.body.status_code !== 0) break;
      if (i && !Array.isArray(res.body.aweme_list)) break; // 保留已取页，more 仍为真
      list.push(...workList(res.body.aweme_list, '抖音', 'create_time'));
      used++;
      more = !!res.body.has_more;
      const oldest = Math.min(...list.filter((a) => !a.is_top).map((a) => a.create_time * 1000));
      if (!res.body.has_more || oldest <= start) break;
    }
  } finally {
    await page.close();
  }
  const own = list.find((a) => a.author?.sec_uid === secUid)?.author ?? list[0]?.author;
  // 作品里的 author 不带粉丝数，用直播的用户接口按 uid 补（免登录 HTTP，和 resolveSecUid 同一个接口）
  let followers = own?.follower_count || null;
  if (!followers && own?.uid) {
    try {
      const { data } = await ctx.http.json(`https://live.douyin.com/webcast/user/?aid=6383&target_uid=${own.uid}`);
      followers = data?.follow_info?.follower_count ?? null;
    } catch (e) { ctx.log(`${entry.name} 粉丝数取不到（${e.message}）`); }
  }
  const inWindow = list.filter((a) => a.create_time * 1000 >= start && a.create_time * 1000 <= end);
  const earliest = Math.min(...list.filter((a) => !a.is_top).map((a) => a.create_time * 1000));
  ctx.log(`${entry.name}：主页取了 ${used} 页 ${list.length} 条，窗口内 ${inWindow.length} 条`);
  return {
    creator: { id: own?.uid ? String(own.uid) : secUid, name: own?.nickname || entry.name, url, followers, org: orgOf(own) },
    works: inWindow.map(toWork),
    note: more && earliest > start ? `主页只取了 ${used} 页，窗口内至少 ${inWindow.length} 条` : '',
  };
}

// 蓝 V（企业、机构、媒体、政务）的作品 author 带 enterprise_verify_reason；黄 V（个人认证）是 custom_verify，没认证两项都空
const orgOf = (author) => (author ? !!author.enterprise_verify_reason : null);

function toWork(a) {
  const st = a.statistics ?? {};
  const v = a.video ?? {};
  // 图文、文章的 video 字段里只有配乐，时长为 0
  const isNote = !(v.duration > 0);
  // 转写只要声音：有单独音轨（dash 视频）就用最小的音轨，否则用码率最低的 mp4（dash 档没有声音）
  const byRate = (key) => (x, y) => key(x) - key(y);
  const audio = [...(v.bit_rate_audio ?? [])].sort(byRate((x) => x.audio_meta?.bitrate))[0]?.audio_meta?.url_list?.main_url;
  const mp4 = (v.bit_rate ?? []).filter((b) => b.format !== 'dash').sort(byRate((b) => b.bit_rate))[0]?.play_addr?.url_list?.[0];
  const play = audio ?? mp4 ?? v.play_addr?.url_list?.[0];
  const desc = (a.desc || a.preview_title || '').trim();
  return {
    id: a.aweme_id,
    url: `https://www.douyin.com/${isNote ? 'note' : 'video'}/${a.aweme_id}`,
    title: a.item_title || desc.split('\n')[0].slice(0, 60),
    type: isNote ? 'note' : 'video',
    published_at: cstISO(a.create_time * 1000),
    duration: isNote ? null : Math.round(v.duration / 1000), // video.duration 是毫秒
    ...(a.risk_infos?.warn ? { sensitive: true } : {}), // 平台加了风险提示（「请勿模仿」之类）
    // 网页端拿不到别人作品的播放数（恒为 0），记为 null
    metrics: { plays: st.play_count || null, likes: st.digg_count ?? null, comments: st.comment_count ?? null, collects: st.collect_count ?? null, shares: st.share_count ?? null },
    desc,
    media: !isNote && play ? { url: play, headers: { Referer: 'https://www.douyin.com/' }, duration: v.duration / 1000 } : null,
  };
}

export async function copy(ctx, work) {
  if (!work.media?.url) {
    if (!work.desc) throw new Error('图文作品没有文字说明');
    return { source: 'text', text: work.desc };
  }
  // asr 没有人声时返回空串，这时只用简介
  const speech = (await ctx.asr(work.media.url, { headers: work.media.headers, language: 'zh' })).trim();
  if (!speech && !work.desc) throw new Error('没有简介，视频里也没有人声');
  if (!speech) return { source: 'text', text: work.desc };
  if (!work.desc) return { source: 'asr', text: speech };
  return { source: 'text+asr', text: `${work.desc}\n\n${speech}` };
}
