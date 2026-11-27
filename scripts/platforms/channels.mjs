// 视频号：平台不公开粉丝数，没有哪家能给真实的涨粉榜。榜单用友望「行业排行榜·日榜」（友望指数，免登录 HTML），作者 ID 是友望的 bloggerId/key。
// 作品走新视（xs.newrank.cn，新榜旗下）的接口，用新榜免费账号的登录态（Cookie 里的 token，和快手、公众号模块共用，见 lib/browser.mjs 的 LOGIN_PROFILE）：
//   认人：account/completeWord 按昵称联想（不限次），取同名、行业标签一致的那个，uid 缓存在 <out>/cache/channels_user.json；
//   作品：account/accountDetailVideoList 按窗口起止日期、按点赞取前 10 条；它的免费额度用完（4014）依次换 account/getAccountWorkVideo、
//   video/search（按昵称搜作品），这两个只能取近 30 天点赞前 10 条。三个接口免费账号每天各 10、10、3 次，一天最多约 23 位作者；
//   同一期榜重跑读 <out>/cache/channels_works.json，不重复扣次数。
// 文案 = 作品描述。新视、友望都不给视频地址，视频号原视频又是加密的，所以没有口播转写；新视免费账号也取不到热评。
// 没走的路：友望作品接口要先过「用户信息认证」（公司名 + 营业执照），否则一律 403；视频号网页版和 finder-preview 的主页接口只在微信客户端里放行；
// 新视的账号搜索、视频搜索每天只有 3–5 次，不够认人；友望「成长榜」和新视「暴涨视频号」排的是点赞增量，也不是涨粉。
import fs from 'node:fs';
import path from 'node:path';

export const label = '视频号';

const YW = 'https://www.youwant.cn';
const DAY = 86_400_000;
const CST = 8 * 3_600_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cstISO = (ms) => new Date(ms + CST).toISOString().replace(/\.\d+Z$/, '+08:00');
const unescape = (s) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
// '1.71w' → 17100，'10w+' → 100000（友望封顶显示，是下限），'--' 等认不出的给 null
const num = (s) => {
  if (typeof s === 'number') return s;
  const m = String(s ?? '').replace(/[,+\s]/g, '').match(/^([\d.]+)(w|万|亿)?$/i);
  return m ? Math.round(parseFloat(m[1]) * ({ w: 1e4, 万: 1e4, 亿: 1e8 }[m[2]?.toLowerCase()] ?? 1)) : null;
};

// ---------- 榜单 ----------

// 友望行业排行榜的行业（URL 最后一段）；默认 0 = 全部
export const CATEGORIES = {
  全部: 0, 科技: 1, 互联网: 2, 科学科普: 3, 财经: 4, 教育: 5, 母婴育儿: 6, 职场管理: 7, 情感: 8, 旅游: 9, 萌宠: 10, 美食: 11, 生活: 12,
  汽车: 13, 时尚: 14, 美妆: 15, 影视娱乐: 16, 游戏动漫: 17, 搞笑趣闻: 18, 健康: 19, 人文艺术: 20, 时事政务: 21, 地方资讯: 22, 运动: 23,
  音乐: 24, 摄影: 25, 三农: 26,
};
// 认证角标（友望前端 authLevel：1 未认证、2 灰、3 黄 = 个人认证、4 蓝 = 企业 / 机构认证）
const AUTH = { iconweirenzheng1: 'none', iconhuiserenzheng1: 'grey', iconhuangserenzheng1: 'yellow', iconlanserenzheng1: 'blue' };

