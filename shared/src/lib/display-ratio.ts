// Presentation only. Billing, comparisons, imports and editor values keep their original precision.
const ratioFormat = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 2,
  useGrouping: false,
})
export function displayRatio(value: number | string): string {
  const ratio = typeof value === 'string' ? Number(value) : value
  if (typeof value === 'string' && (!value.trim() || !Number.isFinite(ratio))) {
    return value
  }
  if (!Number.isFinite(ratio)) return '—'
  if (ratio === 0) return '0'
  if (Math.abs(ratio) < 0.005) return ratio > 0 ? '<0.01' : '>-0.01'
  return ratioFormat.format(ratio)
}
