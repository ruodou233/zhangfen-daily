// 昵称和头像都可能重复。只用稳定标识复用，跨榜期或时区不借作品。
export function windowKey(date, tz = 'Asia/Shanghai', days) {
  return JSON.stringify([date, tz, days]);
}

export function windowIndex(index, date, tz, days) {
  const key = windowKey(date, tz, days);
  if (!index.has(key)) index.set(key, new Map());
  return index.get(key);
}

export function whoKey(e) {
  const ref = e.ref ?? {};
  for (const field of ['mid', 'detail', 'id', 'userId', 'starId', 'biz', 'handle']) {
    if (ref[field]) return `${field}:${ref[field]}`;
  }
  return null;
}

export function sameAuthor(a, b) {
  if (a.creator?.id != null && b.creator?.id != null) return String(a.creator.id) === String(b.creator.id);
  const key = whoKey(a);
  return key != null && key === whoKey(b);
}

export function reuse(e, first) {
  const { creator, works, peak, error, note, failure_stage, works_source, incomplete, collected_at, window_end } = first.e;
  Object.assign(e, {
    creator, works, peak, error, note, failure_stage, works_source, incomplete, collected_at, window_end,
    same_as: `${first.where}${first.e.rank ? ` #${first.e.rank}` : ''}`,
  });
}
