import type { Edition } from '../domain';

// 每个版次一条核验遥测：阶段、字形请求数、实收字节、实绘宽度，
// 以及题面要求记录的两项等待：
//   firstPaintMs —— 从打开页面到 A 版首次正确出画；
//   switchWaitMs —— 从切换到某版到该版正确出画、可以签认。
// 挂到 window.__PROOF_TELEMETRY__ 供 Playwright 核验脚本与页面面板读取。

export type CheckPhase =
  | 'idle'
  | 'font-loading'
  | 'verifying'
  | 'ready'
  | 'error';

export interface EditionTelemetry {
  edition: Edition;
  phase: CheckPhase;
  /** 字形子集 URL */
  fontUrl: string | null;
  /** 实际发起的字形请求次数（同一 URL 去重，重复切换不重复计数） */
  fontRequests: number;
  /** 字形响应体实收字节（Resource Timing encodedBodySize） */
  fontBytes: number;
  /** 本次切换发起加载的 performance.now()，每次换版重置 */
  switchStartedAt: number | null;
  /** 字体加载完成时刻 */
  fontLoadedAt: number | null;
  /** Canvas 实测成对符号宽度（CSS px @40） */
  measuredWidth: number | null;
  /** 正确版次符号实际画出、可签认的时刻 */
  paintedAt: number | null;
  /** 从打开页面到 A 版首次正确出画的等待毫秒 */
  firstPaintMs: number | null;
  /** 从切换到本版到本版可签认的等待毫秒 */
  switchWaitMs: number | null;
  message: string;
}

type Listener = (snapshot: Record<Edition, EditionTelemetry>) => void;

function blank(edition: Edition, fontUrl: string | null): EditionTelemetry {
  return {
    edition,
    phase: 'idle',
    fontUrl,
    fontRequests: 0,
    fontBytes: 0,
    switchStartedAt: null,
    fontLoadedAt: null,
    measuredWidth: null,
    paintedAt: null,
    firstPaintMs: null,
    switchWaitMs: null,
    message: '尚未切换到该版',
  };
}

class TelemetryStore {
  private items: Record<Edition, EditionTelemetry>;
  private listeners = new Set<Listener>();

  constructor(urls: Record<Edition, string | null>) {
    this.items = { A: blank('A', urls.A), B: blank('B', urls.B) };
  }

  /** 一次换版开始：重置本次切换相关字段，但累计请求/字节保留 */
  beginSwitch(edition: Edition, fontUrl: string, at: number): void {
    const t = this.items[edition];
    t.phase = 'font-loading';
    t.fontUrl = fontUrl;
    t.switchStartedAt = at;
    t.fontLoadedAt = null;
    t.measuredWidth = null;
    t.paintedAt = null;
    t.switchWaitMs = null;
    t.message = '字形未到齐，站码与中阿对照文字可先行核对';
    this.emit();
  }

  update(edition: Edition, patch: Partial<EditionTelemetry>): void {
    Object.assign(this.items[edition], patch);
    this.emit();
  }

  /** 正确出画：固化两项等待指标 */
  markReady(
    edition: Edition,
    at: number,
    measuredWidth: number,
    firstPaintMs: number | null,
  ): void {
    const t = this.items[edition];
    t.phase = 'ready';
    t.paintedAt = at;
    t.measuredWidth = measuredWidth;
    t.switchWaitMs = t.switchStartedAt != null ? Math.round(at - t.switchStartedAt) : null;
    if (edition === 'A' && t.firstPaintMs == null) {
      t.firstPaintMs = firstPaintMs ?? Math.round(at);
    }
    t.message = `正确${edition}版符号已实际画出（实测成对宽 ${measuredWidth.toFixed(1)}px），可以签认`;
    this.emit();
  }

  markError(edition: Edition, message: string): void {
    this.items[edition].phase = 'error';
    this.items[edition].message = message;
    this.emit();
  }

  get(edition: Edition): EditionTelemetry {
    return this.items[edition];
  }

  snapshot(): Record<Edition, EditionTelemetry> {
    return { A: { ...this.items.A }, B: { ...this.items.B } };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.snapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

export const telemetry = new TelemetryStore({ A: null, B: null });

declare global {
  interface Window {
    __PROOF_TELEMETRY__?: () => Record<Edition, EditionTelemetry>;
  }
}

if (typeof window !== 'undefined') {
  window.__PROOF_TELEMETRY__ = () => telemetry.snapshot();
}
