// 待字校样的领域模型与题面固定数据。
// 同一块“车站入口”导向牌存在 A / B 两个同名版次：
// 区域、站码、中阿对照文案与 PUA 符号码位两版完全一致，
// 只有字形轮廓与前进宽度不同（A 成对 36px、B 成对 60px @40px）。
// 换版只换字形族，符号槽宽度按当前版次契约首帧预留，文案不参与重排。

export type Edition = 'A' | 'B';

/** 本台只校对一块牌：车站入口（区域 0） */
export const AREA_INDEX = 0;
export const AREA_NAME = '车站入口';
export const STATION_CODE = 'B12';
export const WORDING = '出口 B12 · المخرج';

/** 校样符号的渲染字号（CSS px），与题给样式一致 */
export const MARK_FONT_SIZE_PX = 40;

/** 传输预算：从打开到返回 A 版，字形响应体实收上限（字节）= 115 KiB */
export const GLYPH_BUDGET_BYTES = 115 * 1024;

/** 出口编号（站码）文字在“等待 → 正确出画”之间允许的最大横向位移（CSS px） */
export const MAX_STATION_SHIFT_PX = 4;

/** 实绘宽度与版次契约的允许偏差（CSS px） */
export const WIDTH_TOLERANCE_PX = 1.5;

const pua = (cp: number) => String.fromCharCode(cp);

export interface EditionDef {
  edition: Edition;
  /** 本区字形子集文件名主干，如 A-0 / B-0 */
  fontStem: string;
  /** 40 CSS px 字号下成对符号的规定前进宽度（题面契约） */
  markWidthAt40: number;
  /** 成对导向符号使用的两个私用区码位字符（两版同码位、不同轮廓） */
  symbolPair: [string, string];
}

export const EDITIONS: Record<Edition, EditionDef> = {
  A: {
    edition: 'A',
    fontStem: 'A-0',
    markWidthAt40: 36,
    symbolPair: [pua(0xe100), pua(0xe105)],
  },
  B: {
    edition: 'B',
    fontStem: 'B-0',
    markWidthAt40: 60,
    symbolPair: [pua(0xe100), pua(0xe105)],
  },
};

export const EDITION_ORDER: Edition[] = ['A', 'B'];

/** 当前版次的有效签认记录；退回即删除，回 A 重新出画后可再次签认 */
export interface SignRecord {
  /** 被签认的版次，同稿只保留一份有效签认 */
  edition: Edition;
  area: typeof AREA_INDEX;
  areaName: string;
  stationCode: string;
  wording: string;
  fontStem: string;
  /** ISO 签认时间 */
  signedAt: string;
  /** 从打开页面到 A 版首次正确出画的等待毫秒 */
  firstPaintMs: number;
  /** 从切换到该版到该版可签认（正确出画）的等待毫秒 */
  switchWaitMs: number;
  /** 本版字形请求数（去重后实际发起的 URL 请求） */
  glyphRequests: number;
  /** 本版字形响应体实收字节 */
  glyphBytes: number;
}
