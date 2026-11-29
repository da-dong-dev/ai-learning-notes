# evalflow 部署实录

> 项目级部署流程、命令与踩坑。共享部分（服务器初始化、共享 Ollama、Caddy、运维）见 [三项目部署实战-从服务器到HTTPS](./三项目部署实战-从服务器到HTTPS.md)。
> 逐条命令解释见 [evalflow 命令实录](./部署命令实录-evalflow上线.md)。
> 日期：2026-11-18 ~ 19

---

## 1. 为什么先它

- 它的 compose 最完整：前端/后端/Chroma/Redis/Celery/Postgres 都有；
- 跑通它等于验证了「构建 → 网络 → 数据库 → 异步任务 → 外部 API」整条链路；
- 后面两个项目可以照抄这套模式。

## 2. `.env`：三种填法，选一种

**方式 A（推荐）：直接写一份完整的**

```bash
cd /opt/apps/evalflow
cat > .env <<'EOF'
# ---------- LLM（必填） ----------
CHAT_MODEL=deepseek-chat
CHAT_BASE_URL=https://api.deepseek.com/v1
CHAT_API_KEY=

# ---------- 数据库 ----------
DATABASE_URL=

# ---------- Embedding / 向量库 ----------
EMBED_BASE_URL=http://ollama:11434
EMBED_MODEL=bge-m3
EMBED_TIMEOUT=120
CHROMA_HOST=chroma
CHROMA_PORT=8000

# ---------- 队列 ----------
REDIS_URL=redis://redis:6379/0
RUN_CONCURRENCY=2

# ---------- LLM 可靠性 ----------
CHAT_RETRIES=3
CHAT_RETRY_BASE=0.5
CHAT_CIRCUIT_FAILURES=5
CHAT_CIRCUIT_COOLDOWN=30
JUDGE_SAMPLES=1

# ---------- 安全 / 成本 ----------
APP_API_KEY=<openssl rand -hex 16 的结果>
RATE_LIMIT_RUNS_PER_MINUTE=10
CHAT_PRICE_INPUT_PER_1M=2.0
CHAT_PRICE_OUTPUT_PER_1M=8.0

# ---------- 测试 ----------
E2E_MOCK=

# ---------- 被测系统 ----------
EVAL_TARGET=local
ECOM_BASE_URL=http://127.0.0.1:8091
ECOM_TIMEOUT=120
ECOM_MAX_RPM=30

# baby-ai（以后评测时启用）
# BABYAI_BASE_URL=http://baby-ai-backend:8010
# BABYAI_TIMEOUT=300
# BABYAI_MAX_RPM=8
EOF
chmod 600 .env
nano .env          # 填 CHAT_API_KEY
```

生成 `APP_API_KEY`：

```bash
openssl rand -hex 16
```

**方式 B：从 `.env.example` 复制，改 7 处**

```bash
cp .env.example .env
```

| 变量 | 原值 | 改成 |
|---|---|---|
| `CHAT_MODEL` | 空 | `deepseek-chat` |
| `CHAT_BASE_URL` | 空 | `https://api.deepseek.com/v1` |
| `CHAT_API_KEY` | 空 | 你的 DeepSeek Key |
| `EMBED_BASE_URL` | `http://localhost:11434` | `http://ollama:11434` |
| `CHROMA_HOST` | 空 | `chroma` |
| `REDIS_URL` | `redis://localhost:6379/0` | `redis://redis:6379/0` |
| `APP_API_KEY` | 空 | `openssl rand -hex 16` |

**方式 C：从本地 `.env` 复制**

可以复用 `CHAT_API_KEY`，但**网络地址必须改**——本地是 `localhost`，容器里的 `localhost` 指向容器自己。

| 本地值 | 服务器上 |
|---|---|
| `EVAL_TARGET=babyai` | 先改 `local`（baby-ai 还没部署） |
| `BABYAI_BASE_URL=http://localhost:3001` | 以后改 `http://baby-ai-backend:8010` |
| 没有 `EMBED_BASE_URL` | 加 `http://ollama:11434` |
| 没有 `APP_API_KEY` | 加一个随机串 |

### 2.1 变量作用

| 变量 | 作用 |
|---|---|
| `CHAT_*` | 被测模型/裁判模型的上游地址与 key |
| `EMBED_*` | embedding 服务地址与模型名 |
| `CHROMA_*` | 向量库地址（compose 内服务名） |
| `REDIS_URL` | Celery 任务队列 |
| `DATABASE_URL` | 留空用 SQLite；生产可切 Postgres |
| `RUN_CONCURRENCY` | 单个 run 内并发；4C8G 建议 2 |
| `APP_API_KEY` | 平台访问密钥；公网部署**务必设置** |
| `EVAL_TARGET` | 评测对象：local / babyai / ecom |
| `CHAT_PRICE_*` | 成本统计单价，只影响报表 |

**`.env.example` 缺失但代码里有的变量**（有默认值，一般不用填）：

- `CHAT_TIMEOUT`（默认 60）
- `STALE_RUN_TIMEOUT`（默认 180）
- `STALE_RUN_PROGRESS_TIMEOUT`（默认 1800）
- `BABYAI_BASE_URL` / `BABYAI_TIMEOUT` / `BABYAI_MAX_RPM`（评测 baby-ai 时才需要）

### 2.2 权限与密钥

```bash
chmod 600 .env
ls -l .env      # -rw------- 才是对的
git check-ignore .env && echo "已忽略"
```

- `644` = 同机其他用户也能读；`600` = 只有你能读。
- `.env` 绝不能提交到 git。
- `APP_API_KEY` 是「访问平台」的钥匙，前端会弹框要求输入，存在浏览器 localStorage；`CHAT_API_KEY` 是「平台调 DeepSeek」的钥匙，只在服务器上。

