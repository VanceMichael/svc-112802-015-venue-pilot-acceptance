import {
  currentGrant,
  effectiveGrants,
  findObservation,
  findPilot,
  grantRevisions,
  parseTime,
  receiptsForSignoff,
  resolveAt,
} from './model.mjs';

export const WAIT_REASONS = Object.freeze({
  MATERIAL: '材料',
  VENUE_PERMIT: '场地许可',
  VENUE_CONSENT: '馆方同意',
  SIGNATURE: '签收',
  PAYMENT: '付款',
});

const BUYER = '采购联合体';
const VENUE_PARTIES = Object.freeze({
  'hall-7': '馆七',
  'hall-9': '馆九',
});
const FORMAL_PURPOSE = '正式';

function venueParty(site) {
  return VENUE_PARTIES[site] ?? null;
}

/** 验收记录未写 site 时（如跨馆复用尚未落馆），从试点唯一馆点推导。 */
export function resolveSite(signoff, pilotRecord, observation) {
  if (signoff.site) return signoff.site;
  if (pilotRecord?.venues?.length === 1) return pilotRecord.venues[0];
  return observation?.source ?? null;
}

/**
 * 现场观察在执行时刻是否落在馆方已生效许可内。
 * 许可按试点、执行馆点、房间、使用人群逐项核对；后续许可收窄不溯及既往。
 */
export function observationValidity(dataset, observation) {
  const happenedAt = parseTime(observation.happenedAt);
  const grant =
    effectiveGrants(dataset, happenedAt)
      .filter(
        (candidate) =>
          candidate.pilot === observation.pilot &&
          candidate.site === observation.source &&
          candidate.rooms.includes(observation.room) &&
          candidate.visitorGroups.includes(observation.visitorGroup),
      )
      .sort((a, b) => b.revision - a.revision)[0] ?? null;

  const reasons = [];
  if (grant === null) {
    reasons.push(
      `观察 ${observation.sign} 执行时（${observation.happenedAt}）馆点 ${observation.source} 没有覆盖房间 ${observation.room}、人群 ${observation.visitorGroup} 的有效许可`,
    );
  }
  return {
    observation: observation.sign,
    executedAt: observation.happenedAt,
    validAtExecution: grant !== null,
    grant,
    reasons,
  };
}

/**
 * 变更约定的生效状态：
 * effectiveAt 为空表示馆方/采购尚未完成签认；agreedBy 必须同时含采购联合体
 * 和至少一个馆方，单方（如仅供应方）提交不构成有效约定。
 */
export function amendmentStatus(dataset, amendment, at) {
  const moment = at ?? resolveAt(dataset);
  const effectiveAt = parseTime(amendment.effectiveAt);
  const hasBuyer = amendment.agreedBy.includes(BUYER);
  const venueName = venueParty(amendment.site);
  const hasVenue = venueName !== null && amendment.agreedBy.includes(venueName);
  const missingParties = [
    hasBuyer ? null : BUYER,
    hasVenue ? null : venueName ?? `馆方(${amendment.site})`,
  ].filter(Boolean);

  const effective =
    effectiveAt !== null && effectiveAt <= moment && missingParties.length === 0;
  return {
    amendment: amendment.id,
    effective,
    effectiveAt: amendment.effectiveAt,
    agreedBy: amendment.agreedBy,
    missingParties,
  };
}

function effectiveAmendmentFor(dataset, pilot, site, stage, at) {
  return (
    dataset.amendment
      .filter(
        (amendment) =>
          amendment.pilot === pilot &&
          amendment.site === site &&
          amendment.stage === stage,
      )
      .filter((amendment) => amendmentStatus(dataset, amendment, at).effective)
      .sort((a, b) => parseTime(b.effectiveAt) - parseTime(a.effectiveAt))[0] ??
    null
  );
}

function expectedRevision(dataset, pilotRecord, site, stage, at) {
  const amendment = effectiveAmendmentFor(dataset, pilotRecord.id, site, stage, at);
  return amendment?.materialRevision ?? pilotRecord.baselineRevision;
}

