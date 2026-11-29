// 限流验证：确认 baby-ai 的 CHAT_RATE_LIMIT 真的会返回 429
//
// 不要用默认的 60/min 直接压：单次问答约 20 秒，60 个并发会把 reranker 排队堵死。
// 推荐做法：临时把 CHAT_RATE_LIMIT 调成 5/minute，再跑本脚本。
//
// 用法：
//   docker run --rm -i -e BABY_KEY=dev-key-alice \
//     -e RATE=1 -e DURATION=10s grafana/k6 run - < baby-ratelimit.js
//
// 预期（CHAT_RATE_LIMIT=5/minute，发 10 次）：
//   chat_ok ≈ 5，rate_limited ≈ 5，checks 全部 200/429。

import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const limited = new Counter('rate_limited');
const chatOk = new Counter('chat_ok');
const other = new Counter('other_status');

const RATE = Number(__ENV.RATE || 1);          // 每秒请求数
const DURATION = __ENV.DURATION || '10s';      // 持续时间

export const options = {
  scenarios: {
    burst: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(5, RATE * 10),
      maxVUs: Math.max(10, RATE * 20),
    },
  },
  thresholds: {
    // 必须观察到限流，否则说明限流没生效
    rate_limited: ['count>0'],
  },
};

const URL = 'https://baby.da-dong.com/api/chat';
const KEY = __ENV.BABY_KEY || 'dev-key-alice';

export default function () {
  const res = http.post(
    URL,
    JSON.stringify({
      message: '宝宝发烧怎么办',
      // session_id 是必填字段；每轮用不同值，避免历史上下文互相影响
      session_id: `k6-${__VU}-${__ITER}-${Date.now()}`,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': KEY,
      },
      timeout: '120s',
    },
  );

  if (res.status === 429) {
    limited.add(1);
  } else if (res.status === 200) {
    chatOk.add(1);
  } else {
    other.add(1);
    console.log(`unexpected status=${res.status} body=${String(res.body).slice(0, 120)}`);
  }

  check(res, {
    '200 或 429': (r) => r.status === 200 || r.status === 429,
  });
}
