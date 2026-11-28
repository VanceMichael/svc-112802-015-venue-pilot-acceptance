import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adminView,
  amendmentStatus,
  buyerView,
  evaluateSignoff,
  observationValidity,
  venueObligations,
  vendorView,
  visitorView,
  volunteerView,
  WAIT_REASONS,
} from '../lib/domain.mjs';
import { loadDataset, parseTime } from '../lib/model.mjs';

const dataset = await loadDataset();
const LATEST = parseTime('2026-12-07T13:06:00+08:00');
const signoff = (id) => dataset.signoff.find((item) => item.id === id);
const trial = (id) => dataset.trial.find((item) => item.id === id);
const blockerCodes = (evaluation) => evaluation.blockers.map(({ code }) => code);

test('许可按修订版本收窄：GR-2 撤回 east 展室与 invited 人群', () => {
  const view = volunteerView(dataset, LATEST);
  const hall7 = view.accessibleSites.find(
    (item) => item.site === 'hall-7' && item.pilot === 'PILOT-2' && item.purpose === '试用',
  );
  assert.deepEqual(hall7.rooms, ['courtyard']);
  assert.deepEqual(hall7.visitorGroups, ['docents']);
  assert.deepEqual(hall7.withdrawnRooms, ['east']);
  assert.deepEqual(hall7.withdrawnVisitorGroups, ['invited']);
  assert.equal(hall7.currentGrant, 'GR-2');
});

test('观察按执行时刻的许可判定，后续收窄不溯及既往', () => {
  const tr7 = observationValidity(dataset, trial('TR-7'));
  assert.equal(tr7.validAtExecution, true);
  assert.equal(tr7.grant.id, 'GR-1');
  const tr8 = observationValidity(dataset, trial('TR-8'));
  assert.equal(tr8.validAtExecution, true);
  assert.equal(tr8.grant.id, 'GR-2');
  const tr9 = observationValidity(dataset, trial('TR-9'));
  assert.equal(tr9.validAtExecution, true);
  assert.equal(tr9.grant.id, 'GR-10');

  // 收窄之后（GR-2 生效），SG-8 引用的观察仍然有效，已签发验收不被覆盖。
  const sg8 = evaluateSignoff(dataset, signoff('SG-8'), LATEST);
  assert.equal(sg8.status, '可验收');
  assert.equal(sg8.evidence.validAtExecution, true);
  assert.equal(sg8.review.needsReview, false);
});

test('许可生效前的时刻看不到尚未公布的范围', () => {
  // GR-1 于 2026-12-05T08:00+08:00（UTC 00:00）生效，取其生效前一刻。
  const before = parseTime('2026-12-05T07:30:00+08:00');
  const view = volunteerView(dataset, before);
  assert.equal(view.accessibleSites.length, 0);
});

test('SG-8 试用验收已签收并到账，但不会向公众开放', () => {
  const sg8 = evaluateSignoff(dataset, signoff('SG-8'), LATEST);
  assert.equal(sg8.signed, true);
  assert.equal(sg8.goLiveEligible, true); // 非上线阶段本身无障碍
  const admin = adminView(dataset, LATEST);
  assert.ok(
    admin.trialAcceptances.some((item) => item.signoff === 'SG-8'),
  );
  assert.ok(!admin.openSites.some((item) => item.signoff === 'SG-8'));
  const visitor = visitorView(dataset, LATEST);
  assert.ok(!visitor.openToPublic.some((item) => item.site === 'hall-7'));
});

test('SG-9 卡在未生效变更、缺正式许可与馆方签字，发布回执未受理', () => {
  const sg9 = evaluateSignoff(dataset, signoff('SG-9'), LATEST);
  assert.equal(sg9.status, '待签收');
  assert.equal(sg9.signed, false);
  const codes = blockerCodes(sg9);
  assert.ok(codes.includes(WAIT_REASONS.MATERIAL), 'AM-12 仅供应方签认，B2 不构成有效约定');
  assert.ok(codes.includes(WAIT_REASONS.VENUE_PERMIT), 'hall-7 没有正式运营许可');
  assert.ok(codes.includes(WAIT_REASONS.SIGNATURE));

  const am12 = amendmentStatus(
    dataset,
    dataset.amendment.find((item) => item.id === 'AM-12'),
    LATEST,
  );
  assert.equal(am12.effective, false);
  assert.deepEqual(am12.missingParties, ['采购联合体', '馆七']);

  const buyer = buyerView(dataset, LATEST);
  const item = buyer.stages
    .flatMap((stage) => stage.items)
    .find((entry) => entry.signoff === 'SG-9');
  const waitingCodes = item.waiting.map(({ code }) => code);
  for (const code of [WAIT_REASONS.MATERIAL, WAIT_REASONS.VENUE_PERMIT, WAIT_REASONS.SIGNATURE]) {
    assert.ok(waitingCodes.includes(code));
  }

  const vendor = vendorView(dataset, LATEST);
  const payment = vendor.payments.find((item2) => item2.signoff === 'SG-9');
  assert.equal(payment.payment.platform.kind, '发布未受理');
  assert.equal(payment.adjustments[0].status, '待各方签认');
});

