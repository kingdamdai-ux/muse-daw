const patterns = { 'swing-54': [0, 0.08], 'swing-62': [0, 0.24], shuffle: [0, 1 / 3, 0, 0.25] };

export function applyGrooveOffsetTicks(tick, { swing = 0, groove, ppqn = 960 } = {}) {
  const step = ppqn / 4;
  if (tick % step !== 0) return 0;
  const index = tick / step;
  const pattern = groove?.enabled && (groove.template === 'custom' ? groove.steps : patterns[groove.template]);
  const amount = groove?.amountPct ?? groove?.amount ?? 0;
  return (index % 2 ? swing * step : 0) +
    (pattern ? pattern[index % pattern.length] * step * amount / 100 : 0);
}