/**
 * 单条阶段验收的完整评估。规则要点：
 * - 证据（观察）必须存在、馆点一致、执行时在许可范围内；
 * - 跨馆复用必须由接收馆在 reuseSites 明示授权，且不得把试用观察当作正式运营许可；
 * - 语料版本须与基线或有效变更约定相符（涉及修改内容的项目需要相符的新试用结果）；
 * - approvalScope 必须被观察房间覆盖；
 * - 馆方见证与签字齐备才算已签收；
 * - 已签发的验收不被后续许可收窄覆盖；
 * - 「交付上线」还需馆方正式运营许可才允许向公众开放。
 */
export function evaluateSignoff(dataset, signoff, at) {
  const moment = at ?? resolveAt(dataset);
  const pilotRecord = findPilot(dataset, signoff.pilot);
  const observation = findObservation(dataset, signoff.observationRef);
  const blockers = [];
  const review = { needsReview: false, reasons: [] };
  const addBlocker = (code, detail) => blockers.push({ code, detail });

  if (!pilotRecord) {
    addBlocker(WAIT_REASONS.MATERIAL, `找不到试点 ${signoff.pilot} 的约定资料`);
  }
  if (!observation) {
    addBlocker(
      WAIT_REASONS.MATERIAL,
      `验收引用的观察 ${signoff.observationRef} 没有对应的现场演练记录`,
    );
  }

  const site = resolveSite(signoff, pilotRecord, observation);
  let validity = null;
  let reused = false;
  let reuseGrant = null;
  let expected = pilotRecord?.baselineRevision ?? null;
  let amendment = null;
  let formalGrant = null;

  if (observation) {
    if (site !== observation.source) {
      addBlocker(
        WAIT_REASONS.VENUE_CONSENT,
        `观察 ${observation.sign} 实际执行馆为 ${observation.source}，不能替代馆点 ${site} 的馆方同意或签字`,
      );
    }

    validity = observationValidity(dataset, observation);
    if (!validity.validAtExecution) {
      review.needsReview = true;
      review.reasons.push(...validity.reasons);
      addBlocker(
        WAIT_REASONS.VENUE_PERMIT,
        `观察 ${observation.sign} 执行时不在 ${observation.source} 的有效许可范围内`,
      );
    }

    // 跨馆复用：观察来源馆与验收馆点不一致时，需要接收馆明示授权用途。
    reused = observation.source !== site;
    if (reused) {
      reuseGrant =
        effectiveGrants(dataset, moment).find(
          (grant) =>
            grant.pilot === signoff.pilot &&
            grant.site === site &&
            Array.isArray(grant.reuseSites) &&
            grant.reuseSites.includes(observation.source),
        ) ?? null;
      if (reuseGrant === null) {
        addBlocker(
          WAIT_REASONS.VENUE_CONSENT,
          `馆点 ${site} 未在许可中明示允许复用 ${observation.source} 的观察，跨馆复用不成立`,
        );
      }
    }

    // 语料版本核对：基线版本，或针对该馆该阶段的有效变更约定。
    if (pilotRecord) {
      amendment = effectiveAmendmentFor(
        dataset,
        pilotRecord.id,
        site,
        signoff.deliverable,
        moment,
      );
      expected = amendment?.materialRevision ?? pilotRecord.baselineRevision;
      if (observation.materialRevision !== expected) {
        addBlocker(
          WAIT_REASONS.MATERIAL,
          `语料版本为 ${observation.materialRevision}，该馆该阶段当前要求 ${expected}；修改过的内容需要相符的新试用结果`,
        );
      }
    }

    // 验收范围必须被观察实际覆盖的房间支撑。
    const unsupportedRooms = signoff.approvalScope.filter(
      (room) => room !== observation.room,
    );
    if (unsupportedRooms.length) {
      addBlocker(
        WAIT_REASONS.MATERIAL,
        `验收范围 ${unsupportedRooms.join('、')} 缺少对应房间的现场观察证据`,
      );
    }
  }

  const signed = signoff.signedAt != null && signoff.witness != null;
  if (!signed) {
    addBlocker(
      WAIT_REASONS.SIGNATURE,
      `馆方见证与签字尚未取得（witness=${signoff.witness ?? '空'}）`,
    );
  }

  // 正式开放类交付还需要正式运营许可；试用验收只能支持受控试用与阶段付款。
  const isGoLiveStage = signoff.deliverable === '交付上线';
  let formalCoversScope = false;
  if (isGoLiveStage && pilotRecord && site) {
    formalGrant = currentGrant(
      signoff.pilot,
      site,
      FORMAL_PURPOSE,
      dataset,
      moment,
    );
    if (!formalGrant) {
      addBlocker(
        WAIT_REASONS.VENUE_PERMIT,
        `馆点 ${site} 尚无用途为「正式」的有效许可，试用验收不会自动向公众开放`,
      );
    } else {
      formalCoversScope = signoff.approvalScope.every(
        (room) =>
          formalGrant.rooms.includes(room) &&
          formalGrant.visitorGroups.includes('public'),
      );
      if (!formalCoversScope) {
        addBlocker(
          WAIT_REASONS.VENUE_PERMIT,
          `正式许可 ${formalGrant.id} 未覆盖验收范围中的公众开放房间`,
        );
      }
    }
  }

  const goLiveEligible =
    blockers.length === 0 &&
    (!isGoLiveStage || (formalGrant !== null && formalCoversScope));
  const status = review.needsReview
    ? '复核'
    : blockers.length === 0
      ? '可验收'
      : signed
        ? '受阻'
        : '待签收';

  return {
    signoff: signoff.id,
    pilot: signoff.pilot,
    site,
    deliverable: signoff.deliverable,
    status,
    signed,
    reused,
    blockers,
    review,
    evidence: observation
      ? {
          observation: observation.sign,
          source: observation.source,
          room: observation.room,
          visitorGroup: observation.visitorGroup,
          materialRevision: observation.materialRevision,
          executedAt: observation.happenedAt,
          validAtExecution: validity.validAtExecution,
          executionGrant: validity.grant?.id ?? null,
          reuseAuthorized: reused ? reuseGrant !== null : null,
          reuseGrant: reuseGrant?.id ?? null,
        }
      : null,
    expectedRevision: expected,
    amendment: amendment?.id ?? null,
    formalGrant: formalGrant?.id ?? null,
    goLiveEligible,
  };
}

