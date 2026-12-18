import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess, stat } from '../scripts/lib/quality.mjs';
import { sameAuthor, reuse, whoKey, windowIndex } from '../scripts/lib/identity.mjs';
import { writeReport } from '../scripts/lib/report.mjs';
import { checkSource, newrankError, recordResult, workList } from '../scripts/lib/source.mjs';
import { readUser, rateLimited, resetTime } from '../scripts/lib/x-result.mjs';
import { board as xhs } from '../scripts/platforms/xhs.mjs';
import { uniqueAuthor, works as channels } from '../scripts/platforms/channels.mjs';
import { articleWindow } from '../scripts/platforms/wechat.mjs';
import { collectionOrder } from '../scripts/platforms/x.mjs';

function tmp(t) {
  const root = mkdtempSync(join(tmpdir(), 'zhangfen-unit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const date = '2026-12-18';
const author = { id: '12' };
const row = { rank: 1, name: '作者' };
const board = (entries, name = 'x') => ({ status: 'ok', board: { date }, label: name, name, entries });
const check = (entry) => assess({ platforms: [board([{ ...row, ...entry }])] }).platforms[0];

test('保留调度状态，查询失败与明确空窗分开', () => {
  const p = check({ error: '@test 不存在或已改名' });
  assert.equal(stat(p).status, 'ok');
  assert.equal(p.quality, 'ranking_only');
  assert.equal(p.coverage.empty, 0);
  assert.match(p.issues[0].example, /待核/);
  const empty = check({ creator: author, works: [] });
  assert.equal(empty.quality, 'complete');
  assert.equal(empty.coverage.empty, 1);
  assert.equal(check({ creator: author, works: [], note: '主页只取了 1 页，窗口内至少 0 条' }).coverage.inconclusive, 1);
});

test('旧明细不足为未知，有明确榜单错误才判失败', () => {
  assert.equal(check({}).quality, 'unknown');
  assert.equal(check({ creator: author }).quality, 'unknown');
  const data = assess({ platforms: [{ name: 'x' }, { name: 'xhs', status: 'failed', error: '榜期缺失' }] });
  assert.deepEqual(data.platforms.map((b) => b.quality), ['unknown', 'failed']);
});

test('查到作品后详情或文案失败，仍保留作品和链接', (t) => {
  const p = board([{ ...row, creator: author, error: '详情失败', works: [{ id: 'a', url: 'test', title: '作品标题', representative: true, copy_error: '转写失败' }] }]);
  const data = assess({ date, platforms: [p] });
  assert.equal(p.quality, 'partial');
  assert.deepEqual(p.issues.map((x) => x.stage), ['detail', 'copy']);
  const report = readFileSync(writeReport(tmp(t), data), 'utf8');
  assert.match(report, /作品标题/);
  assert.match(report, /转写失败/);
});

test('文案与热评分别读取原始缓存，正文空不能算文案可用', (t) => {
  const root = tmp(t);
  mkdirSync(join(root, 'copy/x'), { recursive: true });
  const work = (id) => ({ id, representative: true, copy: { file: 'copy/x/' + id + '.txt', chars: 3 } });
  writeFileSync(join(root, 'copy/x/a.txt'), '标题\n\n正文示例\n\n## 热评\n\n- 例（赞 2）\n');
  writeFileSync(join(root, 'copy/x/b.txt'), '标题\n\n\n');
  const p = board([{ ...row, creator: author, works: [work('a'), work('b'), work('c')] }]);
  assess({ platforms: [p] }, root);
  assert.equal(p.coverage.copies, 1);
  assert.equal(p.coverage.with_comments, 1);
  assert.equal(p.quality, 'partial');
});

test('跨榜复用保留兜底来源，按榜计入覆盖、按平台只计一次', () => {
  const original = { ...row, creator: author, works: [], note: '来自百度收录，可能不全' };
  const copy = { ...row };
  reuse(copy, { e: original, where: '全站榜' });
  delete copy.note; // 旧版跨榜未传播 note
  const data = assess({ platforms: [board([original], 'wechat'), board([copy], 'wechat')] });
  assert.equal(data.by_platform.wechat.coverage.authors, 1);
  assert.equal(data.platforms[1].coverage.sources.baidu.authors, 1);
  assert.equal(copy.evidence.query, 'inconclusive');
  assert.equal(stat(data.platforms[1]).authors, 0);
});

test('昵称、头像不能单独复用，冲突的稳定标识优先', () => {
  assert.equal(whoKey({ ...row, ref: { avatar: 'same' } }), null);
  assert.equal(sameAuthor(row, row), false);
  assert.equal(sameAuthor({ ...row, creator: author }, { ...row, creator: { id: '2' } }), false);
  assert.equal(sameAuthor({ ref: { userId: '42' } }, { ref: { userId: '42' } }), true);
});

test('模糊错误只确认另一位，明确限制立即停，成功解除单次疑点', () => {
  const state = {};
  const error = (code) => newrankError('新快', 'author', { code });
  assert.doesNotMatch(error(4001).message, /登录失效/);
  recordResult(state, 'a', error(4001));
  recordResult(state, 'a', error(4001));
  checkSource(state);
  recordResult(state, 'b');
  recordResult(state, 'c', error(4001));
  checkSource(state);
  recordResult(state, 'd', error(4001));
  assert.throws(() => checkSource(state), /4001/);
  for (const code of [4002, 4003, 4014]) {
    const single = {};
    recordResult(single, 'a', error(code));
    assert.throws(() => checkSource(single), new RegExp(String(code)));
  }
});

test('新视同名须有第二项且候选唯一', () => {
  const e = { ...row, ref: { tag: '教育' } };
  const good = { uid: '1', nickname: row.name, authProfession: '教育' };
  assert.equal(uniqueAuthor([good], e).uid, '1');
  assert.throws(() => uniqueAuthor([{ ...good, authProfession: '其他' }], e));
  assert.throws(() => uniqueAuthor([good, { ...good, uid: '2' }], e));
});

test('新视离线单作者核对稳定映射、榜期和作品窗口', async (t) => {
  const out = tmp(t);
  mkdirSync(join(out, 'cache'));
  const proof = { uid: 'u', name: row.name, tag: '教育' };
  writeFileSync(join(out, 'cache/channels_user.json'), JSON.stringify({ '1': 'u', _verified: { '1': proof } }));
  const video = { uid: 'u', videoId: '123', publishTime: date + ' 20:00:00' };
  const data = { date, lists: { 'u:2026-12-04': { list: [video, { ...video, videoId: '456', publishTime: '2026-12-19 00:00:00' }] } } };
  writeFileSync(join(out, 'cache/channels_works.json'), JSON.stringify(data));
  const result = await channels({ opts: { out, window: 14 }, log() {} }, { ...row, ref: { id: '1', tag: '教育' } }, { date });
  assert.equal(result.creator.id, 'youwant:1');
  assert.deepEqual(result.works.map((w) => w.id), ['123']);
});

test('千瓜跳转无榜期时同轮其他分类不再请求', async () => {
  let calls = 0;
  const ctx = { http: { async request() {
    calls++;
    return { ok: true, redirected: true, text: async () => '<html></html>' };
  } } };
  await assert.rejects(xhs(ctx), /旧入口已跳转/);
  await assert.rejects(xhs(ctx, { category: '教育' }), /旧入口已跳转/);
  assert.equal(calls, 1);
});

test('X 空结果、权限、超时、结构与账号状态分开解释', () => {
  const user = (res) => readUser(res, 'sample');
  assert.throws(() => user({ status: 200, body: { data: {} } }), /暂无法判断/);
  assert.throws(() => user({ status: 403 }), /权限/);
  assert.throws(() => user(null), /超时/);
  assert.throws(() => user({ status: 200, body: 'html' }), /结构/);
  assert.throws(() => user({ status: 200, body: { data: { user: { result: { __typename: 'UserUnavailable', reason: 'Suspended' } } } } }), /Suspended/);
  assert.equal(rateLimited({ status: 429 }), true);
  assert.equal(rateLimited({ status: 200, body: { errors: [{ code: 88 }] } }), true);
  assert.equal(resetTime({ 'X-Rate-Limit-Reset': '121', 'Retry-After': '40' }, 100000), 140000);
  assert.equal(resetTime({ 'Retry-After': 'invalid' }), null);
});

test('X 只从当日榜内选择最近成功的作者，名单与展示排名保持不变', (t) => {
  const out = tmp(t);
  mkdirSync(join(out, date));
  const pending = ['a', 'b', 'c'].map((handle) => ({ entry: { ref: { handle } } }));
  const last = { ...pending[2].entry, creator: author, works: [{ id: '0' }] };
  writeFileSync(join(out, date, 'data.json'), JSON.stringify({ platforms: [board([last])] }));
  const queue = collectionOrder({ opts: { out }, day: '2026-12-19' }, pending);
  assert.deepEqual(queue.map((x) => x.entry.ref.handle), ['c', 'a', 'b']);
  assert.equal(pending[0].entry.ref.handle, 'a');
});

test('同作者只在同榜期、同时区、同窗口复用，用错榜期的旧数据不借来源和作品', () => {
  const indexes = new Map();
  const a = windowIndex(indexes, date, 'Asia/Shanghai', 14);
  a.set('id:12', row);
  assert.equal(windowIndex(indexes, date, 'Asia/Shanghai', 14).get('id:12'), row);
  assert.equal(windowIndex(indexes, '2026-12-17', 'Asia/Shanghai', 14).size, 0);
  assert.equal(windowIndex(indexes, date, 'UTC', 14).size, 0);
  assert.equal(windowIndex(indexes, date, 'Asia/Shanghai', 7).size, 0);
  const original = { ...row, creator: author, works: [{ id: 'a' }], note: '来自百度收录，可能不全' };
  const copy = { ...row, creator: author, same_as: '全站榜 #1', works: original.works };
  const other = board([copy], 'wechat');
  other.board.date = '2026-12-17';
  assess({ platforms: [board([original], 'wechat'), other] });
  assert.equal(copy.evidence.query, 'unknown');
  assert.equal(other.coverage.sources.baidu, undefined);
  assert.equal(other.coverage.works, 0);
});

test('公众号新榜只给近期样本，空列表、窗口外或近期作品都不足以确认完整窗口', () => {
  const start = Date.parse('2026-12-04T00:00:00+08:00'), end = Date.parse('2026-12-18T23:59:59+08:00');
  const old = { published_at: '2026-12-03T15:00:00+08:00' };
  const recent = { published_at: '2026-12-18T12:00:00+08:00' };
  for (const list of [[], [old], [recent], [{ published_at: null }]]) {
    const result = articleWindow(list, start, end, 'newrank');
    assert.equal(result.incomplete, true);
    const p = board([{ ...row, creator: author, ...result }], 'wechat');
    assess({ platforms: [p] });
    assert.equal(p.coverage.empty, 0);
    assert.equal(p.coverage.inconclusive, result.works.length ? 0 : 1);
  }
  assert.equal(articleWindow([old, recent], start, end, 'newrank').incomplete, false);
});

test('B站及抖音分清明确空数组与列表结构异常', () => {
  for (const [label, field] of [['B站', 'created'], ['抖音', 'create_time']]) {
    assert.deepEqual(workList([], label, field), []);
    for (const input of [undefined, null, {}, [{}]]) assert.throws(() => workList(input, label, field), /结构|发布时间/);
    assert.equal(workList([{ [field]: 123 }], label, field).length, 1);
  }
});

test('旧新视映射缺少同名和行业核验记录时标待核，不查用户或作品', async (t) => {
  const out = tmp(t);
  mkdirSync(join(out, 'cache'));
  const file = join(out, 'cache/channels_user.json');
  for (const proof of [undefined, { uid: 'other', name: row.name, tag: '教育' }, { uid: 'u', name: row.name, tag: '科技' }]) {
    const raw = JSON.stringify({ '1': 'u', _verified: { '1': proof } });
    writeFileSync(file, raw);
    const e = { ...row, ref: { id: '1', tag: '教育' } };
    await assert.rejects(channels({ opts: { out, window: 14 } }, e, { date }), /映射待核/);
    assert.equal(readFileSync(file, 'utf8'), raw);
  }
});
