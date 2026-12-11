import { EDITION_ORDER, GLYPH_BUDGET_BYTES } from '../domain';
import type { EditionTelemetry } from '../lib/telemetry';

interface TelemetryPanelProps {
  telemetry: Record<string, EditionTelemetry>;
  totalBytes: number;
  totalRequests: number;
}

const KIB = 1024;

const PHASE_LABEL: Record<string, string> = {
  idle: '未开始',
  'font-loading': '等字形',
  verifying: '校验中',
  ready: '已出画可签认',
  error: '核验失败',
};

export function TelemetryPanel({ telemetry, totalBytes, totalRequests }: TelemetryPanelProps) {
  const budgetOk = totalBytes <= GLYPH_BUDGET_BYTES;
  return (
    <section className="panel telemetry-panel" aria-labelledby="telemetry-title">
      <h2 id="telemetry-title">到达遥测（A 版首看 · 换版可签认等待 · 字形请求 · 实收字节）</h2>
      <div className="table-wrap">
        <table className="telemetry-table" id="telemetry-table">
          <thead>
            <tr>
              <th scope="col">版次</th>
              <th scope="col">阶段</th>
              <th scope="col">A 版首看等待(ms)</th>
              <th scope="col">换版→可签认等待(ms)</th>
              <th scope="col">字形请求</th>
              <th scope="col">实收字形字节</th>
              <th scope="col">实测成对宽(px)</th>
            </tr>
          </thead>
          <tbody>
            {EDITION_ORDER.map((ed) => {
              const t = telemetry[ed];
              return (
                <tr key={ed} data-telemetry-edition={ed}>
                  <td className="cell-id">{ed} 版（车站入口）</td>
                  <td data-tele-field="phase">{t ? PHASE_LABEL[t.phase] ?? t.phase : '—'}</td>
                  <td className="num" data-tele-field="first-paint">{t?.firstPaintMs ?? '—'}</td>
                  <td className="num" data-tele-field="switch-wait">{t?.switchWaitMs ?? '—'}</td>
                  <td className="num" data-tele-field="requests">{t?.fontRequests ?? 0}</td>
                  <td className="num" data-tele-field="bytes">{t?.fontBytes ?? 0}</td>
                  <td className="num" data-tele-field="width">
                    {t?.measuredWidth != null && Number.isFinite(t.measuredWidth)
                      ? t.measuredWidth.toFixed(1)
                      : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={`budget-bar ${budgetOk ? 'budget-ok' : 'budget-over'}`} data-glyph-budget={GLYPH_BUDGET_BYTES}>
        <span>
          字形响应体合计（打开 → 返回 A 版）：
          <strong data-total-glyph-bytes={totalBytes}>{totalBytes}</strong> 字节
          （{(totalBytes / KIB).toFixed(2)} KiB）／预算 {GLYPH_BUDGET_BYTES} 字节（{GLYPH_BUDGET_BYTES / KIB} KiB）
        </span>
        <span className="budget-verdict" data-budget-pass={budgetOk ? 'true' : 'false'}>
          {budgetOk ? '✓ 传输预算成立' : '✗ 超出预算'}；字形请求合计 {totalRequests} 次
        </span>
      </div>
    </section>
  );
}
