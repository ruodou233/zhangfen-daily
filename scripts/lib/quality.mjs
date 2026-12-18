// 只从已有明细计算。status 留给采集调度和旧消费者，quality 表示已取得的证据。
import fs from 'node:fs';
import path from 'node:path';
import { windowKey } from './identity.mjs';

export const qualityLabel = { complete: '完整', partial: '部分可用', ranking_only: '仅榜单', failed: '失败', unknown: '待核' };
export const stageLabel = { ranking: '榜单', author: '作者', works: '作品', detail: '详情', copy: '文案', comments: '热评' };

function explain(text) {
  if (!text) return '';
  // 老版本用结果缺失推断改名。保留原始文件，只修正读出的解释。
  if (/^@\S+ 不存在或已改名$/.test(text)) return '账号查询未返回可识别结果，原因待核';
  if (/新快返回 code=4001\b/.test(text)) return '新快返回 4001，未确认作者映射，原因待核';
  if (/^新榜登录已失效，取不到视频号/.test(text)) return '旧版记录新榜登录异常，需核对新视权限';
  return text;
}

// 评论可用数只指落盘的代表作附带热评。没有附录不能推断评论数为零。
function copyEvidence(copy, root) {
  if (!copy?.file) return { usable: false, comments: null };
  if (!root) return { usable: copy.chars > 0, comments: copy.comments ?? null };
  if (!/^copy\/[\w-]+\/[\w.-]+\.txt$/.test(copy.file)) return { usable: false, comments: null };
  try {
    const text = fs.readFileSync(path.join(root, copy.file), 'utf8');
    const start = text.indexOf('\n\n');
    if (start < 0) return { usable: false, comments: null };
    const [body, hot] = text.slice(start + 2).split('\n## 热评\n');
    return { usable: !!body.trim(), comments: hot ? (hot.match(/^- .+/gm) ?? []).length : null };
  } catch {
    return { usable: false, comments: null };
  }
}

function rowEvidence(e, name, root, first, ranked) {
  const works = Array.isArray(e.works) ? e.works : null;
  if (e.same_as && e.creator && !first) {
    return { quality: 'unknown', query: 'unknown', source: null, representatives: 0, copies: 0, with_comments: 0,
      issues: [{ stage: 'works', reason: '未能核对同作者、同榜期和同一时区的复用来源' }] };
  }
  const note = e.note || first?.note;
  const source = e.works_source ?? first?.works_source ?? (name === 'wechat' && /百度收录/.test(note) ? 'baidu' : null);
  const error = explain(e.error || e.skipped);
  const stage = e.failure_stage || (e.creator && works ? 'detail' : /新快|账号|作者|主页链接|未登录|登录已失效/.test(error) ? 'author' : 'works');
  const issues = [];
  if (error) issues.push({ stage, reason: error });
  const limited = source === 'baidu' || (name === 'wechat' && works?.length === 0) ||
    e.incomplete || first?.incomplete ||
    /可能不全|没取到|翻不到|至少|详情取不到|只取最近|认不出发布时间|只给窗口|改读上传列表|主页没有帖子/.test(note);
  if (limited) issues.push({ stage: 'works', reason: note || '窗口覆盖不全' });
  let copies = 0, with_comments = 0, representatives = 0;
  for (const w of works ?? []) {
    if (!w.representative) continue;
    representatives++;
    const c = copyEvidence(w.copy, root);
    if (c.usable) copies++;
    else issues.push({ stage: 'copy', reason: w.copy_error || (w.copy?.chars === 0 ? '文案为空' : '未取得可用文案') });
    if (c.comments > 0) with_comments++;
    if (w.comments_error) issues.push({ stage: 'comments', reason: w.comments_error });
  }
  let query;
  if (!works || !e.creator) query = error ? 'unavailable' : 'unknown';
  else if (works.length) query = 'available';
  else if (error || limited || (name === 'wechat' && !source)) query = 'inconclusive';
  else query = 'empty';
  const quality = query === 'unavailable' ? (ranked ? 'ranking_only' : 'failed')
    : query === 'unknown' ? 'unknown'
    : issues.length || query === 'inconclusive' ? 'partial' : 'complete';
  return { quality, query, source, representatives, copies, with_comments, issues };
}

