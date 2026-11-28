import { createServer } from 'node:http';
import { findSignoff, loadDataset, resolveAt } from './model.mjs';
import {
  adminView,
  buyerView,
  evaluateSignoff,
  venueObligations,
  vendorView,
  visitorView,
  volunteerView,
  WAIT_REASONS,
} from './domain.mjs';

const ROUTES = Object.freeze([
  ['GET', '/volunteer/next-team', '下一队志愿者当前可进入的馆点、展室与人群，及被收窄范围'],
  ['GET', '/visitor/public', '观众端：仅馆方当前允许公开且正式验收成立的范围'],
  ['GET', '/admin/go-live', '上线管理员：正式验收与发布受理情况，试用验收不自动开放'],
  ['GET', '/buyer/stages', '采购员：分阶段场景/版本/见证确认，以及材料、场地许可、签收、付款等待项'],
  ['GET', '/buyer/review-queue', '复核队列：签发当时证据无效的验收与账务追踪提示'],
  ['GET', '/vendor/payments', '供应方：每笔阶段款对应的交付内容、回执与调整理由'],
  ['GET', '/venues/obligations', '馆方后续义务：许可收窄、待决变更、跨馆复用授权'],
  ['GET', '/signoffs/:id', '单条验收的资格评估（阻塞项、证据有效性、复用授权、正式许可）'],
]);

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body + '\n');
}

function matchPath(pathname) {
  const signoffMatch = pathname.match(/^\/signoffs\/([^/]+)$/);
  if (signoffMatch) return { name: 'signoff', params: { id: decodeURIComponent(signoffMatch[1]) } };
  const found = ROUTES.find(([, route]) => route === pathname);
  return found ? { name: pathname, params: {} } : null;
}

export async function createApp(incomingDataset) {
  const dataset = incomingDataset ?? (await loadDataset());
  return createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: '只支持 GET 的只读查询服务' });
      return;
    }
    if (url.pathname === '/') {
      sendJson(response, 200, {
        service: 'venue-pilot-acceptance',
        waitReasonCodes: WAIT_REASONS,
        routes: ROUTES.map(([method, path, description]) => ({ method, path, description })),
      });
      return;
    }

    const matched = matchPath(url.pathname);
    if (!matched) {
      sendJson(response, 404, { error: '没有此路由', path: url.pathname });
      return;
    }

    let at;
    try {
      at = resolveAt(dataset, url.searchParams.get('at'));
    } catch (error) {
      sendJson(response, 400, { error: 'at 查询参数不是合法时间：' + error.message });
      return;
    }

    try {
      switch (matched.name) {
        case '/volunteer/next-team':
          sendJson(response, 200, volunteerView(dataset, at));
          return;
        case '/visitor/public':
          sendJson(response, 200, visitorView(dataset, at));
          return;
        case '/admin/go-live':
          sendJson(response, 200, adminView(dataset, at));
          return;
        case '/buyer/stages':
          sendJson(response, 200, buyerView(dataset, at));
          return;
        case '/buyer/review-queue': {
          const buyer = buyerView(dataset, at);
          sendJson(response, 200, { at: buyer.at, reviewQueue: buyer.reviewQueue });
          return;
        }
        case '/vendor/payments':
          sendJson(response, 200, vendorView(dataset, at));
          return;
        case '/venues/obligations':
          sendJson(response, 200, venueObligations(dataset, at));
          return;
        case 'signoff': {
          const signoff = findSignoff(dataset, matched.params.id);
          if (!signoff) {
            sendJson(response, 404, { error: '没有此验收记录：' + matched.params.id });
            return;
          }
          sendJson(response, 200, evaluateSignoff(dataset, signoff, at));
          return;
        }
        default:
          sendJson(response, 404, { error: '没有此路由' });
      }
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
  });
}

// 直接运行 node lib/server.mjs 时启动监听；被测试导入时不监听端口。
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  const app = await createApp();
  app.listen(port, host, () => {
    console.log(`受控试用与分阶段验收服务已启动：http://${host}:${port}/`);
  });
}
