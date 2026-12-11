import { AREA_NAME, EDITION_ORDER, STATION_CODE, WORDING, type Edition } from './domain';
import { useWaitingProof } from './hooks/useWaitingProof';
import { ProofCard } from './components/ProofCard';
import { TelemetryPanel } from './components/TelemetryPanel';

export default function App() {
  const {
    edition,
    def,
    card,
    record,
    telemetrySnapshot,
    totalGlyphBytes,
    totalGlyphRequests,
    switchEdition,
    sign,
    reject,
  } = useWaitingProof();

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1>多语导向牌待字校样台</h1>
          <p className="subtitle">
            印制班 <strong>BATCH-197</strong> · {AREA_NAME}单牌双版校样 · 站码 {STATION_CODE} · 文案“{WORDING}”
          </p>
        </div>
      </header>

      <section className="notice" aria-label="校样规则">
        <p>
          同一块牌的 A / B 同名版次只换字形、不换文案。等待字形期间站码与中阿对照文字始终完整可读，
          符号槽按版次契约在首帧固定预留（A 成对 36px、B 成对 60px @40px），符号未实际出画前
          <strong>签认按钮保持禁用</strong>，A 版符号不会算作 B 版呈现；退回本稿即撤掉当前有效签认。
        </p>
      </section>

      <nav className="revision-nav" aria-label="版次切换">
        {EDITION_ORDER.map((ed: Edition) => (
          <button
            key={ed}
            type="button"
            className={`revision-btn revision-${ed.toLowerCase()}${ed === edition ? ' is-active' : ''}`}
            data-revision={ed}
            aria-pressed={ed === edition}
            onClick={() => switchEdition(ed)}
          >
            切换到 {ed} 版
          </button>
        ))}
        <output className="current-revision" data-current-revision={edition}>
          当前校样：{edition} 版（{def.fontStem}.woff2，契约成对宽 {def.markWidthAt40}px）
        </output>
      </nav>

      <ProofCard
        edition={edition}
        card={card}
        record={record}
        symbolPair={def.symbolPair.join('')}
        onSign={sign}
        onReject={reject}
      />

      <section className="panel record-panel" aria-labelledby="record-title">
        <h2 id="record-title">本稿有效签认（退回即撤销，关页重开仍可查）</h2>
        {record ? (
          <table className="record-table" id="record-table">
            <tbody>
              <tr data-record-edition={record.edition}>
                <th scope="row">版次</th>
                <td data-field="edition">{record.edition} 版</td>
                <th scope="row">区域</th>
                <td data-field="area">{record.area} · {record.areaName}</td>
              </tr>
              <tr>
                <th scope="row">站码</th>
                <td data-field="stationCode">{record.stationCode}</td>
                <th scope="row">字形材料</th>
                <td data-field="font">{record.fontStem}.woff2</td>
              </tr>
              <tr>
                <th scope="row">A 版首看等待</th>
                <td data-field="first-paint">{record.firstPaintMs} ms</td>
                <th scope="row">换版可签认等待</th>
                <td data-field="switch-wait">{record.switchWaitMs} ms</td>
              </tr>
              <tr>
                <th scope="row">字形请求 / 字节</th>
                <td data-field="glyph">{record.glyphRequests} 次 / {record.glyphBytes} B</td>
                <th scope="row">签认时间</th>
                <td data-field="signed-at">{new Date(record.signedAt).toLocaleString('zh-CN', { hour12: false })}</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p className="empty-hint" data-records-empty="true">当前无有效签认：等待正确版次符号实际出画后即可签认；退回后此处置空。</p>
        )}
      </section>

      <TelemetryPanel
        telemetry={telemetrySnapshot}
        totalBytes={totalGlyphBytes}
        totalRequests={totalGlyphRequests}
      />

      <footer className="app-footer">
        <p>
          核验条件：720×640 空缓存 Chromium · CPU 4× 降速 · 下载 300 KiB/s · 往返 100 ms ·
          B 版字形服务端额外延时 300 ms。站码与中阿对照文案使用系统字体，字形到货前后始终完整可读；
          出口编号文字从等待到正确出画的横向位移 ≤ 4 CSS px；打开到返回 A 版的字形响应体 ≤ 115 KiB。
        </p>
      </footer>
    </main>
  );
}