检查关键项（不打印密钥）：

```bash
grep '^CHAT_API_KEY=' .env | sed 's/=.*/=<set>/'
grep '^APP_API_KEY=' .env | sed 's/=.*/=<set>/'
grep -E '^(CHAT_MODEL|CHAT_BASE_URL|EMBED_BASE_URL|CHROMA_HOST|REDIS_URL|EVAL_TARGET)=' .env
```

## 3. 接共享 Ollama + 改端口

新建 `docker-compose.override.yml`：

```yaml
services:
  backend:
    environment:
      - EMBED_BASE_URL=http://ollama:11434
    networks:
      - default
      - ai-net

  worker:
    environment:
      - EMBED_BASE_URL=http://ollama:11434
    networks:
      - default
      - ai-net

  frontend:
    ports: !override
      # 只绑本机:公网统一走 Caddy(443)
      - "127.0.0.1:8080:80"

networks:
  ai-net:
    external: true
```

说明：

- `networks` 让 backend/worker 同时接入默认网络和 `ai-net`，才能解析 `ollama` 这个服务名；
- `ports: !override` 是 Compose v2.24+ 的语法，用来**替换**原来的端口列表（原文件映射了 5173:80 和 443:443）；
- 如果 compose 版本旧不支持 `!override`，就直接改 `docker-compose.yml`，把 frontend 的 ports 改成 `"127.0.0.1:8080:80"`。

启动前先确认解析结果：

```bash
docker compose version
docker compose config | grep -E 'EMBED_BASE_URL|published|ai-net|8080'
```

期望：

- backend / worker 的 `EMBED_BASE_URL` 是 `http://ollama:11434`；
- frontend 只发布 `127.0.0.1:8080:80`，没有 5173 / 443，且不对外网暴露；
- `ai-net` 标记为 external。

## 4. 启动

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f backend
```

后端容器启动时会先跑 `alembic upgrade head` 再起 uvicorn。

## 5. 验收

```bash
# 后端健康检查（前端 nginx 把 /api/ 反代到 backend 根路径）
curl -s http://127.0.0.1:8080/api/health

# 容器状态
docker compose ps

# 资源占用
docker stats --no-stream
```

浏览器访问 `http://<公网IP>:8080`：

- 先在腾讯云防火墙**临时放行 TCP 8080**（Caddy 配好后可以关掉）；
- 页面会要求输入 `APP_API_KEY`（`.env` 里那个），存在浏览器 localStorage；
- 不输入只能访问 `/api/health`。

再跑一次评测，确认：

- Celery worker 能取到任务；
- LLM 调用成功；
- 结果落库、前端能看到 run。

## 6. 常见问题

| 现象 | 原因 | 解决 |
|---|---|---|
| backend 反复重启 | Chroma 未 ready 就 import | compose 已有 `restart: unless-stopped`，等它自愈；或加 `depends_on: condition: service_healthy` |
| backend 报 `ValidationError` | `env_file` 把空字符串注入给了 bool/int 字段 | 把 `E2E_MOCK=` 改成 `E2E_MOCK=false`，或注释掉 |
| container 里有变量、settings 里没有 | `.env` 只参与 compose 替换，不会自动进容器 | 用 `env_file: .env` 或显式 `environment` |
| embedding 超时 | `EMBED_BASE_URL` 仍指向 `host.docker.internal` | 用 override 改成 `http://ollama:11434` |
| frontend `unhealthy` 但页面能开 | 健康检查用 `localhost`，解析到 IPv6 | 改成 `http://127.0.0.1/` |
| 重建 backend 后前端 502 | nginx 启动时缓存了 backend 的旧 IP | `docker compose up -d --force-recreate frontend` |
| 评测任务一直 pending | Redis/worker 没起 | `docker compose ps`、`docker compose logs worker` |
| run 4ms 就成功 | 评测集 `item_count=0` | 先造数据集：`backend.seed` 或往 dataset 里加样本 |
| 403/401 | 设了 `APP_API_KEY` 但请求没带 | 请求加 `Authorization: Bearer <key>` |
| 浏览器打不开 8080 | 腾讯云防火墙没放行 | 加 TCP 8080 入站规则 |

**本次实战最容易踩的三个坑：**

1. **`.env` ≠ 容器环境变量**
   项目根目录的 `.env` 只用于 compose 的 `${VAR}` 替换；要进容器，必须写 `environment` 或 `env_file`。

2. **`env_file` 会注入空值**
   `E2E_MOCK=` 这种空字符串对 `str` 没问题，对 `bool` / `int` 会让 pydantic 直接报错。

3. **nginx 缓存上游 IP**
   `backend` 每次 `--force-recreate` 后 IP 会变；frontend 不重建就会一直 502。

## 7. 实测结果（2026-11-19）

部署完成后跑的第一次真实评测（7 条样本，数据集「育儿-常见病」）：

```
status: done
progress: 7 / item_count: 7
duration: 27s

scores:
  hit_at_k:          1.0
  mrr:               1.0
  recall:            0.8833
  context_precision: 0.9
  context_recall:    0.9333
  faithfulness:      1.0
  answer_relevance:  0.92
  answer_correctness:0.96
  rejection:         0.5
```

说明：

- `recall / hit_at_k / mrr` 只统计库内题（5 条），库外题不计入；
- `rejection: 0.5` 是因为 2 条库外题里只正确拒答了 1 条，属于评测发现，不是部署问题；
- 整条链路（前端 → backend → Redis → worker → Chroma + Ollama + DeepSeek）已验证可用。

---

