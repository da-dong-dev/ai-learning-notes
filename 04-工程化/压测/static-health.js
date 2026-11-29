// 第 1 层压测：静态页 + 健康检查（不调用 LLM，不花钱）
//
// 目的：测 Caddy / nginx / 容器的基础吞吐与延迟。
// 运行：docker run --rm -i grafana/k6 run - < static-health.js
//
// 注意：从本机经公网打，延迟含网络 RTT（大陆→香港约 30~60ms）。

import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 10 }, // 30 秒内升到 10 个虚拟用户
    { duration: '60s', target: 20 }, // 再升到 20，保持 1 分钟
    { duration: '20s', target: 0 },  // 20 秒降回 0
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],   // 错误率 < 1%
    http_req_duration: ['p(95)<800'], // P95 < 800ms
  },
};

const targets = [
  'https://eval.da-dong.com/',
  'https://baby.da-dong.com/',
  'https://ecom.da-dong.com/',
  'https://eval.da-dong.com/api/health',
  'https://baby.da-dong.com/api/health',
  'https://ecom.da-dong.com/api/health',
];

export default function () {
  const url = targets[Math.floor(Math.random() * targets.length)];
  const res = http.get(url, { tags: { name: url } });

  check(res, {
    'status 2xx': (r) => r.status >= 200 && r.status < 300,
  });

  sleep(1);
}