// /rank 会 301 到最新一期全部行业的日榜。页面的日期下拉只列已发布的期次（第一项最新），当前期带 class="active"
export async function board(ctx, { category } = {}) {
  const cat = category == null ? 0 : CATEGORIES[category];
  if (cat == null) throw new Error(`友望没有「${category}」这个行业（可选：${Object.keys(CATEGORIES).join('、')}）`);
  let res = await ctx.http.request(`${YW}/rank`);
  if (!res.ok) throw new Error(`友望榜单页 HTTP ${res.status}`);
  let html = await res.text();
  const ymd = res.url.match(/\/rank\/blogger\/1\/(\d{8})\/0\.html/)?.[1];
  const sel = html.match(/id="date-select"[\s\S]*?<\/ul>/)?.[0] ?? '';
  const dates = [...sel.matchAll(/<li class="([^"]*)" data-val="(\d{8})"/g)].map(([, cls, d]) => ({ d, active: /active/.test(cls) }));
  if (!ymd || !dates.length) throw new Error(`友望榜单页里没找到期次（落到 ${res.url}），页面结构可能变了`);
  if (dates[0].d !== ymd || !dates.find((x) => x.active && x.d === ymd)) throw new Error(`友望 /rank 跳到的 ${ymd} 期不是期次列表里的最新一期（${dates[0].d}），无法确认榜期`);
  const url = `${YW}/rank/blogger/1/${ymd}/${cat}.html`;
  if (cat) {
    res = await ctx.http.request(url);
    if (!res.ok) throw new Error(`友望「${category}」榜 HTTP ${res.status}`);
    html = await res.text();
  }

  const list = html.split('<ul class="lists">')[1]?.split('</ul>')[0] ?? '';
  const entries = [];
  for (const [, li] of list.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const [, id, key] = li.match(/\/home\/#\/blogger\/detail\/(\d+)\/(\w+)/) ?? [];
    const rank = li.match(/rank-new(\d)\.png/)?.[1] ?? li.match(/class="number">\s*(\d+)/)?.[1];
    const name = li.match(/<p>([^<]*)<\/p>/)?.[1];
    if (!id || !rank || !name) continue;
    // 名字那一栏之后依次是：预估粉丝数、日作品数、平均点赞、平均转发、平均收藏、平均评论、友望指数
    const [fans, works, likes, shares, collects, comments, index] = [...(li.split(/<\/object>\s*<\/div>/)[1] ?? '').matchAll(/<div[^>]*>([^<]*)<\/div>/g)].map((m) => m[1].trim());
    entries.push({
      rank: +rank,
      name: unescape(name),
      gain: null, // 视频号不公开粉丝数，没有涨粉数据
      followers: null, // 友望的「预估粉丝数」是按互动量估的档位，不当粉丝数用，放在 ref.fans_estimate
      ref: {
        id, key,
        avatar: li.match(/<img src="([^"]+)"[^>]*class="head-img"/)?.[1] ?? null,
        tag: unescape(li.match(/profession-tag[\s\S]*?<span>([^<]*)<\/span>/)?.[1] ?? ''),
        auth: AUTH[li.match(/iconfont (icon\w*renzheng1)/)?.[1]] ?? 'none',
        fans_estimate: fans ?? null,
        index: parseFloat(index) || null,
        day: { works: num(works), avg_likes: num(likes), avg_shares: num(shares), avg_collects: num(collects), avg_comments: num(comments) },
      },
    });
  }
  if (!entries.length) throw new Error(`友望 ${ymd} 期${cat ? `「${category}」` : ''}日榜没解析出条目`);
  if (ctx.opts.top > entries.length) ctx.log(`友望公开页只列前 ${entries.length} 名（更多要登录），取 ${entries.length} 位`);
  return {
    date: `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`,
    period: `热度日榜${cat ? `·${category}` : ''}（友望指数，非涨粉）`,
    url,
    entries: entries.slice(0, ctx.opts.top),
  };
}

// ---------- 新视（新榜登录态） ----------

const XS = 'https://gw.newrank.cn/api/xs/nr/xinshi';
const XS_TOKEN = '8aa6367ad40f429d944aca8136ab2ee5'; // 新视前端写死的 N-Token；登录态在 Cookie 的 token 里
const LOGIN_HINT = '新榜登录态读 ~/.agent-chrome/profile，过期后用电脑微信「文件传输助手」识别登录二维码重新登录，见 README';

