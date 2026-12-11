import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AREA_INDEX,
  AREA_NAME,
  EDITIONS,
  STATION_CODE,
  WORDING,
  type Edition,
  type EditionDef,
  type SignRecord,
} from '../domain';
import { telemetry, type CheckPhase } from '../lib/telemetry';
import { loadBoardFont } from '../lib/fontLoader';
import { verifyCorrectGlyph } from '../lib/glyphVerify';
import { clearRecord, loadRecord, saveRecord } from '../lib/records';
import { wallClockIso } from '../lib/urls';

export interface EditionCard {
  phase: CheckPhase;
  message: string;
  /** 首帧即按版次契约预留的符号槽宽度（CSS px），不随字体到达变化 */
  markWidth: number;
  /** 仅在客观验宽通过后才出现的字体族；等待期为 null（只用系统回退栈） */
  family: string | null;
}

function initialCards(): Record<Edition, EditionCard> {
  return {
    A: { phase: 'idle', message: '尚未开始核验', markWidth: EDITIONS.A.markWidthAt40, family: null },
    B: { phase: 'idle', message: '尚未开始核验', markWidth: EDITIONS.B.markWidthAt40, family: null },
  };
}

export interface WaitingProofApi {
  edition: Edition;
  def: EditionDef;
  cards: Record<Edition, EditionCard>;
  card: EditionCard;
  record: SignRecord | null;
  telemetrySnapshot: ReturnType<typeof telemetry.snapshot>;
  totalGlyphBytes: number;
  totalGlyphRequests: number;
  switchEdition: (edition: Edition) => void;
  sign: () => void;
  reject: () => void;
}

export function useWaitingProof(): WaitingProofApi {
  const [edition, setEdition] = useState<Edition>('A');
  const [cards, setCards] = useState<Record<Edition, EditionCard>>(initialCards);
  const [record, setRecord] = useState<SignRecord | null>(() => loadRecord());
  const [telemetrySnapshot, setTelemetrySnapshot] = useState(() => telemetry.snapshot());

  /** 导航起点近似值：模块首次挂载时 performance.now() */
  const navStartRef = useRef<number>(performance.now());
  /** 换版代次：过期的核验流水线不得回写状态（快速来回切换的竞态保护） */
  const runSeqRef = useRef(0);

  useEffect(() => telemetry.subscribe(setTelemetrySnapshot), []);

  const patchCard = useCallback((ed: Edition, patch: Partial<EditionCard>) => {
    setCards((prev) => ({ ...prev, [ed]: { ...prev[ed], ...patch } }));
  }, []);

  /**
   * 换版核验流水线（仅加载本版本区子集）：
   * 加载本版字形 → 客观校验码位覆盖与成对实绘宽度 → ready。
   * 等待期不挂载任何 Board 族，A 版字体不会出现在 B 版符号栈中。
   */
  const runEdition = useCallback(
    async (ed: Edition, seq: number) => {
      const def = EDITIONS[ed];
      const startedAt = performance.now();
      telemetry.beginSwitch(ed, `fonts/${def.fontStem}.woff2`, startedAt);
      patchCard(ed, {
        phase: 'font-loading',
        family: null,
        message: `${ed} 版字形未到齐：站码与中阿对照文字可先核对，符号槽已按 ${def.markWidthAt40}px 预留`,
      });

      try {
        const font = await loadBoardFont(def.fontStem);
        if (seq !== runSeqRef.current) return; // 已被更新的切换取代

        telemetry.update(ed, {
          phase: 'font-loading',
          fontUrl: font.url,
          // 缓存命中（requestCount=0）不重复计请求数与字节
          fontRequests: telemetry.get(ed).fontRequests + font.requestCount,
          fontBytes: telemetry.get(ed).fontBytes + (font.fromCache ? 0 : font.bytes),
          fontLoadedAt: performance.now(),
        });

        patchCard(ed, { phase: 'verifying', message: '字形已响应，正在客观校验实际画出的版次符号…' });
        const result = await verifyCorrectGlyph(def, font.family);
        if (seq !== runSeqRef.current) return;

        telemetry.update(ed, { measuredWidth: result.measuredWidth });
        if (!result.ok) {
          throw new Error(
            `版次符号校验未通过：实测成对宽 ${Number.isFinite(result.measuredWidth)
              ? result.measuredWidth.toFixed(1)
              : 'NaN'}px，期望 ${def.markWidthAt40}px（${ed} 版 @40px）`,
          );
        }

        const paintedAt = performance.now();
        telemetry.markReady(
          ed,
          paintedAt,
          result.measuredWidth,
          ed === 'A' ? Math.round(paintedAt - navStartRef.current) : null,
        );
        patchCard(ed, {
          phase: 'ready',
          family: font.family,
          message: `正确${ed}版符号已按字宽实际出画（成对宽 ${result.measuredWidth.toFixed(1)}px），核对无误后可签认`,
        });
      } catch (err) {
        if (seq !== runSeqRef.current) return;
        const message = err instanceof Error ? err.message : '未知核验错误';
        telemetry.markError(ed, `校样核验失败：${message}`);
        patchCard(ed, { phase: 'error', message: `校样核验失败：${message}` });
      }
    },
    [patchCard],
  );

  const switchEdition = useCallback(
    (ed: Edition) => {
      if (ed === edition) return;
      setEdition(ed);
      const seq = runSeqRef.current + 1;
      runSeqRef.current = seq;
      // 已就绪过的版次（字体已缓存）仍重跑一次客观校验，保证“出画才可签认”
      void runEdition(ed, seq);
    },
    [edition, runEdition],
  );

  // 首帧：以 A 版为基准自动开始核验（A 版首看）
  useEffect(() => {
    const seq = runSeqRef.current + 1;
    runSeqRef.current = seq;
    void runEdition('A', seq);
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sign = useCallback(() => {
    const card = cards[edition];
    const t = telemetry.get(edition);
    // 硬闸门：只有当前版次正确符号实绘且客观验宽通过才接受签认
    if (card.phase !== 'ready' || !card.family || t.phase !== 'ready') return;
    const def = EDITIONS[edition];
    const next: SignRecord = {
      edition,
      area: AREA_INDEX,
      areaName: AREA_NAME,
      stationCode: STATION_CODE,
      wording: WORDING,
      fontStem: def.fontStem,
      signedAt: wallClockIso(),
      firstPaintMs: telemetry.get('A').firstPaintMs ?? 0,
      switchWaitMs: t.switchWaitMs ?? 0,
      glyphRequests: t.fontRequests,
      glyphBytes: t.fontBytes,
    };
    saveRecord(next);
    setRecord(next);
  }, [cards, edition]);

  const reject = useCallback(() => {
    // 退回本稿：撤掉本稿当前的有效签认（无论它属于哪个版次）
    clearRecord();
    setRecord(null);
  }, []);

  const totalGlyphBytes = useMemo(
    () => (telemetrySnapshot.A.fontBytes || 0) + (telemetrySnapshot.B.fontBytes || 0),
    [telemetrySnapshot],
  );
  const totalGlyphRequests = useMemo(
    () => (telemetrySnapshot.A.fontRequests || 0) + (telemetrySnapshot.B.fontRequests || 0),
    [telemetrySnapshot],
  );

  return {
    edition,
    def: EDITIONS[edition],
    cards,
    card: cards[edition],
    record,
    telemetrySnapshot,
    totalGlyphBytes,
    totalGlyphRequests,
    switchEdition,
    sign,
    reject,
  };
}
