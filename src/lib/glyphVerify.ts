import { MARK_FONT_SIZE_PX, WIDTH_TOLERANCE_PX, type EditionDef } from '../domain';

// “实际画出正确版次符号”的两道客观校验：
// 1) document.fonts.check 确认该族能以指定字号覆盖两个 PUA 码位；
// 2) Canvas 用该族测量成对符号的前进宽度，必须与版次契约宽度
//    （A=36px、B=60px @40px）吻合（容差 1.5 CSS px）。
// B 版等待期只挂载系统回退栈、不挂任何 Board 族：回退字体量出的宽度
// 与契约不符，因此 A 版符号或系统替代字形都无法蒙混签认。

export interface GlyphVerifyResult {
  ok: boolean;
  measuredWidth: number;
  checkPassed: boolean;
}

export async function verifyCorrectGlyph(
  def: EditionDef,
  family: string,
): Promise<GlyphVerifyResult> {
  const pair = def.symbolPair.join('');
  const fontSpec = `${MARK_FONT_SIZE_PX}px "${family}"`;

  let checkPassed = false;
  try {
    checkPassed = document.fonts.check(fontSpec, pair);
  } catch {
    checkPassed = false;
  }

  // 双 rAF，确保使用新字体的字形已经完成一次绘制
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false, measuredWidth: Number.NaN, checkPassed };

  ctx.font = `${MARK_FONT_SIZE_PX}px "${family}", "WenQuanYi Zen Hei", "DejaVu Sans", monospace`;
  const measuredWidth = ctx.measureText(pair).width;
  const widthOk = Number.isFinite(measuredWidth)
    && Math.abs(measuredWidth - def.markWidthAt40) <= WIDTH_TOLERANCE_PX;

  return { ok: checkPassed && widthOk, measuredWidth, checkPassed };
}