let cookie; // 一轮只取一次；没登录就记下原因，后面的作者直接报同样的错
let loginError = null;
const spent = new Set(); // 今天免费额度已用完的作品接口
let detailSort = 'likeCount'; // 免费账号不让按点赞排（4003）就改按发布时间

async function xs(ctx, api, body) {
  if (loginError) throw new Error(loginError);
  if (cookie === undefined) {
    cookie = await (await ctx.browser()).cookieHeader('gw.newrank.cn');
    if (!/(^|; )token=/.test(cookie)) loginError = `新榜未登录，取不到视频号作品（${LOGIN_HINT}）`;
  }
  if (loginError) throw new Error(loginError);
  await sleep(1000);
  const j = await ctx.http.json(`${XS}/${api}`, {
    method: 'POST',
    headers: { Cookie: cookie, 'N-Token': XS_TOKEN, 'Content-Type': 'application/json', Origin: 'https://xs.newrank.cn', Referer: 'https://xs.newrank.cn/' },
    body: JSON.stringify(body),
  });
  if (j.code === 4002) {
    loginError = `新榜登录已失效，取不到视频号作品（${LOGIN_HINT}）`;
    throw new Error(loginError);
  }
  return j;
}

// 友望 bloggerId → 新视 uid
async function uidOf(ctx, entry) {
  const file = path.join(ctx.opts.out, 'cache', 'channels_user.json');
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (cache[entry.ref.id]) return cache[entry.ref.id];
  const j = await xs(ctx, 'account/completeWord', { keyword: entry.name });
  const same = (j.data?.list ?? []).filter((a) => a.nickname === entry.name);
  const hit = same.find((a) => a.authProfession === entry.ref.tag) ?? same[0];
  if (!hit) throw new Error(`新视里没找到同名账号「${entry.name}」`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...cache, [entry.ref.id]: hit.uid }, null, 1));
  return hit.uid;
}

// 作品列表：免费账号每次最多 10 条。额度用完（4014）换下一个接口，三个都用完就报错
const ZERO = { fixedRange: '', customizeRange: '' };
async function videoList(ctx, entry, uid, from, to) {
  while (!spent.has('detail')) {
    const j = await xs(ctx, 'account/accountDetailVideoList', { day: '', startTime: from, endTime: to, uid, keyword: '', sort: detailSort, start: 1, size: 10 });
    if (j.code === 2000) return { list: j.data?.list ?? [], count: j.data?.count ?? null, sort: detailSort };
    if (j.code === 4003 && detailSort === 'likeCount') { detailSort = 'publishTime'; continue; }
    if (j.code !== 4014) throw new Error(`新视作品接口返回 ${j.code} ${j.msg ?? ''}`.trim());
    spent.add('detail');
  }
  if (!spent.has('work')) {
    const j = await xs(ctx, 'account/getAccountWorkVideo', { start: 1, size: 10, sort: 'likeCount', uid, interval: '30d' });
    if (j.code === 2000) return { list: j.data?.list ?? [], count: null, recent30: true };
    if (j.code !== 4014) throw new Error(`新视作品接口返回 ${j.code} ${j.msg ?? ''}`.trim());
    spent.add('work');
  }
  if (!spent.has('search')) {
    const j = await xs(ctx, 'video/search', {
      input: { keyword: entry.name, type: ['nickname'] }, videoTypeV1: '', time: '30d', startTime: '', endTime: '', province: '', city: '',
      duration: ZERO, style: '', topic: '', req: { must: [], mustNot: [], should: [], uid: [], source: '1' }, size: 20, start: 1, sort: 'likeCount',
      likeCount: ZERO, commentCount: ZERO, forwardCount: ZERO, authorProvince: '', authorCity: '', authorAuth: '', authorGender: '', type: [],
    });
    if (j.code === 2000) return { list: (j.data?.list ?? []).filter((v) => v.uid === uid), count: null, recent30: true };
    if (j.code !== 4014) throw new Error(`新视作品接口返回 ${j.code} ${j.msg ?? ''}`.trim());
    spent.add('search');
  }
  throw new Error('新视免费账号今天的作品额度已用完（三个接口每天共约 23 位作者），明天再跑');
}

