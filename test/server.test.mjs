import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../lib/server.mjs';
import { loadDataset } from '../lib/model.mjs';

const dataset = await loadDataset();
const app = await createApp(dataset);

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function getJson(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const port = await listen(app);

test.after(() => app.close());

test('根路由列出全部角色接口', async () => {
  const { status, body } = await getJson(port, '/');
  assert.equal(status, 200);
  assert.equal(body.routes.length, 8);
  assert.ok(body.waitReasonCodes.PAYMENT);
});

test('志愿者接口只暴露当前有效许可并标明撤回范围', async () => {
  const { body } = await getJson(port, '/volunteer/next-team');
  const hall7 = body.accessibleSites.find(
    (item) => item.site === 'hall-7' && item.pilot === 'PILOT-2' && item.purpose === '试用',
  );
  assert.deepEqual(hall7.rooms, ['courtyard']);
  assert.deepEqual(hall7.withdrawnRooms, ['east']);
});

test('观众接口仅返回 hall-9 courtyard 的正式开放范围', async () => {
  const { body } = await getJson(port, '/visitor/public');
  assert.equal(body.openToPublic.length, 1);
  assert.equal(body.openToPublic[0].site, 'hall-9');
  assert.deepEqual(body.openToPublic[0].rooms, ['courtyard']);
});

test('管理员接口区分已开放馆点与试用验收', async () => {
  const { body } = await getJson(port, '/admin/go-live');
  assert.equal(body.openSites[0].site, 'hall-9');
  assert.ok(body.trialAcceptances.some((item) => item.signoff === 'SG-8'));
});

test('采购员接口包含复核队列与等待原因', async () => {
  const { body } = await getJson(port, '/buyer/stages');
  assert.ok(Array.isArray(body.reviewQueue));
  const sg9 = body.stages
    .flatMap((stage) => stage.items)
    .find((item) => item.signoff === 'SG-9');
  assert.ok(sg9.blockers.some(({ code }) => code === '场地许可'));
  const review = await getJson(port, '/buyer/review-queue');
  assert.deepEqual(review.body.reviewQueue, []);
});

test('供应方接口给出阶段款、回执与调整', async () => {
  const { body } = await getJson(port, '/vendor/payments');
  const sg8 = body.payments.find((item) => item.signoff === 'SG-8');
  assert.equal(sg8.payment.paidCents, 80000);
});

test('馆方义务接口列出收窄、待决变更与复用授权', async () => {
  const { body } = await getJson(port, '/venues/obligations');
  const types = body.obligations.map((item) => item.type);
  assert.ok(types.includes('许可收窄'));
  assert.ok(types.includes('待决变更约定'));
  assert.ok(types.includes('跨馆复用授权'));
});

test('单条验收评估接口可按编号查询', async () => {
  const ok = await getJson(port, '/signoffs/SG-11');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, '可验收');
  const missing = await getJson(port, '/signoffs/NOPE');
  assert.equal(missing.status, 404);
});

test('at 参数支持按历史时刻评估，非法时间返回 400', async () => {
  const before = await getJson(
    port,
    '/volunteer/next-team?at=2026-12-05T07:30:00%2B08:00',
  );
  assert.equal(before.status, 200);
  assert.equal(before.body.accessibleSites.length, 0);
  const bad = await getJson(port, '/visitor/public?at=not-a-time');
  assert.equal(bad.status, 400);
});

test('未知路由与非 GET 方法被拒绝', async () => {
  const notFound = await getJson(port, '/nope');
  assert.equal(notFound.status, 404);
  const response = await fetch(`http://127.0.0.1:${port}/visitor/public`, {
    method: 'POST',
  });
  assert.equal(response.status, 405);
  await response.text();
});
