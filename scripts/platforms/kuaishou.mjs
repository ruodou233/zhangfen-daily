// 快手：磁力聚星（快手官方达人营销平台）「涨粉黑马榜」，免登录 HTTP，分垂类，每天 18 点更新
// → 榜单只给昵称、聚星 starId 和头像；头像文件名里编码了快手数字 userId
// → 快手所有网页入口（直播站、H5 分享页、新版主站）用数字 userId 开别人主页都要滑块验证码，用快手号开不用。
//   所以先换快手号：缓存 → 新快账号详情（需产品权限）→ 快手直播站站内搜索（要登录快手）
// → 按快手号在浏览器里打开快手直播站主页（免登录），页面接口给出 userId 复核身份、首屏作品
// → 代表作再开 www.kuaishou.com 作品页补描述和精确发布时间 → 文案 = 描述 + 视频转写。
import fs from 'node:fs';
import path from 'node:path';
import { checkSource, newrankError, problem, recordResult } from '../lib/source.mjs';
import { cooldown, cooldownNote, trip } from '../lib/cooldown.mjs';

export const label = '快手';

const LIVE = 'https://live.kuaishou.com';
const DAY = 86_400_000;
const CST = 8 * 3_600_000;
const PUBLIC = /live_api\/profile\/public/;
const USER = /live_api\/baseuser\/userinfo\/byid/;
const SEARCH = /live_api\/search\/author/;

// 涨粉黑马榜：hotId 104，starType 1 = 短视频达人（4 是直播达人）。页面在 k.kuaishou.com 首页「达人热榜」
const HOT = 'https://k.kuaishou.com/rest/web/hot/star/list';
const HOT_PAGE = 'https://k.kuaishou.com/';

// 聚星达人垂类标签 id（接口返回的 starTags）；'全部' 不传标签
export const CATEGORIES = {
  全部: null, 教育: 685, 母婴: 676, 科技: 686, 财经: 690, 健康: 684, 生活: 677, 美食: 673, 情感: 696, 搞笑: 695,
  游戏: 671, 汽车: 678, 美妆: 670, 时尚: 675, 读书: 689, 三农: 694, 人文: 697, 科学与法律: 693, 萌宠: 691, 体育运动: 680, 旅游: 679,
};

const cstISO = (ms) => new Date(ms + CST).toISOString().replace(/\.\d+Z$/, '+08:00');
// '121.3w' / '6.3万' / '3589' → 数值；认不出给 null
const num = (s) => {
  const m = String(s ?? '').replace(/[,+\s]/g, '').match(/^([\d.]+)(w|万|亿)?$/i);
  return m ? Math.round(parseFloat(m[1]) * ({ w: 1e4, 万: 1e4, 亿: 1e8 }[m[2]?.toLowerCase()] ?? 1)) : null;
};
// 头像 .../uhead/AB/2026/10/27/01/BMjAy..._s.jpg：B 之后的 base64 是「上传时间_userId_…」
const userIdOf = (headUrl) => {
  const b64 = String(headUrl).match(/\/B([A-Za-z0-9+/=]+)_s\./)?.[1];
  return (b64 && Buffer.from(b64, 'base64').toString('latin1').match(/^\d{14}_(\d+)_/)?.[1]) ?? null;
};

export async function board(ctx, { category } = {}) {
  const tag = category == null ? null : CATEGORIES[category];
  if (tag === undefined) throw new Error(`聚星涨粉黑马榜没有「${category}」这个分类（可选：${Object.keys(CATEGORIES).join('、')}）`);
  const res = await ctx.http.json(HOT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://k.kuaishou.com', Referer: HOT_PAGE },
    body: JSON.stringify({ hotId: 104, starTagIds: tag ? [tag] : [], starType: 1 }),
  });
  const list = res.data?.starList;
  if (res.result !== 1 || !list?.length) throw new Error(`聚星涨粉黑马榜返回 result=${res.result} ${res.error_msg ?? ''}`.trim());
  // createTime 是这一期的生成时间（每天北京时间 18 点），数据截至前一天。
  // 排序是聚星「发展力指数」：近期粉丝增长量、增长率、活跃粉丝占比综合打分，不是单日涨粉数
  const date = cstISO(res.data.createTime - DAY).slice(0, 10);
  return {
    date,
    period: category && tag ? `涨粉指数榜·${category}` : '涨粉指数榜',
    url: HOT_PAGE,
    entries: list.slice(0, ctx.opts.top).map((x, i) => ({
      rank: i + 1, name: x.name,
      gain: x.fansIncreaseNum || null, // 免登录时恒为 0，给 null；排名按涨粉指数
      score: x.videoDevelopIndex ?? null,
      followers: x.fansNumber ?? null,
      ref: { starId: String(x.starId), userId: userIdOf(x.headUrl) },
    })),
  };
}

