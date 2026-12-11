import type { CSSProperties } from 'react';
import {
  AREA_NAME,
  STATION_CODE,
  WORDING,
  type Edition,
} from '../domain';
import type { EditionCard } from '../hooks/useWaitingProof';
import type { SignRecord } from '../domain';

interface ProofCardProps {
  edition: Edition;
  card: EditionCard;
  record: SignRecord | null;
  symbolPair: string;
  onSign: () => void;
  onReject: () => void;
}

/** 把完整中阿文案在站码处拆开，仅给站码包一层可测量的 span；文本逐字不变 */
function splitWording(wording: string, code: string): [string, string] {
  const idx = wording.indexOf(code);
  if (idx < 0) return [wording, ''];
  return [wording.slice(0, idx), wording.slice(idx + code.length)];
}

export function ProofCard({ edition, card, record, symbolPair, onSign, onReject }: ProofCardProps) {
  const [beforeCode, afterCode] = splitWording(WORDING, STATION_CODE);
  const canSign = card.phase === 'ready' && !!card.family;
  const glyphVisible = canSign;

  return (
    <article
      id="proof"
      className={`proof-card phase-${card.phase}${record ? ' is-signed' : ''}`}
      data-edition={edition}
      data-state={card.phase}
      data-signed={record ? 'true' : 'false'}
    >
      <header className="card-head">
        <h2>
          <span className="area-name">{AREA_NAME}</span>
          <span className={`edition-tag edition-${edition.toLowerCase()}`} data-edition-tag={edition}>
            {edition} 版符号
          </span>
        </h2>
        {record && (
          <span className="signed-badge" data-signed-at={record.signedAt} title={`签认时间 ${record.signedAt}`}>
            ✓ 已签认（{record.edition} 版）
          </span>
        )}
      </header>

      <p className="proof-line">
        <span
          className="mark-slot"
          data-mark-slot="true"
          style={{ ['--mark-w' as string]: `${card.markWidth}px` } as CSSProperties}
        >
          <span
            className="glyph"
            data-glyph="true"
            data-glyph-ready={glyphVisible ? 'true' : 'false'}
            data-expected-width={card.markWidth}
            style={{
              // 等待期只挂系统回退栈，绝不挂任何 Board 族；
              // 且不可见，A 版符号不可能在 B 版等待时呈现
              visibility: glyphVisible ? 'visible' : 'hidden',
              ...(card.family
                ? { fontFamily: `"${card.family}", "WenQuanYi Zen Hei", "DejaVu Sans", monospace` }
                : { fontFamily: '"WenQuanYi Zen Hei", "DejaVu Sans", monospace' }),
            }}
            aria-label={`${edition} 版${AREA_NAME}成对导向符号`}
            role="img"
          >
            {symbolPair}
          </span>
        </span>
        <bdi className="wording" dir="rtl">
          {beforeCode}
          <span className="station-code" data-station-code={STATION_CODE} dir="ltr">
            {STATION_CODE}
          </span>
          {afterCode}
        </bdi>
      </p>

      <p className={`status status-${card.phase}`} data-status role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true" />
        {card.message}
      </p>

      <div className="actions">
        <button
          type="button"
          id="approve"
          className="sign"
          data-sign="true"
          disabled={!canSign}
          aria-disabled={!canSign}
          title={canSign ? `签认当前 ${edition} 版校样` : '正确版次符号实际出画并通过校验后方可签认'}
          onClick={onSign}
        >
          签认当前校样
        </button>
        <button
          type="button"
          id="reject"
          className="reject"
          data-reject="true"
          disabled={!record}
          aria-disabled={!record}
          title={record ? '退回本稿：撤掉当前有效签认' : '本稿尚无有效签认'}
          onClick={onReject}
        >
          退回本稿
        </button>
      </div>

      <output id="receipt" className="receipt-line" data-receipt-edition={record?.edition ?? ''}>
        {record
          ? `有效签认：${record.edition} 版 / ${record.areaName} / ${record.stationCode} · ${new Date(record.signedAt).toLocaleString('zh-CN', { hour12: false })}`
          : '当前无有效签认'}
      </output>
    </article>
  );
}
