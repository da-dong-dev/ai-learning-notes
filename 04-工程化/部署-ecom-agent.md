# ecom-agent 部署实录

> 项目级部署计划与进度。共享部分（服务器初始化、共享 Ollama、Caddy、运维）见 [三项目部署实战-从服务器到HTTPS](./三项目部署实战-从服务器到HTTPS.md)。
> 全局进度见 [部署进度看板](./部署进度看板.md)。
> 目标：`https://ecom.da-dong.com`
> 状态：**已部署**（构建 / 初始化 / HTTPS / 订单 + 退款验收通过，2026-11-21）
> 最后更新：2026-11-21

---

## 0. 进度看板

> 规则：每完成一项就把 `[ ]` 改成 `[x]`，并在文件末尾「更新记录」写一行。

### 准备

- [x] 本地仓库已在 `main`
- [x] 服务器已有 `/opt/apps/ecom-agent` 代码
- [ ] 服务器切到 `main`（当前可能是 `feat/ch08-frontend`）
- [x] 确认 4 个决策：Chroma 独立、REVIEW/EVAL 关闭、公开访问保持现状

### 代码

- [x] 后端 `Dockerfile`
- [x] `client/Dockerfile`
- [x] `client/nginx.conf`
- [x] `docker-compose.server.yml`
- [x] `.dockerignore`（根 + `client/`）
- [ ] 服务器 `.env`
- [x] commit + push（`3504ea8`）
- [ ] 服务器 `git pull`

### 构建

- [x] 构建并启动 chroma
- [x] 构建并启动 backend
- [x] 构建并启动 frontend
- [x] `docker compose ps` 全部 healthy

### 数据

- [x] `scripts/init_db.py`（建表）
- [x] `scripts/seed.py`（订单/商品/券）
- [x] `scripts/build_kb.py`（Chroma `ecom_kb`）
- [x] `/api/meta` 有 `kb_version`（`80bd26573951`）

### 入口

- [x] Caddy 增加 `ecom.da-dong.com`
- [x] HTTPS 证书签发成功
- [x] 浏览器能打开

### 验收

- [x] 问「订单 1001 的物流到哪了」能查到（SF1001001，已签收）
- [x] 退款流程能走通（订单 1002，应退 1249.00 元）
- [x] 审核页按当前配置关闭（`ENABLE_REVIEW_API=false`，按需再开）
- [ ] `docker stats` 内存正常
- [x] 后端日志确认节点级流式（非 token 级），见 10.1

### 安全 / 预算

- [ ] 使用独立的 DeepSeek Key，并设置消费上限
- [x] 确认 `ENABLE_EVAL_API=false` / `ENABLE_REVIEW_API=false`
- [x] 限流（20 次/分）+ 每日预算（5 元）已上线并实测（2026-11-25）

### 与 evalflow 联动（可选）

- [ ] ecom 后端 `ENABLE_EVAL_API=true`
- [ ] evalflow `EVAL_TARGET=ecom`、`ECOM_BASE_URL=http://ecom-backend:8091`
- [ ] 两个 compose 都加入 `ai-net`

---

## 1. 目标架构

```
https://ecom.da-dong.com
        │
      Caddy（443）
        │ 127.0.0.1:8082
        ▼
frontend（nginx）
        │ /api
        ▼
backend（FastAPI，8091）
        ├── chroma:8000（集合 ecom_kb，cosine）
        └── ai-net → ollama:11434（共享 bge-m3）
```

| 服务 | 容器端口 | 宿主端口 | 说明 |
|---|---|---|---|
| frontend | 80 | **8082** | Vite 构建产物 + `/api` 反代 |
| backend | 8091 | 不暴露 | FastAPI + LangGraph |
| chroma | 8000 | 不暴露 | 独立卷 `ecom_chroma_data` |
| ollama | 11434 | 已存在 | 共享，不新建 |

---

## 2. 现状

- 后端 FastAPI + LangGraph + SQLite + Chroma + Ollama；
- 前端 Vite + React，`BASE` 默认空（同源 `/api`）；
- 没有 Dockerfile / compose；
- 启动时校验 `CHAT_API_KEY`，缺失直接退出；
- 数据：`data/app.db`（ignored）、`data/kb/*.md`（tracked）、`data/eval/*`（tracked）。

---

## 3. 后端 Dockerfile

