import { assetUrl } from './urls';

// 按版次加载“本区字形子集”（fonts/<Edition>-0.woff2）。
// 待字校样只校对车站入口（区域 0）：A 版→A-0、B 版→B-0，
// 绝不加载另一版的字体，也不加载 full 全量字体——
//   1) B 版慢料（+300ms）不会在首屏拖累 A 版首看；
//   2) A 版字体不在 B 版等待期就位，从根上杜绝 A 版符号冒充 B 版呈现；
//   3) 两个子集合计约 36 KiB，把字形响应体总量压在 115 KiB 预算以内。
// 同一 URL 的加载 Promise 去重，成功后缓存结果；重复切回该版不再发起请求
// （fromCache=true，requestCount=0），字节数取 Resource Timing 的
// encodedBodySize（woff2 未经额外内容编码时即响应体实际字节）。

export interface LoadedBoardFont {
  family: string;
  url: string;
  bytes: number;
  /** 本次调用是否实际发起了网络请求（false=命中进程内缓存） */
  fromCache: boolean;
  requestCount: number;
}

const inflight = new Map<string, Promise<LoadedBoardFont>>();
const settled = new Map<string, LoadedBoardFont>();

export function boardFontFamily(fontStem: string): string {
  return `Board-${fontStem}`;
}

export function loadBoardFont(fontStem: string): Promise<LoadedBoardFont> {
  const url = assetUrl(`fonts/${fontStem}.woff2`);
  const done = settled.get(url);
  if (done) return Promise.resolve({ ...done, fromCache: true, requestCount: 0 });

  const existing = inflight.get(url);
  if (existing) return existing;

  const pending = (async (): Promise<LoadedBoardFont> => {
    const face = new FontFace(boardFontFamily(fontStem), `url("${url}")`);
    await face.load();
    document.fonts.add(face);
    // 等待字体进入排版可用状态，再做实绘校验
    await document.fonts.ready;

    const entries = performance.getEntriesByName(url, 'resource');
    const entry = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
    const bytes = entry?.encodedBodySize ?? 0;
    const result: LoadedBoardFont = {
      family: boardFontFamily(fontStem),
      url,
      bytes,
      fromCache: false,
      requestCount: 1,
    };
    settled.set(url, result);
    return result;
  })();

  inflight.set(url, pending);
  pending.catch(() => {
    // 失败后允许再次切换时重新发起
    inflight.delete(url);
  });
  return pending;
}