// 打开快手直播站主页（免登录）。页面自己带签名请求用户信息和首屏作品；id 是快手号或 eid（数字 userId 会弹验证码），
// 用户信息里的 originUserId 就是数字 userId。直接 HTTP 调这两个接口没几次就会弹验证码
async function profile(ctx, id) {
  const page = await (await ctx.browser()).open(`${LIVE}/profile/${encodeURIComponent(id)}`, { capture: [USER, PUBLIC], waitMs: 0 });
  const got = (re) => page.responses.find((r) => re.test(r.url))?.body?.data;
  try {
    await page.waitFor(() => got(USER) && got(PUBLIC), 20_000).catch(() => null);
    const captcha = got(USER)?.result === 400002;
    if (captcha) trip('kuaishou', 2, `${id} 的主页弹了验证码`);
    return { user: got(USER)?.userInfo, feed: got(PUBLIC), captcha };
  } finally {
    await page.close();
  }
}

// 新快（新榜快手版）账号详情：按数字 userId 给快手号。要新榜登录态（agent-chrome 专用 profile 里的 newrank.cn），
// 额度按回包记录。没设快手号的作者这里给空串
const XK_DETAIL = 'https://gw.newrank.cn/api/xk/xdnphb/nr/cloud/ks/account/accountDetailSearch';
async function kwaiIdOf(ctx, userId) {
  const cookie = await (await ctx.browser()).cookieHeader('gw.newrank.cn');
  if (!/(^|; )token=/.test(cookie)) return { why: '新榜未登录' };
  const res = await ctx.http.json(XK_DETAIL, {
    method: 'POST',
    headers: { 'N-Token': '96a7725673b545599bb1ec18898ad603', 'Content-Type': 'application/json;charset=UTF-8', Origin: 'https://xk.newrank.cn', Referer: 'https://xk.newrank.cn/', Cookie: cookie },
    body: JSON.stringify({ uid: userId }),
  });
  if (res.code !== 2000) throw newrankError('新快', 'author', res);
  const p = res.data?.profile;
  if (String(p?.userId) !== userId) return { why: '新快没收录这个账号' };
  return p.kwaiId ? { kwaiId: p.kwaiId } : { why: '作者没设快手号' };
}

// 榜单 userId → 直播站主页 id（快手号）。按 userId 缓存在 <out>/cache/kuaishou_user.json，每次打开主页时用 userId 复核。
// 缓存里没有的作者：先问新快要快手号，再退到快手直播站站内搜昵称（要登录快手）。
// 新快说没设快手号的记成空串，以后不再占新快的查询次数（作者后来设了快手号的话，删掉这一行即可重查）
async function resolve(ctx, entry) {
  const { userId } = entry.ref;
  if (!userId) throw new Error('聚星榜单的头像里没有快手 userId，认不出是谁');
  const file = path.join(ctx.opts.out, 'cache', 'kuaishou_user.json');
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const save = (id) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...cache, [userId]: id }, null, 1));
  };
  const state = ctx.state ??= {};
  let xk = { why: cache[userId] ? '' : '作者没设快手号' };
  if (!(userId in cache)) {
    checkSource(state);
    try {
      xk = await kwaiIdOf(ctx, userId);
      if (xk.why === '新榜未登录') throw problem('author', xk.why, 'login', true);
      recordResult(state, userId);
    } catch (err) {
      const e = err.signal ? err : problem('author', `新快查询失败：${err.message}`, 'request', /HTTP (401|403|429)/.test(err.message));
      recordResult(state, userId, e);
      throw e;
    }
  }
  if (xk.kwaiId) ctx.log(`${entry.name}：新快查到快手号 ${xk.kwaiId}`);
  if (xk.why === '作者没设快手号' && !(userId in cache)) save('');
  let found;
  for (const id of new Set([cache[userId], xk.kwaiId].filter(Boolean))) {
    const p = await profile(ctx, id);
    if (p.captcha) throw new Error('快手主页要求验证，已暂停');
    if (String(p.user?.originUserId) === userId) { found = { id, ...p }; break; }
    ctx.log(`${entry.name}：${id} 的主页${p.user?.originUserId ? `是 userId=${p.user.originUserId}` : '不存在或没打开'}，不是 ${userId}`);
  }
  found ??= await searchUser(ctx, entry, file, xk.why || '缓存里的快手号对不上');
  if (cache[userId] !== found.id) save(found.id);
  return found;
}