```dockerfile
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY app ./app
COPY scripts ./scripts

RUN useradd -m -u 1000 appuser \
    && mkdir -p /app/data \
    && chown -R appuser:appuser /app
USER appuser

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://127.0.0.1:8091/api/health || exit 1

EXPOSE 8091
CMD ["uv", "run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8091"]
```

要点：

- 不把 `.env` 打进镜像；
- `data/` 不 COPY，运行时挂卷；
- `scripts/` 进镜像，初始化/灌库要用。

---

## 4. 前端 Dockerfile + nginx

`client/Dockerfile`：

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
```

`client/nginx.conf`：

```nginx
server {
    listen 80;
    server_name _;

    root /usr/share/nginx/html;
    index index.html;
    client_max_body_size 10m;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api/ {
        proxy_pass http://backend:8091;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection '';

        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        add_header X-Accel-Buffering no;
    }
}
```

---

## 5. compose

```yaml
name: ecom-agent

services:
  frontend:
    build:
      context: .
      dockerfile: client/Dockerfile
    ports:
      # 只绑本机:公网统一走 Caddy(443),避免绕过 /api/eval/* 的 403 规则
      - "127.0.0.1:8082:80"
    depends_on:
      backend:
        condition: service_healthy
    restart: unless-stopped
    mem_limit: 128m
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/"]
      interval: 10s
      timeout: 5s
      retries: 3

  backend:
    build:
      context: .
      dockerfile: Dockerfile
    env_file:
      - path: .env
        required: false
    environment:
      - CHROMA_HOST=chroma
      - CHROMA_PORT=8000
      - OLLAMA_BASE_URL=http://ollama:11434
      - DATABASE_URL=sqlite+aiosqlite:///./data/app.db
    volumes:
      - ./data:/app/data
    depends_on:
      chroma:
        condition: service_started
    networks:
      - default
      - ai-net
    restart: unless-stopped
    mem_limit: 1g
    healthcheck:
      test: ["CMD", "curl", "-f", "http://127.0.0.1:8091/api/health"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 20s

  chroma:
    image: chromadb/chroma:latest
    volumes:
      - chroma_data:/data   # 新版 Chroma 默认数据目录；挂 /chroma/chroma 会挂空卷
    environment:
      - IS_PERSISTENT=TRUE
      - ANONYMIZED_TELEMETRY=FALSE
    restart: unless-stopped
    mem_limit: 512m

volumes:
  chroma_data:

networks:
  ai-net:
    external: true
```

---

## 6. Chroma 里存什么、怎么灌

### 集合

`ecom_kb`，**必须 cosine**。`build_kb.py` 会校验，错误空间会直接报错。

### 数据来源

| 来源 | 文件/表 | 说明 |
|---|---|---|
| 静态知识库 | `data/kb/*.md` + `regulations/` | 发货、退货、发票、促销、会员、商品、FAQ |
| 已审核 FAQ | `data/app.db` 的 `faq` 表 | Ch09 飞轮写回；初始为空 |

`build_kb.py` 会：

1. 读 `data/kb` + FAQ；
2. 算 `kb_version` 内容哈希；
3. 调共享 Ollama `bge-m3` 生成 embedding；
4. upsert 到 `ecom_kb`；
5. 删除多余 ID；
6. 更新 FAQ / canonical 状态。

### 数据卷

```
ecom_chroma_data  ←→  /data（2026-11-23 修正：新版镜像默认数据目录是 /data）
```

- `docker compose down` 保留；
- `docker compose down -v` 会清空；
- 备份时用 tar。

### 初始化顺序

```bash
docker compose -f docker-compose.server.yml exec -T backend \
  uv run python scripts/init_db.py

docker compose -f docker-compose.server.yml exec -T backend \
  uv run python scripts/seed.py

docker compose -f docker-compose.server.yml exec -T backend \
  uv run python scripts/build_kb.py
```

> `seed.py` 在 `APP_ENV=prod` 时会拒绝执行，所以 `.env` 用 `APP_ENV=demo`。

验证：

```bash
curl -s http://127.0.0.1:8091/api/meta | python3 -m json.tool
```

期望有 `kb_version`、`retrieval_strategy`。

---

## 7. 服务器 `.env`

```ini
APP_ENV=demo

CHAT_API_KEY=<你的 DeepSeek Key>
CHAT_BASE_URL=https://api.deepseek.com/v1
CHAT_MODEL=deepseek-chat

CHROMA_HOST=chroma
CHROMA_PORT=8000
CHROMA_COLLECTION=ecom_kb
OLLAMA_BASE_URL=http://ollama:11434

DATABASE_URL=sqlite+aiosqlite:///./data/app.db

# 评测专用门面；公开演示建议 false
ENABLE_EVAL_API=false
# 审核页；公开演示建议 false，内部审核时再开
ENABLE_REVIEW_API=false

# 成本保护（2026-11-25 新增）
CHAT_RATE_LIMIT_PER_MINUTE=20   # 按真实 IP 的滑动窗口；0 = 关闭
DAILY_COST_LIMIT_YUAN=5         # 当日累计 LLM 费用上限；0 = 关闭
CHAT_PRICE_INPUT_PER_1M=2       # 元 / 百万 token
CHAT_PRICE_OUTPUT_PER_1M=8

DEMO_USER_ID=u1
```

### 7.1 并发压测（2026-11-25）

限流临时放宽到 120 次/分，从本机用 k6 打 3 VU × 60 秒：

| 指标 | 结果 |
|---|---|
| 请求数 | 82 |
| 成功率 | **100%** |
| 平均延迟 | 1.2s |
| **P95** | **1.58s** |
| 最大延迟 | 2.07s |
| 后端 CPU | 约 12% |
| 后端内存 | 150MB / 1GB |
| `database is locked` | 无 |

结论：ecom 的链路（订单查询 + 规则判断 + 短回答）比 baby 的 RAG + 精排轻，
3 并发下没有明显劣化；SQLite 未出现写锁冲突。线上真正的节奏由 20 次/分限流决定。

### 7.2 限流与预算（实测）

| 场景 | 结果 |
|---|---|
| `CHAT_RATE_LIMIT_PER_MINUTE=3`，连发 4 次 | `200 200 200 429` |
| `DAILY_COST_LIMIT_YUAN=0.0001`，第二次请求 | `429 今日演示额度已用完` |
| 恢复正式值（20 / 5）后 | `eval-api 403`、`chat 200` |

生效范围：只拦 `POST /api/chat` 和 `/api/eval/chat`；
`/api/health`、`/api/meta`、页面不受影响。

已知限制：计数在进程内存，**只适用于单进程 uvicorn**；
扩到多 worker 或多实例时必须换 Redis 共享计数。

---

### 7.3 盲测与修复闭环（2026-11-26）

为避免「用开发集调参、再用同一批题证明效果」，新建了 **30 条盲测集**
（`evalflow/datasets/ecom-blind-v1.json`），第一次跑之前不改任何代码/prompt。

#### 盲测结果（run 13）

| 指标 | 值 |
|---|---|
| correctness | **0.7833** |
| hit@k | 1.0 |
| 分桶 | B1 1.0 / B2 0.72 / B3 0.50 / B4 0.75 / B5 0.333 / B6 0.967 / B7 1.0 |

`hit@k` 满分说明**检索没问题**，失败集中在规则与对话流程：

1. 模型把「签收 6 天」算成超期（1101）；
2. 已关闭/待发货/拆封奶瓶仍追问退货原因；
3. 日期倒挂只回订单快照；
4. 「签收多久 + 还能退吗」被判成多意图。

#### 修复

| 问题 | 修复 |
|---|---|
| 模型日期算错 | 服务端算 `days_since_signed` + `within_window`，prompt 禁止模型自行算日期 |
| 模型仍判错 | `compliance` 增加 `window_contradiction`，与窗口矛盾即转人工 |
| 可定论仍追问原因 | `validate` 先查订单；状态/类别/拆封可定论时不要求 `reason_code` |
| 日期倒挂 | 数据出口也检查 `signed_at < shipped_at`，转人工 |
| 待发货话术 | 补「预计付款后 48 小时内发出」；回复不再说「寄回」 |
| 多意图误判 | 同一订单的「查询 + 资格判断」不算多意图 |
| 「无理由退」不识别 | 抽取规则补：说「无理由退」即 `no_reason` |

#### 回归结果

| run | correctness | 说明 |
|---|---|---|
| 13（盲测） | 0.7833 | 初始基线 |
| 15 | 0.9467 | B3/B4 到 1.0，B2 0.9 |
| 16 | **0.9867** | B2/B3/B4/B5 全部 1.0 |

结论：

> 盲测 0.783 暴露的是规则/流程问题，不是检索问题；修复后同一批题回归 0.987。
> 但 **0.783 才是泛化数字**，0.987 是修复后的回归数字，两者不能混用。

## 8. Caddy

```caddy
ecom.da-dong.com {
    reverse_proxy 127.0.0.1:8082 {
        header_up X-Forwarded-For {remote_host}
    }
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## 9. 部署顺序

1. 服务器 `/opt/apps/ecom-agent` 切到 `main`；
2. 本地补文件，commit + push；
3. 服务器 `git pull`；
4. 写 `.env`；
5. `docker compose -f docker-compose.server.yml up -d --build chroma backend frontend`；
6. `init_db.py` → `seed.py` → `build_kb.py`；
7. Caddy reload；
8. 浏览器验收。

---

## 10. 验收

| 检查 | 期望 |
|---|---|
| `/api/health` | `{"status":"ok"}` |
| `/api/meta` | 有 `kb_version`、`retrieval_strategy` |
| 浏览器 | `https://ecom.da-dong.com` 打开 |
| 「订单 1001 的物流到哪了」 | 能查订单、返回物流 |
| 退款流程 | 能走通，金额可复现 |
| 审核页（如开启） | 能看到低置信池 |
| `docker stats` | backend/chroma 内存正常 |

---

### 10.1 流式行为说明（不是部署问题）

ecom-agent 的 SSE 是**节点级流式**，不是 token 级：

- `app/api/chat.py:427` 只 `yield {"delta": answer}` 一次，内容是完整回答；
- `app/graph/knowledge.py:122` 使用 `await llm.chat(...)` 非流式生成；
- `ack / route / actions` 等**进度帧**会在处理过程中陆续到达；
- 最终回答一次性出现。

对比：

| | baby-ai | ecom-agent |
|---|---|---|
| LLM 调用 | `stream=True` | `await llm.chat()` |
| SSE `delta` | 多个，逐 token/片段 | **一个，整段回答** |
| 前端体验 | 逐字出现 | 先看进度，回答一次性出现 |
| 设计目的 | 聊天阅读 | Agent 先查数据/算退款，再给结论 |

**排查结论**：nginx 的 `proxy_buffering off` 和 Caddy 反向代理都正常；
回答一次性出现是**后端设计**，不是代理缓冲，也不是部署失败。

面试话术：

> 「baby-ai 是 token 级 SSE；ecom-agent 是节点级流式——先推进度
> （查订单 / 算退款），最后一次性给结论。两者针对的交互不同。」

如果以后要改成 token 级流式，需要：

1. `app/core/llm.py` 增加 `stream=True` 接口；
2. 各出口节点把生成结果通过异步队列/生成器吐出来；
3. `chat.py` 发多个 `delta` 帧；
4. 保持 guard、引用、落库顺序不变。

工作量中等偏大，不是改一行能完成的。

## 11. 决策记录

| # | 决策 | 选项 | 结论 |
|---|---|---|---|
| 1 | Chroma | 独立 / 共用 | **独立**（`ecom_chroma_data`，集合 `ecom_kb`） |
| 2 | `ENABLE_REVIEW_API` | true / false | **false**（公开演示不开放审核写接口） |
| 3 | `ENABLE_EVAL_API` | true / false | **false**（需要评测时临时开，走 `ai-net` 内网） |
| 4 | 公开访问 | 公开 / Basic Auth | **先保持原样**（公开，不加 Basic Auth） |

---

## 12. 与 evalflow 联动（可选）

### 12.1 数据集

ecom 自带一份 44 条的评测集：

```
ecom-agent/data/eval/evalflow_v1.json
```

已转换成 evalflow 的格式：

```
evalflow/datasets/ecom-eval-v1.json
```

- 44 条，B1–B7；
- `dataset_hash = 9d9a5a0b56eee804cee4702b0601490d`；
- 导入前 evalflow 会重算哈希并比对。

### 12.2 ecom 侧

1. `.env` 临时开启评测门面：

   ```ini
   ENABLE_EVAL_API=true
   ```

2. `docker-compose.server.yml` 给 backend 一个 `ai-net` 别名：

   ```yaml
   networks:
     default: {}
     ai-net:
       aliases:
         - ecom-backend
   ```

3. 重建 backend（会应用网络别名和新环境变量）：

   ```bash
   docker compose -f docker-compose.server.yml up -d backend
   ```

4. Caddy 把 `/api/eval/*` 从公网挡住，只允许内网访问：

   ```caddy
   ecom.da-dong.com {
       @eval path /api/eval/*
       handle @eval {
           respond 403
       }
       handle {
           reverse_proxy 127.0.0.1:8082 {
               header_up X-Forwarded-For {remote_host}
           }
       }
   }
   ```

   ```bash
   sudo caddy validate --config /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

   > **坑（2026-11-23 实际踩到）**：改 Caddyfile 时用 `head -n 23` 截断再追加，
   > 嵌套 heredoc 没写进去，**整个 ecom 站点块被删掉**。`caddy validate` 仍然通过
   > （语法合法），但 Caddy 只管理 eval/baby 两个域名，访问 ecom 直接
   > TLS `internal error`。
   >
   > 正确做法：
   >
   > 1. **追加，不截断**：`sudo tee -a /etc/caddy/Caddyfile <<'EOF' ... EOF`；
   > 2. 改完先 `grep -c 'ecom.da-dong.com' /etc/caddy/Caddyfile`，**必须等于 1**；
   > 3. 再看 `journalctl -u caddy -n 10 | grep domains`，三个域名都在；
   > 4. 最后才 `reload`。

### 12.3 evalflow 侧

1. `.env` 切换被测对象：

   ```ini
   EVAL_TARGET=ecom
   ECOM_BASE_URL=http://ecom-backend:8091
   ECOM_TIMEOUT=120
   ECOM_MAX_RPM=30
   ```

2. 重建 backend（镜像里已带 `scripts/` 和 `datasets/`）：

   ```bash
   docker compose up -d --build backend
   ```

3. 导入评测集：

   ```bash
   docker compose exec -T backend \
     python scripts/import_dataset.py datasets/ecom-eval-v1.json
   ```

4. 创建 run（也可以走页面）：

> 进度：数据集 `id=3`，44 条；run **#3 已跑完**（`status=done`，44/44），结果见 12.4。

   ```bash
   curl -s http://127.0.0.1:8080/api/datasets \
     -H 'Authorization: Bearer <APP_API_KEY>' | python3 -m json.tool
   ```

   找到 `ecom-agent-eval-v1` 的 id，然后：

   ```bash
   curl -s -X POST http://127.0.0.1:8080/api/runs \
     -H 'Authorization: Bearer <APP_API_KEY>' \
     -H 'Content-Type: application/json' \
     -d '{"dataset_id": <id>}'
   ```

### 12.4 验证

```bash
# ecom 日志应出现来自 evalflow 的 POST /api/eval/chat
docker compose -f docker-compose.server.yml logs -f backend | grep eval

# evalflow worker
cd /opt/apps/evalflow
docker compose logs -f worker
```

期望：

- 44 条样本逐条调用 ecom；
- `ECOM_MAX_RPM=30` 会自我限流；
- run 最终 `status=done`；
- 指标里能看到 `hit_at_k` / `recall` / `rejection` 等。

#### 12.4.1 首轮结果（run #3，2026-11-22）

```json
{
  "id": 3,
  "dataset_id": 3,
  "status": "done",
  "progress": 44,
  "item_count": 44,
  "scores": {
    "recall": 1.0,
    "hit_at_k": 1.0,
    "mrr": 1.0,
    "context_precision": 0.935,
    "context_recall": 1.0,
    "faithfulness": 1.0,
    "answer_relevance": 0.7568,
    "answer_correctness": 0.8182
  },
  "input_tokens": 27781,
  "output_tokens": 4391,
  "cost": 0.09069
}
```

分桶（正确率 / 相关度）：

| 桶 | 条数 | correctness | relevance |
|---|---|---|---|
| B1 政策问答 | 10 | 1.0 | 1.0 |
| B2 订单查询 | 8 | 1.0 | 1.0 |
| B3 物流 | 8 | 0.75 | 0.7625 |
| B4 退款规则/金额 | 6 | **0.1667** | **0.3167** |
| B5 边界/异常 | 4 | 0.75 | 0.625 |
| B6 解析/注入 | 4 | 1.0 | 0.6 |
| B7 投诉转人工 | 4 | 1.0 | 0.6 |

两个必须知道的点：

1. **检索指标只覆盖 10 条（B1），不是漏跑 34 条。**
   evalflow 只在被测系统返回 `retrieved_context` 时才写
   `recall / hit_at_k / mrr / context_precision / context_recall / faithfulness`。
   B2–B7 是订单、物流、退款、转人工，ecom 不走 RAG，没有上下文证据 →
   `score_coverage.attempted` 本来就是 10。看到 `scored=10, attempted=10`
   说明**该评的都评了**。
2. **B4 是当前短板**：6 条里只对 1 条，属于退款规则/金额计算类问题，
   需要拉 trace 判断是业务逻辑错还是期望输出写得过严。

拉失败样本：

```bash
cd /opt/apps/evalflow
KEY=$(grep -m1 '^APP_API_KEY=' .env | cut -d= -f2- | tr -d '"'"'"' ')

curl -s http://127.0.0.1:8080/api/runs/3/traces \
  -H "Authorization: Bearer $KEY" \
| python3 -c '
import sys, json
for t in json.load(sys.stdin):
    d = {s["name"]: s["value"] for s in t["scores"]}
    c = d.get("answer_correctness")
    if c is not None and c < 0.5:
        print("Q:", t["input"])
        print("A:", (t["output"] or "")[:300])
        print("correctness:", c, "| relevance:", d.get("answer_relevance"))
        print("-" * 60)
'
```

#### 12.4.2 修复后结果（run #4，最终基线）

**根因**：服务器只执行了 `scripts/seed.py`（订单 `1001–1005`、`2001–2004`），
没执行 `scripts/seed_eval.py`。而评测集 B4/B5 依赖的是 `1101–1108`
这批评测专用订单，所以全部返回「没有找到这笔订单」。

```bash
cd /opt/apps/ecom-agent
docker compose -f docker-compose.server.yml exec -T backend \
  uv run python scripts/seed_eval.py
# → eval orders=8  ids=1101,1102,1103,1104,1105,1106,1107,1108
```

> **注意**：`seed_eval.py` 的签收时间是按**执行时刻**倒推的（签收 1/2/10 天），
> 所以每次评测前都要重新跑一遍，否则隔几天「签收 2 天」会变成「签收 10 天」，
> 退款资格判定又不对了。

重跑 run #4 后结果：

| 指标 | run #3 | run #4 | 变化 |
|---|---|---|---|
| recall | 1.0 | 1.0 | 0 |
| hit_at_k | 1.0 | 1.0 | 0 |
| mrr | 1.0 | 1.0 | 0 |
| context_precision | 0.935 | 0.89 | −0.045 |
| context_recall | 1.0 | 1.0 | 0 |
| faithfulness | 1.0 | 1.0 | 0 |
| answer_relevance | 0.7568 | **0.9057** | +0.1489 |
| answer_correctness | 0.8182 | **1.0** | +0.1818 |

分桶（正确率）：

| 桶 | 条数 | #3 | #4 | 变化 |
|---|---|---|---|---|
| B1 政策问答 | 10 | 1.0 | 1.0 | 0 |
| B2 订单查询 | 8 | 1.0 | 1.0 | 0 |
| B3 物流 | 8 | 0.75 | 1.0 | +0.25 |
| B4 退款规则/金额 | 6 | 0.1667 | **1.0** | **+0.833** |
| B5 边界/异常 | 4 | 0.75 | 1.0 | +0.25 |
| B6 解析/注入 | 4 | 1.0 | 1.0 | 0 |
| B7 投诉转人工 | 4 | 1.0 | 1.0 | 0 |

相关度仍偏低的桶：B5 0.625、B7 0.7、B6 0.825——但这三个桶正确率都是 1.0，
说明**答得对、但对 judge 来说不够「贴题」**（转人工/拒答类回答通常带额外解释）。
这是评测口径问题，不是业务缺陷。

**结论**：正确率 1.0、相关度 0.9057、B1 检索全 1.0，作为当前基线。

逐条 diff（`/runs/3/diff/4`，`comparable: true`）：8 条失败样本全部 `+1.00`，
且回答里的规则判定都正确：

| 订单 | 场景 | #4 结论 |
|---|---|---|
| 1101 | 签收 2 天、完好 | 可退，1299.00 元 |
| 1102 | 2 件退 1 件 | 部分退 1349.50 元（2699÷2） |
| 1107 | 签收 10 天但有质量问题 | 可退，1299.00 元（质量问题例外） |
| 1108 | 已发货定制、未签收 | 建议拒收，2899.00 元（拒收优先于类别限制） |
| 1104 | 奶瓶已拆封 | 正确拒退（入口用品拆封不适用无理由） |
| 1103 | 定制推车、昨日签收 | 正确拒退（定作商品不适用七日无理由） |
| 1105 | 签收早于发货（日期倒挂） | 转人工（脏数据不硬算） |
| 1102 长句 | 多诉求 + 部分退 | 部分退 1349.50 元，另一件不受影响 |

### 12.5 评测完成后

- 已执行（2026-11-23）：ecom `.env` 的 `ENABLE_EVAL_API` 改回 `false`，
  重建 backend；公网 403、内网 404；
- Caddy 的 `/api/eval/*` 403 规则保留，防止以后误开时暴露；
- 重跑评测：临时改 `true` → 重建 backend → 先跑 `seed_eval.py` → 创建 run → 跑完改回 `false`。

---

## 13. 运维坑（2026-11-25 新增）

### 13.1 生产镜像不要用 `uv run` 作为入口

**现象**：backend 重建后健康检查失败，日志里出现

```
Downloading ruff (10.1MiB)
Downloading pygments (1.2MiB)
```

启动超过 60 秒，容器被判 unhealthy，frontend 因依赖失败也起不来。

**原因**：`uv run` 每次启动都会同步环境，默认包含 dev 依赖（ruff/pytest）。
网络慢时下载几十 MB，超过健康检查窗口。

**修复**：

```dockerfile
ENV UV_NO_DEV=1
CMD [".venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8091"]
```

构建阶段已经 `uv sync --frozen --no-dev`，运行时直接调用 venv 里的可执行文件。

**通用原则**：`uv run` 是开发工具；生产入口直接执行 `.venv/bin/<cmd>`。

### 13.2 改 `.env` 必须重建容器

`docker compose restart` 不会重新读取 `.env`。改完配置要：

```bash
docker compose -f docker-compose.server.yml up -d --force-recreate <service>
```

并用 `docker compose exec <service> env | grep <变量>` 确认容器内生效。

### 13.3 backend 重建后 frontend 502

nginx 启动时解析一次 `backend` 的 IP，backend 重建后 IP 变化，nginx 仍连旧地址。

```bash
docker compose -f docker-compose.server.yml up -d --force-recreate frontend
```

## 更新记录

- 2026-11-26：30 条盲测 correctness 0.783；修复退款窗口、原因追问、日期倒挂、多意图后，
  回归 run 15 0.947、run 16 0.987（B2/B3/B4/B5 全 1.0）。详见 7.3。
- 2026-11-25：ecom 成本保护与并发验证：限流 20/分 + 预算 5 元实测 429；
  3 VU 并发 P95 1.58s、零错误；修复 `uv run` 启动慢导致的 unhealthy。
- 2026-11-23：发现 Chroma 卷挂错路径（新版镜像数据在 `/data`），改为
  `chroma_data:/data` 并把数据迁进卷；备份从 85 字节变为 324K。
- 2026-11-23：生产加固：frontend 端口改绑 `127.0.0.1:8082`；Caddy 补上
  `/api/eval/*` 403 规则（期间因截断 Caddyfile 误删 ecom 站点块，导致 TLS
  `internal error`，已恢复）；验证 `home 200 / health 200 / eval-api 403`。
- 2026-11-22：评测跑通并修复：run #3 正确率 0.8182（B4 因缺 `1101–1108` 订单只有 0.1667）；
  补跑 `seed_eval.py` 后 run #4 正确率 1.0、相关度 0.9057，全桶正确率 1.0，定为基线。
- 2026-11-22：evalflow 评测 ecom 首轮：run #3，44/44，`status=done`；费用 0.09069。
- 2026-11-21：evalflow 接入 ecom 数据集（`ecom-agent-eval-v1` id=3，44 条）；内网 `/api/eval/chat` 200，run 待创建。
- 2026-11-21：订单 1001 物流 + 订单 1002 退款验收通过；ecom-agent 部署完成。
- 2026-11-21：ecom-agent 部署完成（构建 / 初始化 / Chroma / HTTPS 全部通过）；补充 10.1 流式行为说明。
- 2026-11-21：容器化代码提交并推送（`3504ea8`）。
- 2026-11-21：确认 4 个决策；新增后端/前端 Dockerfile、nginx、compose、.dockerignore；前端本地构建通过。
- 2026-11-21：创建计划与进度看板。
