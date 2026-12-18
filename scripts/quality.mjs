#!/usr/bin/env node
// 离线核对，绝不启动采集。参数是原始 <out>/<日期>/data.json。
import fs from 'node:fs';
import path from 'node:path';
import { assess, stat } from './lib/quality.mjs';

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/quality.mjs <输出目录>/<日期>/data.json');
  process.exit(2);
}
const data = assess(JSON.parse(fs.readFileSync(file, 'utf8')), path.dirname(path.dirname(path.resolve(file))));
console.log(JSON.stringify({
  date: data.date, generated_at: data.generated_at, window: data.opts?.window, by_platform: data.by_platform,
  boards: data.platforms.map((p) => ({
    name: p.name, focus: p.focus ?? p.vertical ?? null, category: p.category ?? null, ...stat(p),
  })),
  accounts: (data.focus ?? []).flatMap((f) => (f.accounts ?? []).map((e) => ({
    focus: f.name, platform: e.platform, name: e.input?.name, ...e.evidence,
  }))),
}, null, 2));
