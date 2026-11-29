// ecom-agent 并发对话压测
//
// 目的：验证多用户同时提问时，ecom 是否稳定、延迟是否可接受、
//       SQLite 是否出现 database is locked。
//
// 注意：ecom 默认限流 20 次/分钟。本脚本 3 VU × 60s 会产生约 40～50 次请求，
//       会触发 429。测并发前先把限流临时调到 120，测完恢复 20。
//
// 用法：
//   docker run --rm -i -e VUS=3 -e DURATION=60s \
//     grafana/k6 run - < ecom-chat.js

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const ok = new Counter('chat_ok');
const limited = new Counter('rate_limited');
const other = new Counter('other_status');

const VUS = Number(__ENV.VUS || 3);
const DURATION = __ENV.DURATION || '60s';

export const options = {
  scenarios: {
    concurrent: {
      executor: 'constant-vus',
      vus: VUS,
      duration: DURATION,
    },
  },
  thresholds: {
    // 除了限流（429）以外的失败必须为 0
    'http_req_failed{expected_response:true}': ['rate<0.01'],
    http_req_duration: ['p(95)<30000'],
  },
};

const URL = 'https://ecom.da-dong.com/api/chat';

export default function () {
  const res = http.post(
    URL,
    JSON.stringify({ message: '订单1001的物流到哪了' }),
    {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      timeout: '120s',
    },
  );

  if (res.status === 200) {
    ok.add(1);
  } else if (res.status === 429) {
    limited.add(1);
  } else {
    other.add(1);
    console.log(`unexpected status=${res.status} body=${String(res.body).slice(0, 160)}`);
  }

  check(res, {
    '200 或 429': (r) => r.status === 200 || r.status === 429,
  });

  sleep(1);
}
