// 和 web-access 代理共用的平台熔断：~/.agent-chrome/cooldown/<平台>.json。任何 Agent 碰到某平台风控都写它，期限内谁都不再访问该平台。
// 平台名和代理的 SITES 表一致（xhs、x、douyin、kuaishou……）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.join(os.homedir(), '.agent-chrome', 'cooldown');

export function cooldown(name) {
  try { const s = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8')); return s.until > Date.now() ? s : null; } catch { return null; }
}

export function trip(name, hours, reason) {
  if (cooldown(name)) return;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${name}.json`), JSON.stringify({ until: Date.now() + hours * 3600_000, reason: `涨粉榜日报：${reason}`, at: new Date().toISOString() }));
}

export const cooldownNote = (cd) => `${cd.reason}，熔断到 ${new Date(cd.until).toLocaleString('zh-CN')}`;
