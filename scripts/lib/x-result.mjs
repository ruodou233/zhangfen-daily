import { problem } from './source.mjs';

// 只保留下一次允许请求的时间，不保留其他响应头。
export function resetTime(headers = {}, now = Date.now()) {
  const values = [];
  for (const key of Object.keys(headers)) {
    const v = String(headers[key]).trim();
    if (/^x-rate-limit-reset$/i.test(key) && /^\d+$/.test(v)) values.push(Number(v) * 1000);
    if (/^retry-after$/i.test(key)) values.push(/^\d+$/.test(v) ? now + Number(v) * 1000 : Date.parse(v));
  }
  return Math.max(0, ...values.filter((t) => t > now && Number.isFinite(new Date(t).getTime()))) || null;
}

export function rateLimited(res) {
  return res.status === 429 || res.body?.errors?.some?.((e) => e.code === 88);
}

export function checkResponse(res, stage) {
  if (!res) throw problem(stage, 'X 请求超时，未收到可识别响应', stage + ':timeout');
  if ([401, 403].includes(res.status)) throw problem(stage, `X 返回 HTTP ${res.status}，访问权限待核`, 'permission', true);
  if (res.status >= 400) throw problem(stage, `X 返回 HTTP ${res.status}`, stage + ':' + res.status);
  if (!res.body || typeof res.body !== 'object') throw problem(stage, 'X 响应结构无法识别', stage + ':shape');
}

export function readUser(res, handle) {
  checkResponse(res, 'author');
  const user = res.body.data?.user?.result;
  if (!user) throw problem('author', `未取得 @${handle} 的可识别资料，暂无法判断账号状态`, 'author:missing');
  if (user.__typename === 'UserUnavailable' && user.reason) {
    throw problem('author', `@${handle} 的账号状态由 X 标为 ${user.reason}`);
  }
  const sn = user.core?.screen_name ?? user.legacy?.screen_name;
  if (user.__typename !== 'User' || !sn || !user.rest_id) throw problem('author', 'X 作者资料结构无法识别', 'author:shape');
  if (sn.toLowerCase() !== handle.toLowerCase()) throw problem('author', `主页返回 @${sn}，未能与 @${handle} 核对`);
  if (user.privacy?.protected ?? user.legacy?.protected) throw problem('author', `@${handle} 是受保护账号`);
  return user;
}