test('AM-11 三方签认后生效，SG-11 满足版本、正式许可、签字与发布受理', () => {
  const am11 = amendmentStatus(
    dataset,
    dataset.amendment.find((item) => item.id === 'AM-11'),
    LATEST,
  );
  assert.equal(am11.effective, true);
  const sg11 = evaluateSignoff(dataset, signoff('SG-11'), LATEST);
  assert.equal(sg11.status, '可验收');
  assert.equal(sg11.expectedRevision, 'B2');
  assert.equal(sg11.amendment, 'AM-11');
  assert.equal(sg11.formalGrant, 'GR-10');
  assert.equal(sg11.goLiveEligible, true);

  const admin = adminView(dataset, LATEST);
  const open = admin.openSites.find((item) => item.site === 'hall-9');
  assert.ok(open);
  assert.equal(open.platformReceipt.kind, '发布已受理');

  const visitor = visitorView(dataset, LATEST);
  assert.deepEqual(visitor.openToPublic, [
    {
      site: 'hall-9',
      pilot: 'PILOT-2',
      rooms: ['courtyard'],
      visitorGroup: 'public',
      grant: 'GR-10',
      effectiveAt: '2026-12-06T07:00:00+08:00',
    },
  ]);
});

test('部分回执失败不影响成功馆点继续开放', () => {
  const admin = adminView(dataset, LATEST);
  assert.equal(admin.openSites.length, 1);
  assert.equal(admin.openSites[0].site, 'hall-9');
  // hall-7 的发布未受理，且本身不具备正式验收，不出现在开放列表。
  assert.ok(!admin.openSites.some((item) => item.site === 'hall-7'));
});

test('SG-10 跨馆复用未获馆九明示授权，单馆证据不能替代另一馆签字', () => {
  const sg10 = evaluateSignoff(dataset, signoff('SG-10'), LATEST);
  assert.equal(sg10.site, 'hall-9');
  assert.equal(sg10.reused, true);
  assert.equal(sg10.evidence.source, 'hall-7');
  assert.equal(sg10.evidence.reuseAuthorized, false);
  const codes = blockerCodes(sg10);
  assert.ok(codes.includes(WAIT_REASONS.VENUE_CONSENT));
  assert.ok(codes.includes(WAIT_REASONS.SIGNATURE));
  assert.equal(sg10.status, '待签收');
});

test('馆方义务覆盖许可收窄、待决变更与跨馆复用授权', () => {
  const view = venueObligations(dataset, LATEST);
  const types = view.obligations.map((item) => `${item.site}:${item.type}`);
  assert.ok(types.includes('hall-7:许可收窄'));
  assert.ok(types.includes('hall-7:待决变更约定'));
  assert.ok(types.includes('hall-9:跨馆复用授权'));
  const narrowing = view.obligations.find((item) => item.type === '许可收窄');
  assert.ok(
    narrowing.duties.includes('已完成且执行时在范围内的观察继续有效，不得据新许可否认'),
  );
});

test('采购员视图按四类等待原因汇总，且原付款条件不因许可收窄消失', () => {
  const buyer = buyerView(dataset, LATEST);
  const allCodes = buyer.stages
    .flatMap((stage) => stage.items)
    .flatMap((item) => item.waiting.map(({ code }) => code));
  for (const code of Object.values(WAIT_REASONS)) {
    assert.ok(allCodes.includes(code), `应出现等待原因 ${code}`);
  }
  // SG-8 的 80000 阶段款已到账，收窄不触发追回或复核。
  const pilotTrial = buyer.stages.find(
    (stage) => stage.pilot === 'PILOT-2' && stage.deliverable === '导览试用',
  );
  assert.equal(pilotTrial.paidCents, 80000);
  assert.equal(pilotTrial.outstandingCents, 0);
  assert.deepEqual(buyer.reviewQueue, []);
});

test('供应方可查看每笔阶段款对应交付与调整理由', () => {
  const vendor = vendorView(dataset, LATEST);
  const ids = vendor.payments.map((item) => item.signoff);
  assert.deepEqual(ids, ['SG-8', 'SG-9', 'SG-10', 'SG-11']);
  const sg8 = vendor.payments.find((item) => item.signoff === 'SG-8');
  assert.equal(sg8.payment.paidCents, 80000);
  assert.equal(sg8.payment.capCents, 80000);
  const sg11 = vendor.payments.find((item) => item.signoff === 'SG-11');
  assert.equal(sg11.payment.platform.kind, '发布已受理');
});

test('hall-9 的正式试用许可 GR-9 仍只面向 docents，不出现在观众端', () => {
  const visitor = visitorView(dataset, LATEST);
  const gr9Venue = visitor.openToPublic.find(
    (item) => item.grant === 'GR-9' || (item.site === 'hall-9' && item.pilot === 'PILOT-3'),
  );
  assert.equal(gr9Venue, undefined);
  const volunteer = volunteerView(dataset, LATEST);
  const pilot3 = volunteer.accessibleSites.find(
    (item) => item.pilot === 'PILOT-3' && item.purpose === '正式',
  );
  assert.deepEqual(pilot3.visitorGroups, ['docents']);
});