// 同一期榜重跑时不重复扣次数：按榜期缓存各作者的作品列表，换了榜期就清空
function worksCache(ctx, date) {
  const file = path.join(ctx.opts.out, 'cache', 'channels_works.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (c.date !== date) c = { date, lists: {} };
  return {
    get: (key) => c.lists[key],
    set: (key, v) => {
      c.lists[key] = v;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(c));
    },
  };
}

// 新视的发布时间是 'YYYY-MM-DD HH:mm:ss' 北京时间
const toMs = (v) => Date.parse(`${String(v).replace(' ', 'T')}+08:00`);

export async function works(ctx, entry, board) {
  const end = Date.parse(`${board.date}T23:59:59+08:00`);
  const start = end + 1000 - (ctx.opts.window + 1) * DAY;
  const from = cstISO(start).slice(0, 10);
  const uid = await uidOf(ctx, entry);
  const cache = worksCache(ctx, board.date);
  const key = `${uid}:${from}`;
  let got = cache.get(key);
  if (!got) {
    got = await videoList(ctx, entry, uid, from, board.date);
    cache.set(key, got);
  }
  const inWindow = got.list.map((v) => ({ v, ms: toMs(v.publishTime) })).filter((x) => x.ms >= start && x.ms <= end);
  const by = got.sort === 'publishTime' ? '最新' : '点赞前';
  ctx.log(`${entry.name}：新视${got.recent30 ? '近 30 天' : '窗口内'}${by} ${got.list.length} 条${got.count != null ? `（共 ${got.count} 条）` : ''}，窗口内 ${inWindow.length} 条`);
  return {
    // 认证看榜单上的角标：蓝 = 企业 / 机构，黄 = 个人认证，没有角标算个人；灰色认不出
    creator: {
      id: `youwant:${entry.ref.id}`, name: entry.name, url: `${YW}/home/#/blogger/detail/${entry.ref.id}/${entry.ref.key}`, followers: null,
      org: { blue: true, yellow: false, none: false }[entry.ref.auth] ?? null,
    },
    works: inWindow.map(({ v, ms }) => {
      const desc = String(v.description ?? '').trim();
      return {
        id: String(v.videoId),
        // 视频号作品没有能在浏览器里打开的公开地址（finder-preview 只认分享短链），链到新视的作者页
        url: `https://xs.newrank.cn/d/videoAccount/${uid}?videoId=${v.videoId}`,
        title: desc.split('\n')[0].slice(0, 60),
        type: 'video',
        published_at: cstISO(ms),
        duration: v.videoDuration != null ? +v.videoDuration : null, // 只有 video/search 给时长；单条详情 video/detail 每天也只有 10 次，不花在这上面
        // 和友望一致：likeCount（推荐数）记作点赞，favCount（喜欢数）记作收藏
        metrics: { plays: null, likes: num(v.likeCount), comments: num(v.commentCount), collects: num(v.favCount), shares: num(v.forwardCount) },
        desc,
        media: null,
      };
    }),
    note: [
      got.count > got.list.length ? `新视免费账号只给窗口内${by} ${got.list.length} 条（共 ${got.count} 条）` : '',
      got.recent30 ? '新视按近 30 天点赞前 10 条取，窗口内的可能不全' : '',
    ].filter(Boolean).join('；'),
  };
}

// 文案 = 作品描述
export async function copy(ctx, work) {
  if (!work.desc) throw new Error('新视没有给这条作品的描述');
  return { source: 'text', text: work.desc, comments: [] };
}