/** 回执：财务到账与开放平台受理分别报告，部分失败不影响其他馆点。 */
function paymentView(dataset, signoff, evaluation, at) {
  const moment = at;
  const pilotRecord = findPilot(dataset, signoff.pilot);
  const cap = pilotRecord?.deliverables?.[signoff.deliverable] ?? null;
  const receipts = receiptsForSignoff(dataset, signoff.id);
  const paid = receipts
    .filter((receipt) => receipt.kind === '阶段款已到账')
    .reduce((sum, receipt) => sum + (receipt.amountCents ?? 0), 0);
  const latestPlatform = receipts
    .filter((receipt) => ['发布已受理', '发布未受理'].includes(receipt.kind))
    .sort((a, b) => parseTime(b.receivedAt) - parseTime(a.receivedAt))[0];

  const waiting = evaluation.blockers.map(({ code, detail }) => ({ code, detail }));
  if (evaluation.status === '可验收' && cap !== null && paid < cap) {
    waiting.push({
      code: WAIT_REASONS.PAYMENT,
      detail:
        paid === 0
          ? `阶段款上限 ${cap}，尚无到账记录`
          : `阶段款上限 ${cap}，已到账 ${paid}，仍有未到账款`,
    });
  }

  return {
    signoff: signoff.id,
    deliverable: signoff.deliverable,
    site: evaluation.site,
    paymentCapCents: cap,
    paidCents: paid,
    receipts: receipts.map(({ id, kind, amountCents, receivedAt }) => ({
      id,
      kind,
      amountCents: amountCents ?? null,
      receivedAt,
    })),
    platform: latestPlatform
      ? {
          kind: latestPlatform.kind,
          receipt: latestPlatform.id,
          receivedAt: latestPlatform.receivedAt,
        }
      : null,
    waiting,
  };
}