// 快手直播站的作者搜索要登录（登录后的结果未实测，候选一律打开主页用 userId 复核）
async function searchUser(ctx, entry, file, why) {
  const session = await ctx.browser();
  if (!(await session.cookieHeader('live.kuaishou.com')).includes('kuaishou.live.web_st=')) {
    throw new Error(`找不到 ${entry.name}（userId=${entry.ref.userId}）的快手主页：${why}；`
      + `快手网页免登录按数字 id 开主页要验证码，站内搜索要登录。知道快手号的话在 ${file} 里加 "${entry.ref.userId}": "<快手号>"`);
  }
  const page = await session.open(`${LIVE}/search/?keyword=${encodeURIComponent(entry.name)}`, { capture: [SEARCH], waitMs: 0 });
  let list;
  try {
    list = (await page.waitFor(() => page.responses[0], 15_000).catch(() => null))?.body?.data?.list ?? [];
  } finally {
    await page.close();
  }
  for (const id of [...new Set(list.map((u) => u.principalId ?? u.id).filter(Boolean))].slice(0, 5)) {
    const p = await profile(ctx, id);
    if (p.captcha) throw new Error('快手主页要求验证，已暂停');
    if (String(p.user?.originUserId) === entry.ref.userId) return { id, ...p };
  }
  throw new Error(`快手搜索“${entry.name}”的前几个结果里没有 userId=${entry.ref.userId} 的账号`);
}

// 列表里没有发布时间：封面文件名 B<base64>_ 里编码了上传时间（北京时间，一般比发布早十几秒）
function uploadedAt(poster) {
  const b64 = String(poster).match(/\/upic\/\d{4}\/\d{2}\/\d{2}\/\d{2}\/B([A-Za-z0-9+/=]+?)_/)?.[1];
  const t = b64 && Buffer.from(b64, 'base64').toString('latin1').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/);
  return t ? Date.parse(`${t[1]}-${t[2]}-${t[3]}T${t[4]}:${t[5]}:${t[6]}+08:00`) : null;
}

// 认证类型 verifiedStatus.type：按快手直播站前端的角标，1、4、5、7、8 是个人认证，6、10、11 是机构认证；
// 9 在一处画个人、另一处算商家，和其他没见过的值一样给 null。没认证算个人
const orgOf = (v) => (!v ? null : !v.verified ? false : [6, 10, 11].includes(v.type) ? true : [1, 4, 5, 7, 8].includes(v.type) ? false : null);

function toWork(x) {
  const c = x.counts ?? {};
  const time = uploadedAt(x.poster);
  const isVideo = x.workType === 'video' && x.playUrl;
  return {
    id: x.id,
    url: `https://www.kuaishou.com/short-video/${x.id}`,
    title: '',
    type: isVideo ? 'video' : 'note',
    published_at: time ? cstISO(time) : null,
    duration: null, // 主页列表不带时长；代表作开作品页时补
    metrics: { plays: num(c.displayView), likes: c.like ?? num(c.displayLike), comments: num(c.displayComment), collects: null, shares: null },
    desc: '',
    media: isVideo ? { url: x.playUrl, headers: { Referer: `${LIVE}/` } } : null,
  };
}

// www.kuaishou.com 作品页（免登录）服务端渲染的 __APOLLO_STATE__ 里有描述、精确发布时间、时长；图文作品不给。
// 不带 Cookie 的纯 HTTP 请求几次之后服务端就不再渲染详情，所以也在浏览器里开
async function detail(ctx, id) {
  const page = await (await ctx.browser()).open(`https://www.kuaishou.com/short-video/${id}`, { waitMs: 0 });
  try {
    return await page.eval(`((d) => d && { caption: d.caption, timestamp: d.timestamp, duration: d.duration })
      (window.__APOLLO_STATE__?.defaultClient?.[${JSON.stringify(`VisionVideoDetailPhoto:${id}`)}])`);
  } finally {
    await page.close();
  }
}

