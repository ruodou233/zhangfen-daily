// 只在本轮同一条路径内共享失败。明确的限制立即停；歧义错误最多再看另一位原本在榜的作者。
export function problem(stage, message, signal, stop = false) {
  return Object.assign(new Error(message), { stage, signal, stop });
}

export function checkSource(state) {
  if (state.pause) throw state.pause;
}

export function recordResult(state, subject, error) {
  if (!error?.signal) {
    delete state.last;
    return;
  }
  const again = state.last?.signal === error.signal && state.last.subject !== subject;
  if (error.stop || again) {
    state.pause = problem(error.stage, `本轮暂停该来源（${error.message}）`);
  }
  state.last = { signal: error.signal, subject };
}

export function newrankError(product, stage, result) {
  const code = String(result?.code ?? '未知');
  const reason = String(result?.msg ?? '').trim().slice(0, 80);
  const cause = ({
    4001: '原因待核',
    4002: '请核对该产品的登录与权限',
    4014: '本轮按额度限制处理',
  })[code] ?? '请求未成功';
  const stop = ['4002', '4003', '4014'].includes(code) || /权限|限流|额度|登录|付费|验证/.test(reason);
  return problem(stage, `${product}返回 ${code}（${cause}）${reason ? ' ' + reason : ''}`, product + ':' + stage + ':' + code, stop);
}

// 缺字段、非数组或无法判断发布时间都不能证明作者在窗口内没发作品。
export function workList(value, label, timeField) {
  if (!Array.isArray(value)) throw problem('works', label + '作品列表结构无法识别');
  if (value.some((item) => !(Number(item?.[timeField]) > 0))) throw problem('works', label + '作品发布时间无法核对');
  return value;
}