function coverage(rows) {
  const count = (test) => rows.filter(test).length;
  const sum = (get) => rows.reduce((n, r) => n + get(r), 0);
  const counts = {
    entries: rows.length, authors: count((e) => e.creator), with_works: count((e) => e.evidence.query === 'available'),
    empty: count((e) => e.evidence.query === 'empty'), unavailable: count((e) => e.evidence.query === 'unavailable'),
    inconclusive: count((e) => e.evidence.query === 'inconclusive'), unknown: count((e) => e.evidence.query === 'unknown'),
    works: sum((e) => e.evidence.query === 'available' ? e.works.length : 0), representatives: sum((e) => e.evidence.representatives),
    copies: sum((e) => e.evidence.copies), with_comments: sum((e) => e.evidence.with_comments),
  };
  const sources = {};
  for (const name of ['newrank', 'baidu', 'unknown']) {
    const es = rows.filter((e) => (e.evidence.source ?? 'unknown') === name && e.creator);
    const withWorks = es.filter((e) => e.evidence.query === 'available');
    if (es.length) sources[name] = { authors: es.length, with_works: withWorks.length, works: withWorks.reduce((n, e) => n + e.works.length, 0) };
  }
  return { ...counts, sources };
}

function issuesOf(p) {
  const issues = new Map();
  function add(stage, reason) {
    const item = issues.get(stage) ?? { stage, occurrences: 0, example: reason };
    item.occurrences++;
    issues.set(stage, item);
  }
  if (p.error) add('ranking', explain(p.error));
  else if (!p.ranking_valid) add('ranking', '榜期或排名明细不足');
  for (const e of p.entries) for (const issue of e.evidence.issues) add(issue.stage, issue.reason);
  return [...issues.values()];
}

function boardQuality(p) {
  if (!p.ranking_valid) return p.error || ['failed', 'unavailable', 'skipped'].includes(p.status) ? 'failed' : 'unknown';
  if (p.entries.every((e) => e.quality === 'ranking_only')) return 'ranking_only';
  if (p.entries.every((e) => e.quality === 'unknown')) return 'unknown';
  return !p.error && p.entries.every((e) => e.quality === 'complete') ? 'complete' : 'partial';
}

// 按榜统计包含复用行。跨榜汇总只计实际采过的一次，避免重复放大覆盖。
export function assess(data, root) {
  const originals = new Map();
  const annotate = (e, name, ranked, date, tz) => {
    const key = e.creator?.id != null && date ? JSON.stringify([name, String(e.creator.id), windowKey(date, tz, data.opts?.window)]) : null;
    e.evidence = rowEvidence(e, name, root, e.same_as && key ? originals.get(key) : null, ranked);
    e.quality = e.evidence.quality;
    if (!e.same_as && key) originals.set(key, e);
  };
  const groups = new Map();
  for (const p of data.platforms) {
    p.entries ??= [];
    const date = p.board?.date;
    p.ranking_valid = !!p.entries.length && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().slice(0, 10) === date && p.entries.every((e) => e.rank > 0 && e.name);
    for (const e of p.entries) annotate(e, p.name, p.ranking_valid, p.board?.date, p.board?.tz);
    p.coverage = coverage(p.entries);
    if (p.name !== 'wechat') delete p.coverage.sources;
    p.issues = issuesOf(p);
    p.quality = boardQuality(p);
    if (!groups.has(p.name)) groups.set(p.name, []);
    groups.get(p.name).push(p);
  }
  for (const f of data.focus ?? []) for (const x of f.accounts ?? []) annotate(x, x.platform, false, data.date);
  data.by_platform = Object.fromEntries([...groups].map(([name, boards]) => {
    const values = [...new Set(boards.map((p) => p.quality))];
    const totals = coverage(boards.flatMap((p) => p.entries.filter((e) => !e.same_as)));
    if (name !== 'wechat') delete totals.sources;
    const quality = values.length === 1 ? values[0]
      : values.some((x) => ['complete', 'partial'].includes(x)) ? 'partial'
      : values.includes('ranking_only') ? 'ranking_only' : 'unknown';
    return [name, { quality, boards: boards.length, valid_boards: boards.filter((p) => p.ranking_valid).length, coverage: totals }];
  }));
  return data;
}

// 旧摘要字段保留原口径，复用行只算第一次。新消费者使用 coverage。
export function stat(p) {
  const ok = p.entries.filter((e) => e.creator && !e.same_as);
  const works = ok.flatMap((e) => e.works ?? []);
  return {
    status: p.status, quality: p.quality, ranking_valid: p.ranking_valid, board_date: p.board?.date ?? null, timezone: p.board?.tz ?? null,
    entries: p.entries.length, authors: ok.length, works: works.length,
    copies: works.filter((w) => w.copy?.chars).length, no_speech: works.filter((w) => w.copy?.chars === 0).length,
    elapsed_s: p.elapsed_s ?? 0, coverage: p.coverage, issues: p.issues, ...(p.error ? { error: p.error } : {}),
  };
}
