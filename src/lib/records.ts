import type { SignRecord } from '../domain';

// 待字校样的签认持久化：同一稿只保留“当前版次”的一份有效签认。
// 退回本稿即删除该记录；回到 A 版重新出画并核对后可再次签认。
// 记录结构化保存在 localStorage，关页重开仍可查到当时签认的版次、
// 站码、字形材料与两项等待指标。

const RECORD_KEY = 'waiting-proof-record-v1';
const LEGACY_RECEIPT_KEY = 'sign-approved';

function isSignRecord(value: unknown): value is SignRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (r.edition === 'A' || r.edition === 'B')
    && typeof r.stationCode === 'string'
    && typeof r.signedAt === 'string';
}

export function loadRecord(): SignRecord | null {
  try {
    const raw = localStorage.getItem(RECORD_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isSignRecord(parsed)) return parsed;
    }
  } catch {
    // 存储不可用或内容损坏时按无记录处理
  }
  return null;
}

export function saveRecord(record: SignRecord): SignRecord {
  localStorage.setItem(RECORD_KEY, JSON.stringify(record));
  // 兼容旧台的签认回执键：只保留当前版次
  localStorage.setItem(LEGACY_RECEIPT_KEY, `${record.edition}-${record.area}`);
  return record;
}

/** 退回本稿：撤掉当前稿的有效签认 */
export function clearRecord(): void {
  localStorage.removeItem(RECORD_KEY);
  localStorage.removeItem(LEGACY_RECEIPT_KEY);
}

if (typeof window !== 'undefined') {
  Object.assign(window, {
    __PROOF_RECORD__: () => loadRecord(),
  });
}