/** 观众端：只返回馆方当前允许公开（正式许可 + public 人群）且已正式验收的范围。 */
export function visitorView(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const venues = [];
  for (const grant of effectiveGrants(dataset, moment)) {
    if (
      grant.purpose !== FORMAL_PURPOSE ||
      !grant.visitorGroups.includes('public')
    ) {
      continue;
    }
    const newer = currentGrant(
      grant.pilot,
      grant.site,
      FORMAL_PURPOSE,
      dataset,
      moment,
    );
    if (newer?.id !== grant.id) continue;
    // 仅当该馆点该范围存在真的走到正式验收（已签字、正式许可覆盖）的记录才公开。
    const backed = dataset.signoff.some((signoff) => {
      if (signoff.site !== grant.site || signoff.signedAt == null) return false;
      const evaluation = evaluateSignoff(dataset, signoff, moment);
      return (
        evaluation.goLiveEligible &&
        signoff.approvalScope.every((room) => grant.rooms.includes(room))
      );
    });
    if (!backed) continue;
    venues.push({
      site: grant.site,
      pilot: grant.pilot,
      rooms: grant.rooms,
      visitorGroup: 'public',
      grant: grant.id,
      effectiveAt: grant.effectiveAt,
    });
  }
  return { at: moment.toISOString(), openToPublic: venues };
}

/**
 * 下一队志愿者（受控试用人群）可去的范围与被收窄/撤回的展室。
 * 依据馆方当前公布的有效许可（含试用与正式），现场落地时仍需再核对。
 */
