import { readRecords } from './records.mjs';

export const KINDS = ['pilot', 'grant', 'trial', 'signoff', 'receipt', 'amendment'];

const TIME_FIELDS = ['effectiveAt', 'happenedAt', 'signedAt', 'receivedAt'];

/**
 * 装载全部来源资料，返回按资料类型分组的数据集。
 * 各来源分别报告的事实原样保留，不在装载阶段合并。
 */
export async function loadDataset() {
  const entries = await Promise.all(
    KINDS.map(async (kind) => [kind, await readRecords(kind)]),
  );
  return Object.fromEntries(entries);
}

export function parseTime(value) {
  if (value === null || value === undefined) return null;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) {
    throw new TypeError('无法解析的时间字符串：' + value);
  }
  return time;
}

/** 数据集中最晚的一个已报告时刻；空值（尚未发生）不参与。 */
export function latestMoment(dataset) {
  let latest = null;
  for (const kind of KINDS) {
    for (const record of dataset[kind] ?? []) {
      for (const field of TIME_FIELDS) {
        if (record[field] == null) continue;
        const time = parseTime(record[field]);
        if (latest === null || time > latest) latest = time;
      }
    }
  }
  if (latest === null) throw new Error('资料中没有任何可比较的时间字段');
  return latest;
}

export function resolveAt(dataset, at) {
  if (at === undefined || at === null || at === '') return latestMoment(dataset);
  return parseTime(at);
}

/** 在给定时刻已经生效的馆方许可。 */
export function effectiveGrants(dataset, at) {
  return dataset.grant.filter((grant) => {
    const effectiveAt = parseTime(grant.effectiveAt);
    return effectiveAt !== null && effectiveAt <= at;
  });
}

/**
 * 同一试点、同一馆点、同一用途的许可按 revision 迭代，
 * 取给定时刻已生效的最高版本，即馆方当前公布的有效许可。
 */
export function currentGrant(pilot, site, purpose, dataset, at) {
  const candidates = effectiveGrants(dataset, at)
    .filter(
      (grant) =>
        grant.pilot === pilot &&
        grant.site === site &&
        grant.purpose === purpose,
    )
    .sort((a, b) => b.revision - a.revision);
  return candidates[0] ?? null;
}

/** 列出同一 (pilot, site, purpose) 下的全部历史版本，用于识别被收窄的范围。 */
export function grantRevisions(pilot, site, purpose, dataset) {
  return dataset.grant
    .filter(
      (grant) =>
        grant.pilot === pilot &&
        grant.site === site &&
        grant.purpose === purpose,
    )
    .sort((a, b) => a.revision - b.revision);
}

export function findPilot(dataset, pilotId) {
  return dataset.pilot.find((pilot) => pilot.id === pilotId) ?? null;
}

export function findObservation(dataset, observationRef) {
  return dataset.trial.find((trial) => trial.sign === observationRef) ?? null;
}

export function findSignoff(dataset, signoffId) {
  return dataset.signoff.find((signoff) => signoff.id === signoffId) ?? null;
}

export function receiptsForSignoff(dataset, signoffId) {
  return dataset.receipt.filter((receipt) => receipt.signoff === signoffId);
}
