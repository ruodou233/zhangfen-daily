#!/usr/bin/env node
// 只读历史日报和精选库，在系统临时目录重绘核对。以完整日报为输入。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { assess, stat } from '../scripts/lib/quality.mjs';
import { writeReport } from '../scripts/lib/report.mjs';

const [root, ...days] = process.argv.slice(2);
assert(root && days.length, '用法：node tests/replay.mjs <输出目录> <YYYY-MM-DD> [...]');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const all = read('精选库.jsonl').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const section = (s) => s.split(/^## 今日精选/m)[1].split(/^## 观察/m)[0].trim();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhangfen-replay-'));
try {
  for (const date of days) {
    assert(/^\d{4}-\d{2}-\d{2}$/.test(date));
    const data = JSON.parse(read(date, 'data.json'));
    const log = JSON.parse(read('run-' + date + '.log').trim().split('\n').at(-1));
    const picks = all.filter((x) => x.date === date);
    assert.equal(data.date, date);
    assert.equal(log.date, date);
    assert.equal(log.picks, picks.length);
    const ranks = () => data.platforms.map((p) => p.entries.map((e) => [e.rank, e.name, e.gain, e.works?.map((w) => w.id)]));
    const before = ranks();
    assess(data, root);
    const next = fs.readFileSync(writeReport(tmp, data, picks), 'utf8');
    assert.deepEqual(ranks(), before);
    assert.equal(section(next), section(read(date, 'report.md')));
    assert(!next.includes('不存在或已改名'));
    const results = {};
    for (const p of data.platforms) {
      const prev = p.focus ? log.focus[p.focus].boards[p.name + ':' + p.category] : log.platforms[p.name];
      const current = stat(p);
      for (const [key, value] of Object.entries(prev)) assert.deepEqual(current[key], value, `${date} ${p.name} ${p.category} ${key}`);
      if (p.entries.length && p.entries.every((e) => !e.creator && e.error)) assert.equal(p.quality, 'ranking_only');
      if (!p.focus) {
        const c = p.coverage;
        results[p.name] = [p.quality, c.with_works, c.works, c.empty, c.inconclusive, c.unavailable, c.sources?.baidu?.authors];
      }
    }
    const rows = data.platforms.flatMap((p) => p.entries);
    const count = (query) => rows.filter((e) => e.evidence.query === query).length;
    assert.equal(next.split('查到且窗口内无作品').length - 1, count('empty'));
    const qualities = Object.fromEntries(['complete', 'partial', 'ranking_only', 'failed', 'unknown'].map((q) => [q, data.platforms.filter((p) => p.quality === q).length]));
    console.log(JSON.stringify({
      date, boards: data.platforms.length, picks: picks.length, qualities, empty: count('empty'),
      unavailable: count('unavailable'), inconclusive: count('inconclusive'), site: results,
    }));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