export function volunteerView(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const pairs = new Map();
  for (const grant of dataset.grant) {
    const key = `${grant.pilot}|${grant.site}|${grant.purpose}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(grant);
  }
  const sites = [];
  for (const [key, history] of pairs) {
    const [pilot, site, purpose] = key.split('|');
    const current = currentGrant(pilot, site, purpose, dataset, moment);
    if (current === null) continue; // 该用途许可在当前时刻尚未生效
    const widestRooms = [...new Set(history.flatMap((grant) => grant.rooms))];
    const widestGroups = [
      ...new Set(history.flatMap((grant) => grant.visitorGroups)),
    ];
    sites.push({
      site,
      pilot,
      purpose,
      currentGrant: current.id,
      effectiveAt: current.effectiveAt,
      rooms: current.rooms,
      visitorGroups: current.visitorGroups,
      withdrawnRooms: widestRooms.filter((room) => !current.rooms.includes(room)),
      withdrawnVisitorGroups: widestGroups.filter(
        (group) => !current.visitorGroups.includes(group),
      ),
    });
  }
  sites.sort((a, b) => a.site.localeCompare(b.site) || a.pilot.localeCompare(b.pilot));
  return { at: moment.toISOString(), accessibleSites: sites };
}

/** 上线管理员：只开放当前许可且正式验收成立的馆点；试用已验收不自动开放公众。 */
export function adminView(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const publishable = [];
  for (const signoff of dataset.signoff) {
    if (signoff.deliverable !== '交付上线') continue;
    const evaluation = evaluateSignoff(dataset, signoff, moment);
    if (!evaluation.goLiveEligible) continue;
    const receipts = receiptsForSignoff(dataset, signoff.id);
    const latestPlatform = receipts
      .filter((receipt) => ['发布已受理', '发布未受理'].includes(receipt.kind))
      .sort((a, b) => parseTime(b.receivedAt) - parseTime(a.receivedAt))[0];
    const grant = currentGrant(
      signoff.pilot,
      evaluation.site,
      FORMAL_PURPOSE,
      dataset,
      moment,
    );
    publishable.push({
      site: evaluation.site,
      pilot: signoff.pilot,
      signoff: signoff.id,
      rooms: signoff.approvalScope,
      formalGrant: grant?.id ?? null,
      platformReceipt: latestPlatform
        ? { id: latestPlatform.id, kind: latestPlatform.kind }
        : null,
      open: latestPlatform?.kind === '发布已受理',
    });
  }
  return {
    at: moment.toISOString(),
    // 部分回执失败时，成功馆点继续按其有效验收开放。
    openSites: publishable.filter((site) => site.open),
    acceptedButNotPublished: publishable.filter((site) => !site.open),
    trialAcceptances: dataset.signoff
      .filter((signoff) => signoff.deliverable !== '交付上线' && signoff.signedAt)
      .map((signoff) => ({
        signoff: signoff.id,
        site: signoff.site,
        pilot: signoff.pilot,
        rooms: signoff.approvalScope,
        note: '试用阶段验收可触发阶段付款，不自动开放公众',
      })),
  };
}

/** 采购员视角：按阶段确认场景/版本/馆方见证，并汇总仍在等待的事项类别。 */
export function buyerView(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const stages = [];
  for (const pilotRecord of dataset.pilot) {
    for (const [deliverable, cap] of Object.entries(pilotRecord.deliverables)) {
      const items = dataset.signoff
        .filter(
          (signoff) =>
            signoff.pilot === pilotRecord.id && signoff.deliverable === deliverable,
        )
        .map((signoff) => {
          const evaluation = evaluateSignoff(dataset, signoff, moment);
          const payment = paymentView(dataset, signoff, evaluation, moment);
          return {
            signoff: signoff.id,
            site: evaluation.site,
            requiredRevision: evaluation.expectedRevision,
            seenRevision: evaluation.evidence?.materialRevision ?? null,
            witness: signoff.witness,
            signedAt: signoff.signedAt,
            status: evaluation.status,
            goLiveEligible: evaluation.goLiveEligible,
            blockers: evaluation.blockers,
            review: evaluation.review,
            waiting: payment.waiting,
            paidCents: payment.paidCents,
            paymentCapCents: cap,
          };
        });
      const paidTotal = items.reduce((sum, item) => sum + item.paidCents, 0);
      stages.push({
        pilot: pilotRecord.id,
        vendor: pilotRecord.vendor,
        deliverable,
        paymentCapCents: cap,
        paidCents: paidTotal,
        outstandingCents: cap - paidTotal,
        items,
      });
    }
  }
  const reviewQueue = dataset.signoff
    .map((signoff) => evaluateSignoff(dataset, signoff, moment))
    .filter((evaluation) => evaluation.review.needsReview)
    .map((evaluation) => ({
      signoff: evaluation.signoff,
      reasons: evaluation.review.reasons,
      note: '发现签发当时证据无效时须明确复核结论，并对应账务追踪',
    }));
  return { at: moment.toISOString(), stages, reviewQueue };
}

/** 供应方视角：每笔阶段款对应的交付内容、验收结论与调整理由。 */
export function vendorView(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const payments = dataset.signoff.map((signoff) => {
    const evaluation = evaluateSignoff(dataset, signoff, moment);
    const payment = paymentView(dataset, signoff, evaluation, moment);
    const adjustments = dataset.amendment
      .filter(
        (amendment) =>
          amendment.pilot === signoff.pilot &&
          amendment.site === evaluation.site &&
          amendment.stage === signoff.deliverable,
      )
      .map((amendment) => {
        const status = amendmentStatus(dataset, amendment, moment);
        return {
          amendment: amendment.id,
          status: status.effective ? '已生效' : '待各方签认',
          materialRevision: amendment.materialRevision,
          rooms: amendment.rooms,
          agreedBy: amendment.agreedBy,
          missingParties: status.missingParties,
          effectiveAt: amendment.effectiveAt,
        };
      });
    return {
      pilot: signoff.pilot,
      signoff: signoff.id,
      site: evaluation.site,
      deliverable: signoff.deliverable,
      scope: signoff.approvalScope,
      status: evaluation.status,
      payment: {
        capCents: payment.paymentCapCents,
        paidCents: payment.paidCents,
        receipts: payment.receipts,
        platform: payment.platform,
      },
      blockers: evaluation.blockers,
      adjustments,
      note:
        adjustments.length === 0
          ? '按原始基线与许可执行；馆方缩小范围或修改语料不会使原付款条件自动消失'
          : undefined,
    };
  });
  return { at: moment.toISOString(), payments };
}

/**
 * 馆方后续义务：许可收窄后仍须尊重既有在范围内的观察、处理待决变更、
 * 为跨馆复用给出明示授权，并在正式开放前签发正式许可与见证。
 */
export function venueObligations(dataset, at) {
  const moment = at ?? resolveAt(dataset);
  const obligations = [];

  for (const pilotRecord of dataset.pilot) {
    for (const site of pilotRecord.venues) {
      const purposes = [
        ...new Set(
          dataset.grant
            .filter((grant) => grant.pilot === pilotRecord.id && grant.site === site)
            .map((grant) => grant.purpose),
        ),
      ];
      for (const purpose of purposes) {
        const revisions = grantRevisions(pilotRecord.id, site, purpose, dataset);
        if (revisions.length < 2) continue;
        const current = currentGrant(
          pilotRecord.id,
          site,
          purpose,
          dataset,
          moment,
        );
        const first = revisions[0];
        const withdrawnRooms = first.rooms.filter(
          (room) => !current.rooms.includes(room),
        );
        const withdrawnGroups = first.visitorGroups.filter(
          (group) => !current.visitorGroups.includes(group),
        );
        if (withdrawnRooms.length || withdrawnGroups.length) {
          obligations.push({
            site,
            pilot: pilotRecord.id,
            type: '许可收窄',
            detail: `用途「${purpose}」自 ${current.effectiveAt} 起撤回房间 ${withdrawnRooms.join('、') || '无'}、人群 ${withdrawnGroups.join('、') || '无'}`,
            duties: [
              '已完成且执行时在范围内的观察继续有效，不得据新许可否认',
              '等待开场的同计划活动须缩小范围或重新征求馆方同意',
              '现场计划落地前持续公布当前有效许可版本',
            ],
          });
        }
      }

      for (const amendment of dataset.amendment.filter(
        (item) => item.pilot === pilotRecord.id && item.site === site,
      )) {
        const status = amendmentStatus(dataset, amendment, moment);
        if (!status.effective) {
          obligations.push({
            site,
            pilot: pilotRecord.id,
            type: '待决变更约定',
            detail: `变更 ${amendment.id}（阶段 ${amendment.stage}，版本 ${amendment.materialRevision}）尚缺 ${status.missingParties.join('、') || '生效时间'} 的签认`,
            duties: [
              '馆方与采购联合体须确认缩小、等候补测或取消的范围',
              '供应方提交的影响说明须得到馆方和采购员确认',
            ],
          });
        }
      }

      for (const signoff of dataset.signoff.filter(
        (item) => item.pilot === pilotRecord.id,
      )) {
        const observation = findObservation(dataset, signoff.observationRef);
        const resolvedSite = resolveSite(signoff, pilotRecord, observation);
        if (resolvedSite !== site || !observation) continue;
        if (observation.source === site) continue;
        const authorized = effectiveGrants(dataset, moment).some(
          (grant) =>
            grant.pilot === signoff.pilot &&
            grant.site === site &&
            (grant.reuseSites ?? []).length > 0,
        );
        if (!authorized) {
          obligations.push({
            site,
            pilot: pilotRecord.id,
            type: '跨馆复用授权',
            detail: `验收 ${signoff.id} 引用其他馆观察，馆方须明示允许的用途与采集条件`,
            duties: [
              '在许可中写明 reuseSites 与允许用途，并向接收方保留采集条件',
              '试用观察不得作为本馆正式运营许可，正式开放仍需本馆签字',
            ],
          });
        }
      }
    }
  }
  return { at: moment.toISOString(), obligations };
}