export async function works(ctx, entry, board) {
  if (ctx.state?.feedError) throw new Error(ctx.state.feedError);
  const cd = cooldown('kuaishou');
  if (cd) throw new Error(`快手风控熔断中（${cooldownNote(cd)}）`);
  const { id, user, feed: data } = await resolve(ctx, entry);
  const url = `${LIVE}/profile/${id}`;
  if (!data) throw new Error('快手直播站主页 20 秒内没返回作品列表');
  // result=2：同一主页短时间内开多了会被限流，隔几分钟就好
  if (data.result === 2) ctx.state.feedError = '快手主页作品列表返回 result=2，本轮暂停';
  if (data.result !== 1) throw new Error(ctx.state.feedError ?? `作品列表接口返回 result=${data.result}`);

  // 免登录只给首屏一页（十几条），按上传时间倒序
  const end = Date.parse(`${board.date}T23:59:59.999+08:00`);
  const start = end + 1 - (ctx.opts.window + 1) * DAY;
  // 主页里也会出现别人发的共创作品（作者不是本人），只算本人发的
  if (!Array.isArray(data.list) || !user.id) throw new Error('快手主页作者或作品列表结构无法识别');
  const list = data.list;
  const own = list.filter((x) => x.author?.id === user.id);
  if (own.length < list.length) ctx.log(`${entry.name}：主页首屏有 ${list.length - own.length} 条是别人发的共创作品，不计入`);
  const all = own.map(toWork);
  const times = all.map((w) => Date.parse(w.published_at)).filter((t) => t);
  const inWindow = all.filter((w) => { const t = Date.parse(w.published_at); return t >= start && t <= end; });
  ctx.log(`${entry.name}：主页首屏本人作品 ${all.length} 条，窗口内 ${inWindow.length} 条`);

  const oldest = Math.min(...times);
  const more = data.pcursor && data.pcursor !== 'no_more';
  return {
    creator: { id: entry.ref.userId, name: user.name || entry.name, url, followers: entry.followers, org: orgOf(user.verifiedStatus) },
    works: inWindow,
    note: [
      times.length < all.length && `${all.length - times.length} 条作品认不出发布时间，未计入`,
      more && times.length && oldest > start && (oldest > end ? `主页首屏 ${list.length} 条都在榜期之后，免登录翻不到窗口内作品` : `免登录只能取主页首屏 ${list.length} 条，窗口内至少 ${inWindow.length} 条`),
    ].filter(Boolean).join('；'),
  };
}

// 打开作品页补描述、精确发布时间和时长（图文作品没有详情可补）；每条只开一次
const opened = new Set();
async function fillDetail(ctx, w) {
  opened.add(w.id);
  const d = await detail(ctx, w.id).catch((e) => { ctx.log(`  ${w.id} 作品页打开失败：${e.message}`); return null; });
  if (!d) { ctx.log(`  ${w.id} 作品页里没有作品详情，只用列表数据`); return; }
  w.desc = (d.caption || '').replace(/@([^@(\s]+)\(O[0-9a-z]+\)/g, '@$1').trim(); // @昵称(O<eid>) 是 @ 提及的写法
  w.title = w.desc.split('\n')[0].slice(0, 60);
  if (d.timestamp) w.published_at = cstISO(d.timestamp);
  if (d.duration) w.media.duration = w.duration = d.duration / 1000;
}

// run.mjs 选代表作前调用：为点赞前几条视频开作品页补时长
export async function enrich(ctx, works) {
  for (const w of works) if (w.type === 'video' && !opened.has(w.id) && Date.now() <= ctx.deadline) await fillDetail(ctx, w);
}

export async function copy(ctx, work) {
  if (work.type === 'video' && !opened.has(work.id)) await fillDetail(ctx, work); // 选代表作前没开过作品页的，这时补开
  if (!work.media?.url) {
    if (!work.desc) throw new Error('快手图文作品网页端免登录拿不到文字说明');
    return { source: 'text', text: work.desc };
  }
  // asr 没有人声时返回空串，这时只用描述
  const speech = (await ctx.asr(work.media.url, { headers: work.media.headers })).trim();
  if (!speech && !work.desc) throw new Error('没有描述，视频里也没有人声');
  if (!speech) return { source: 'text', text: work.desc };
  if (!work.desc) return { source: 'asr', text: speech };
  return { source: 'text+asr', text: `${work.desc}\n\n${speech}` };
}
