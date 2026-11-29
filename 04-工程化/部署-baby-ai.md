# baby-ai 部署实录

> 项目级部署流程、13 个坑与实测数据。共享部分（服务器初始化、共享 Ollama、Caddy、运维）见 [三项目部署实战-从服务器到HTTPS](./三项目部署实战-从服务器到HTTPS.md)。
> 日期：2026-11-19 ~ 20

---

## 1. 现状与已修复的问题

| 问题 | 处理 |
|---|---|
| 后端 Dockerfile 监听 8002，compose 映射 8010 | 统一到 **8010** |
| reranker Dockerfile 监听 8001，compose 与 `RERANKER_URL` 用 8011 | 统一到 **8011** |
| 后端 Dockerfile `COPY .env .env`，仓库里没有 `.env` | 删除；运行期由 compose 注入 |
| 前端没有 Dockerfile | 新增 `client/Dockerfile` |
| 前端是 npm workspace，lock 在仓库根 | 构建 context 必须是仓库根 |
| 流式回答依赖 SSE | nginx 必须关缓冲 |
| Chroma 首次启动是空的 | 必须单独灌库（见第 6 节） |

## 2. 前端 Dockerfile

`client/Dockerfile`（以仓库根为 build context）：

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --workspace client --include-workspace-root

COPY tsconfig.base.json ./
COPY client/ client/
RUN npm run build -w client

FROM nginx:alpine
COPY --from=build /app/client/dist /usr/share/nginx/html
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
```

注意：

- `client/tsconfig.json` 继承 `../tsconfig.base.json`，所以必须把它复制进来；
- `server/package.json` 也要复制，否则 npm workspace 解析失败。

## 3. nginx 配置（前端 + API 反代 + SSE）

`client/nginx.conf`：

```nginx
server {
    listen 80;
    server_name _;

    root /usr/share/nginx/html;
    index index.html;
    client_max_body_size 20m;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api/ {
        proxy_pass http://backend:8010;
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

**为什么必须有这几行**：

- `proxy_buffering off`：不关的话 nginx 会攒够一批才吐，流式变「一次性」；
- `proxy_read_timeout 300s`：长回答/检索要几十秒，默认 60s 会断；
- `proxy_http_version 1.1` + `Connection ''`：支持长连接；
- `X-Accel-Buffering no`：双保险；
- `client_max_body_size 20m`：默认 1MB，上传 PDF 会 413。

## 4. 服务器 `.env`

```ini
# DeepSeek
DEEPSEEK_API_KEY=<你的 DeepSeek Key>
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
DEEPSEEK_MODEL=deepseek-v4-flash

# 共享 Ollama
OLLAMA_BASE_URL=http://ollama:11434
OLLAMA_EMBED_MODEL=bge-m3

# Chroma
CHROMA_HOST=chroma
CHROMA_PORT=8000
CHROMA_COLLECTION=rag_docs
CHROMA_SEARCH_COLLECTIONS=rag_samples,rag_medical
CHROMA_USER_UPLOAD_COLLECTION=rag_user_uploads

# Reranker
RERANKER_URL=http://reranker:8011/rerank

# 其他
QUERY_REWRITE_ENABLED=true
MAX_FILE_SIZE_MB=10
```

> ⚠️ **不要把 `rag_user_uploads` 放进 `CHROMA_SEARCH_COLLECTIONS`**。
> `search_docs` 是全局检索，不按 `user_id` 过滤；放进去会跨用户泄露上传内容。
> 上传文件走 `search_by_file`，已带 `file_id + user_id` 过滤。

### 4.1 自测 / 公开两种限流模式

```ini
# ---------- 模式 A：自测（不限预算，放宽限流） ----------
DAILY_COST_LIMIT_YUAN=0
CHAT_RATE_LIMIT=60/minute

# ---------- 模式 B：公开演示（预算 5 元，20 次/分钟） ----------
# DAILY_COST_LIMIT_YUAN=5
# CHAT_RATE_LIMIT=20/minute
```

切换后重启 backend：

```bash
docker compose -f docker-compose.server.yml up -d backend
```

- `DAILY_COST_LIMIT_YUAN=0` 表示不限制；
- 准备发给面试官前，切到模式 B；
- 想同时保留公开限额又自己绕过，可以再加 `ADMIN_BYPASS_TOKEN`（未实现，需要时再加）。

## 5. compose 要点

`docker-compose.server.yml`：

- `frontend` 映射 **`127.0.0.1:8081:80`**（只绑本机，公网统一走 Caddy）；
- `backend` 加入 `ai-net`，`OLLAMA_BASE_URL=http://ollama:11434`；
- `chroma` 独立卷 `chroma_data`；
- `reranker` 挂 `hf_cache`，`mem_limit: 4g`，`OMP_NUM_THREADS=2`；
- 卷持久化：`python-server/{data,uploads,logs}`；
- 资源限制：backend 1g、chroma 512m、frontend 128m；
- `ingest` profile：一次性灌库容器，复用 backend 镜像，挂载 `scripts/` 与 `server/data/`。

```bash
docker compose -f docker-compose.server.yml config >/dev/null
```

## 6. 灌库（Chroma 数据）

Chroma 首次启动是空的，应用只会建 collection，不会自动灌数据。

需要灌两个集合：

| 集合 | 数据源 | 脚本 |
|---|---|---|
| `rag_medical` | `python-server/scripts/儿科5-14000.csv` | `ingest_balanced.py` |
| `rag_samples` | `server/data/few-shot-samples.json` | `ingest_samples.py` |

```bash
# 预览
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_balanced.py --dry-run

# 灌 rag_medical（--reset 会先删集合）
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_balanced.py --reset

# 灌 rag_samples
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_samples.py --reset
```

两个脚本都使用**内容哈希 ID + upsert**，重复执行不会产生重复数据；`--reset` 才会清空重建。

验证：

```bash
curl -s http://127.0.0.1:8010/api/meta | python3 -m json.tool
```

期望 `rag_samples ≈ 15`、`rag_medical ≈ 2000`。

## 7. 验收

- 浏览器打开 `https://baby.example.com`；
- 发一个问题，回答逐字出现（不是一次性）；
- 右侧引用面板显示检索片段；
- 切换用户、清空对话、成长记录等前端功能正常；
- 上传一个 PDF，确认 `rag_user_uploads` 有数据；
- `docker stats` 看内存没有持续贴着上限。

## 8. 实战实录与踩坑（2026-11-19 ~ 20）

#### 时间线

1. 补 `client/Dockerfile` + `client/nginx.conf`，统一端口，移除 `COPY .env`；
2. 构建 chroma → reranker → backend → frontend；
3. reranker 启动崩溃（NumPy/pyarrow）→ 升级 NumPy + CPU torch；
4. 灌库：`rag_medical 2100`、`rag_samples 15`；
5. Caddy + HTTPS：`baby.da-dong.com`；
6. Basic Auth 与前端 `Authorization` 冲突 → 改用 `X-API-Key`；
7. 公开演示：去掉 Basic Auth，加每日预算 + 按真实 IP 限流。

#### 坑 1：Dockerfile 端口与 compose 不一致

- 后端 Dockerfile 监听 **8002**，compose 映射 **8010:8010**；
- reranker Dockerfile 监听 **8001**，compose 与 `RERANKER_URL` 用 **8011**。

症状：容器起来了，但映射端口没有服务，前端 502，reranker 健康检查一直失败。

修复：Dockerfile 统一改成 8010/8011，健康检查同步。

#### 坑 2：`COPY .env .env` 导致构建失败

后端 Dockerfile 里写了 `COPY .env .env`，但 `python-server/` 下没有 `.env`，构建直接失败；而且会把密钥打进镜像。

修复：删除该行；运行时由 compose 的 `env_file`/`environment` 注入。

#### 坑 3：前端是 npm workspace

`client` 没有独立 lock，`client/tsconfig.json` 又 `extends ../tsconfig.base.json`。

修复：Dockerfile 以仓库根为 context，复制：

```
package.json / package-lock.json
client/package.json
server/package.json
tsconfig.base.json
client/
```

再 `npm ci --workspace client --include-workspace-root`、`npm run build -w client`。

#### 坑 4：reranker 启动崩溃

```
ImportError: pyarrow requires NumPy 2.0 or newer, found 1.26.4
```

`FlagEmbedding` → `datasets` → `pyarrow`，而旧 `requirements.txt` pin 了 `numpy<2`。

修复：

- `numpy<2` → `numpy>=2,<3`；
- 更新注释，说明 pyarrow 的要求。

#### 坑 5：CUDA 版 torch 镜像太大

`pip install torch` 默认带 `nvidia-*` / CUDA 运行库，镜像 8–10G，本地构建还触发磁盘不足。

修复：Dockerfile 先装 CPU 版：

```dockerfile
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
```

镜像降到约 2G，reranker 实际内存不到 1G。

#### 坑 6：Basic Auth 与前端 `Authorization` 冲突

现象：浏览器输入账号密码后**反复弹登录框**，但 `curl -u` 能进。

原因：

```
浏览器 Basic Auth → Authorization: Basic ...
前端 fetch → Authorization: Bearer dev-key-alice  ← 覆盖
Caddy 看到 Bearer → 401 → 浏览器再弹框 → 死循环
```

修复：

- 前端改发 `X-API-Key: <key>`；
- 后端优先读 `X-API-Key`，兼容 Bearer；
- 两个鉴权层使用不同的头。

#### 坑 7：`_rate_limit_key` 手动调用 FastAPI dependency

改完 `X-API-Key` 后出现：

```
AttributeError: 'Header' object has no attribute 'strip'
```

原因：`get_current_user_id` 现在有两个 `Header` 参数，`_rate_limit_key` 按位置传参时字符串落到了 `x_api_key`，`authorization` 拿到的是 `Header` 默认对象。

修复：限流键直接解析请求头（`X-API-Key` / `Authorization`），不再手动调用 dependency。

#### 坑 8：8081 防火墙未放行

腾讯云防火墙只放了 22/80/443，浏览器访问 `IP:8081` 不通；配合代理时表现为 502。

修复：

- 最稳：直接走 `https://baby.da-dong.com`，Caddy 反代 127.0.0.1:8081；
- 临时调试才放行 8081，之后删掉。

#### 坑 9：Chroma 是空的

`/api/meta` 一开始：

```json
"rag_samples": null,
"rag_medical": null
```

应用只会建 collection，不会自动灌数据。

修复：

```bash
# 预览
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_balanced.py --dry-run

# 灌医疗数据（先 300/类，约 2100 条）
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_balanced.py --reset --per-category 300

# 灌 15 条 few-shot
docker compose -f docker-compose.server.yml --profile ingest run --rm ingest \
  python scripts/ingest_samples.py --reset
```

验证：

```json
"rag_samples": 15,
"rag_medical": 2100
```

> 两个脚本都用内容哈希 ID + upsert，重复执行不会重复；`--reset` 才会清空。

#### 坑 10：`cost_tracker` 是内存计数

- backend 重启 → 归零；
- 多实例 → 各算各的；
- 跨天 → 自动重置。

对 demo 够用；要让预算跨重启生效，需要落 SQLite/Redis。

#### 坑 11：Caddy `:80` 临时块

Caddyfile 里同时保留 `:80 { ... }` 和域名块时，会警告：

```
server is listening only on the HTTP port, so no automatic HTTPS will be applied
```

修复：删掉 `:80` 块，只保留域名块，Caddy 会自动做 80 → 443 跳转。

#### 坑 12：按真实 IP 限流

Caddy → nginx → backend 之后，backend 直接看到的 `request.client.host` 是 frontend 容器 IP，所有访客会共用一个限流桶。

修复：

- Caddy：

  ```caddy
  baby.da-dong.com {
      reverse_proxy 127.0.0.1:8081 {
          header_up X-Forwarded-For {remote_host}
      }
  }
  ```

- 后端 `_client_ip()` 取 `X-Forwarded-For` 的第一个地址。

#### 坑 13：单分支浅克隆导致 main 无法跟踪

现象：

```bash
git branch --set-upstream-to=origin/main main
# fatal: cannot set up tracking information;
#         starting point 'origin/main' is not a branch

git rev-parse --abbrev-ref main@{upstream}
# fatal: upstream branch 'refs/heads/main'
#         not stored as a remote-tracking branch
```

原因：服务器最初用 `git clone --depth 1 -b feat/eval-meta-endpoint` 克隆，
Git 的 `remote.origin.fetch` 只写了 feat 的 refspec：

```
+refs/heads/feat/eval-meta-endpoint:refs/remotes/origin/feat/eval-meta-endpoint
```

所以即使手动 `git fetch origin main:refs/remotes/origin/main` 能看到
`remotes/origin/main`，Git 也不认为它是“配置过的”远程跟踪分支，upstream 设不上。

修复：

```bash
git config --replace-all remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
git fetch origin
git branch --set-upstream-to=origin/main main
```

预防：

- 部署时如果可能切分支，用 `git clone --depth 1 --no-single-branch <repo>`；
- 或者明确 `git clone --depth 1 -b main <repo>`。

#### 最终验收

```bash
# 公开访问（无 Basic Auth）
curl -I https://baby.da-dong.com

# 集合
curl -s -H 'X-API-Key: dev-key-alice' \
  https://baby.da-dong.com/api/meta | python3 -m json.tool

# 成本
curl -s https://baby.da-dong.com/api/admin/cost | python3 -m json.tool
```

实测：

```
rag_samples: 15
rag_medical: 2100
一次问答约 9386 tokens ≈ 0.011 元
reranker 945 MiB / Ollama 1.39 GiB / 总内存 3.2 GiB used
```

#### 五条经验

1. **先统一端口和启动命令**，再构建；否则会浪费一轮构建时间。
2. **依赖冲突看 import 链**：`FlagEmbedding → datasets → pyarrow → numpy`。
3. **边缘鉴权和应用鉴权不要共用 `Authorization`**；拆成 Basic + `X-API-Key`。
4. **公开演示必须有预算 + 限流 + 独立 API key**；代码熔断只是兜底。
5. **Chroma 数据是运行时状态**：源文件可重灌，卷要备份，`down -v` 会清空。

---

## 9. 性能优化与评测闭环（2026-11-24 ~ 25）

### 9.1 优化结果

| 指标 | 优化前 | 优化后 |
|---|---|---|
| 精排（10 篇文档） | 54s | **32s**（当前可复现基线，见 9.8） |
| 单次问答（冷启动后） | 42s | 未单独复测（精排占主要耗时） |
| backend 构建 | 20+ 分钟 | **约 1 分钟** |
| backend 镜像 | GB 级（含 CUDA torch，未精确记录） | **1.08GB** |

### 9.2 定位过程

1. 实测单次问答 42s，与前端「逐字出现」的体感不符 → 拆阶段计时；
2. `rewrite 0.00s / intent 0.00s / retrieval 7.9s / rerank 54.5s`；
3. retrieval 的 7.9s 是冷启动：热身后 **0.11s**（Ollama 模型加载 + jieba 初始化）；
4. rerank 的 54s 来自 CPU 上跑 568M 参数的 cross-encoder；
5. 对比不同参数（2/4 线程、6/10 候选、300/800 字）找到性价比最高的组合。

### 9.3 最终配置

```yaml
# compose
OMP_NUM_THREADS=4        # 2 → 4，约 2 倍
RERANK_CANDIDATES=10     # 保持 10，降到 6 会让 hit@k 0.8 → 0.6
RERANK_MAX_CHARS=200     # 2026-11-30 起：真实文档 240–385 字，截断后 39s→19s，top3 不变
```

启动预热（`app/main.py` + `reranker/server.py`）把冷启动成本从第一个用户挪到启动时。

### 9.8 性能口径修正：14s 不可复现（2026-11-26）

**结论：简历/文档里「精排 54s → 14s」只对应早期某个未记录的依赖组合，当前环境无法复现。**
现在可复现的基线是 **54s → 32s**。

时间线：

1. 早期 `requirements.txt` 没锁 FlagEmbedding/torch 版本，靠 Docker 层缓存一直用旧版；
2. 11-24 重建触发 pip 重新解析，装到 FlagEmbedding 1.4.2 + transformers 5.24，
   导致 BGE 启动崩溃（缺 `modeling_attn_mask_utils`），静默降级到 LLM 排序；
3. 今天锁定 `FlagEmbedding==1.3.5` / `transformers==4.44.2` / `torch==2.5.1`，
   BGE 恢复，但 10 篇文档精排稳定在 **32s**；
4. 依次回退 FlagEmbedding、transformers、torch 均无改善，确认是 **4 核 Xeon E5 v4
   跑 568M cross-encoder 的硬件上限**（2.3～3.2s/篇）。

**教训**：依赖必须锁版本；性能数字要记录测试环境与版本，否则无法复现。

### 9.9 精排提速：文档截断 200 字（2026-11-30）

**背景**：复测时发现精排耗时和文档长度强相关，而不是之前认为的「固定在 32s」。

用真实候选（10 篇，240–385 字）测得：

| 截断 | 精排耗时 | 相对全量 |
|---|---|---|
| 不截断 | 38.9s | — |
| 300 字 | 31.2s | -20% |
| 250 字 | 24.6s | -37% |
| **200 字** | **18.5s** | **-52%** |
| 150 字 | 14.8s | -62%，top3 开始变化 |

原因：同一批文档会 padding 到最长那篇，cross-encoder 的 attention 随 token 数平方增长，
所以长度对耗时的影响远大于线性。之前「300/400/800 字耗时相同」的结论只在旧依赖组合下成立。

**决策**：`RERANK_MAX_CHARS=200`，服务端截断后再打分。

**质量验证（v3 回归，25 条）**：

| 指标 | run 21（不截断） | run 22（200 字） |
|---|---|---|
| correctness | 0.9825 | 0.9875 |
| faithfulness | 0.2441 | 0.2633 |
| context_recall | 0.3724 | 0.4227 |
| hit@k | 0.7647 | 0.7333 |
| mrr | 0.6520 | 0.6022 |

hit@k 下降 3pt 不是噪声：run 23 复跑结果完全一致（0.7333 / 0.6022），可复现。
逐条对比 trace 后定位到 **2 条题**（疝气、口腔溃疡）：
- 截断 200 字后 top1 分数分别降到 **0.034 / 0.092**，低于门控阈值 0.1，证据被清空；
- 逐字核对命中位置：疝气那条命中 `疝气@212`（被 200 字截断切掉，
  但文档本身是“婴儿加奶量”）；口腔溃疡那条命中 `口腔溃疡@64`（未受截断影响），
  分数 0.092 差 0.008 没过阈值；
- 共同根因是补库按 question 关键词匹配主题导致误选（喂养文档进了肠绞痛主题），
  不是截断；faithfulness 在 run 21 里本来就是 0.0；
- 所以指标从 0/NULL 的变化，实际是**不再把无关文档当依据**，属于门控生效，不是质量回退。

**决策：保留 200 字。** 退到 250 只会让这两条重新引用无关文档，faithfulness 回到 0；
真正要修的是这两个主题的覆盖（疝气、口腔溃疡语料少），不是放宽门控。

**结论：200 字是「耗时减半、排序基本不变」的拐点；150 字开始伤排序，不建议。**

### 9.4 评测方法与发现

用 evalflow 的 `EVAL_TARGET=babyai` 做 A/B：

| 组 | 配置 | correctness | hit@k |
|---|---|---|---|
| A | 6 候选 × 300 字 | 0.83 | 0.60 |
| B | 10 候选 × 800 字 | 0.92 | 0.80 |
| D | 10 候选 × 300 字 | 0.84 | 0.80 |
| 最终 | 10 候选 × 不截断 | 0.96 | 0.43 |

**重要结论：7 条样本不可信。** 同配置连跑两次，correctness 从 0.87 掉到 0.72，
单条样本的 LLM 随机性就能造成 0.15 的波动。

因此新建了 **47 条评测集**（`evalflow/datasets/babyai-eval-v4.json`）：
合并 v3 的 19 条 + test_questions 的 24 条 + 5 条库外题。

> 注意：新合并的 24 条把 `key_points`（评分标准短语）直接当成了
> `expected_output`，字面匹配类指标（recall / hit@k）会偏低，这是数据写法问题，
> 不代表检索质量。`answer_correctness` 由 judge 评定，更可信。

### 9.5 拒答修复（评测驱动）

47 条评测暴露出：

```
rejection = 0.4444   （9 条库外题只拒了 4 条）
```

拉 trace 发现两个问题：

1. 回答「先拒绝、再给实质答案」：换轮胎、股票开户、爬虫都给了步骤；
2. 内部标签泄漏：「这个问题属于 B 类」。

根因在 prompt：

```python
# 改前
"off_topic": "用两三句话简短、友好地直接回答"
BASE_PROMPT: "B 类｜与育儿无关的问题 —— 两三句话直接、友好地回答"
```

修改为「只说明范围，不回答内容」，并删除 prompt 里的 A/B 类标签。

复评结果（evalflow run 11 → run 12，同一份 47 条数据集）：

| 指标 | run 11（改前） | run 12（改后） |
|---|---|---|
| rejection | 0.4444 | **1.0** |
| answer_correctness | 0.9724 | 0.9579 |
| answer_relevance | 0.9618 | 0.9671 |
| hit@k | 0.4286 | 0.4286 |
| faithfulness | 0.39 | 0.3871 |

### 9.6 构建提速

两个独立问题：

1. **backend 装了用不到的 torch/transformers/ragas**（只被 `scripts/` 使用，
   而 `scripts/` 不进镜像）→ 拆成 `requirements/base.txt` + `eval.txt`；
2. **pip 的依赖解析慢**（纯 Python backtracking）→ 改用 `uv pip install`，
   加 BuildKit cache mount。

效果：下载量从 4GB+ 降到约 200MB，构建从 40 分钟降到 1 分钟。

### 9.7 新增坑

| 坑 | 现象 | 解法 |
|---|---|---|
| backend 重建后 502 | nginx 缓存旧 backend IP | `up -d --force-recreate frontend` |
| 改 compose env 不生效 | 只重建了「相关」服务 | 改哪个服务就重建哪个 |
| 冷启动慢 | 首个请求 13s，之后 8s | 启动预热 |
| 线程数不生效 | `OMP_NUM_THREADS` 改了没用 | 确认 `torch.get_num_threads()` |
| 截断不省时间 | 300/400/800 字耗时相同 | 模型内部固定 512 token |

---

## 10. 盲测：答案质量与 RAG 覆盖（2026-11-26 ~ 27）

### 10.1 为什么做

47 条 v4 里有 24 条来自 `test_questions.json`，而这 24 条也被用来做检索参数对比
（α 扫描选 RRF）。**调参题不能证明泛化**。因此另建 27 条盲测集
（`evalflow/datasets/baby-blind-v1.json`），避开这 24 条与 v3 的 19 条。

### 10.2 结果（run 17）

| 指标 | 值 |
|---|---|
| correctness | **0.975** |
| answer_relevance | 0.973 |
| rejection | **1.0**（5 条库外题全部拒答） |
| hit@k | 0.524 |
| context_precision | 0.181 |
| faithfulness | **0.160** |

分桶正确率：耳鼻喉/眼科/骨科/外科/日常护理 1.0，喂养/发育 0.975，疾病 0.988，皮肤 0.7。

### 10.3 结论：检索没有支撑答案

拉 trace 看低 faithfulness 样本，检索到的都是「同科室泛化文章」：

| 问题 | 检索到的内容 |
|---|---|
| 猩红热怎么传播 | 乙肝疫苗/抗体 |
| 水痘隔离多久 | 水痘疫苗要不要打 |
| 麦粒肿能挤吗 | 小儿外眼病 |
| 地图舌 | 舌苔/积食 |

`context_len` 有 1000～2600 字，说明**不是没检索，是检索偏了**。
答案 correctness 0.975 主要来自 DeepSeek 自身知识，不是知识库。

### 10.4 定位：不是融合算法，是知识库没这条

查索引发现这些主题在 `rag_medical` 里几乎是 0 条：

| 主题 | 补库前条数 |
|---|---|
| 猩红热 | 0 |
| 麦粒肿 | 0 |
| 地图舌 | 1 |
| 分离焦虑 | 0～1 |

`ingest_balanced.py` 按意图每类只取 600 条，长尾主题被抽样漏掉。
所以 RRF 把候选排得再好，候选里根本没有正确文档——**问题在覆盖，不在融合**。

### 10.5 定向补库（2026-11-26）

新增 `scripts/ingest_topics.py`：不按意图均衡，按主题关键词从原始 CSV 精确捞取。

- 默认 16 个主题（猩红热、麦粒肿、O 型腿、地图舌、鼻出血、水痘、中耳炎、腺样体等），
  每主题上限 100 条，支持 `--topics` / `--per-topic` / `--dry-run`；
- 文档 ID 与 `ingest_balanced.py` 一致（`department|title|question` 的 SHA1 前 16 位），
  重复执行是 upsert 覆盖，不会产生重复文档；
- 结果：**2100 → 2608**（新增 508 条）。

覆盖变化：猩红热 14、麦粒肿 19、O 型腿 25、地图舌 5、鼻出血 12、分离焦虑 1。
补库后人工抽查：猩红热 / 麦粒肿 / 地图舌 的 top5 都能命中对应文档。

### 10.6 结果：五轮数字

| 指标 | run 17<br>v1 基线（27） | run 18<br>v1 回归（27） | run 19<br>v2 补库前（25） | run 20<br>v2 补库后（25） | run 21<br>v3 盲测（25） |
|---|---|---|---|---|---|
| correctness | 0.975 | 0.975 | 0.925 | 0.995 | 0.9825 |
| answer_relevance | 0.973 | 0.975 | 0.910 | 0.9725 | 0.960 |
| faithfulness | **0.160** | **0.369** | 0.291 | **0.350** | **0.244** |
| context_precision | 0.181 | 0.460 | 0.447 | 0.488 | 0.297 |
| context_recall | 0.334 | 0.651 | 0.563 | **0.757** | 0.372 |
| hit@k | 0.524 | 0.667 | 0.875 | 0.941 | 0.765 |
| mrr | 0.385 | 0.587 | 0.731 | 0.838 | 0.652 |
| recall | 0.262 | 0.357 | 0.396 | 0.500 | 0.353 |
| rejection | 1.0 | 1.0 | 1.0 | 1.0 | 1.0 |

**口径必须分开**：

- **run 18 / 20 是回归**：题目参与过补库决策，数字只说明「修的东西没修坏」；
- **run 19 是 v2 第一轮**：新题但主题方向受 v1 诊断影响，算半干净；
- **run 21 才是干净盲测**：v3 的 20 个主题（肺炎、疝气、便秘、隐睾、尿路感染、
  异物卡喉、中暑、乳牙外伤、母乳储存、断奶、遗尿、生长痛、内八字、斜颈等）
  没有出现在任何一轮补库词表里；
- 条数不同（27 / 25），跨 run 只比趋势，不比绝对值。

### 10.7 结论：补库有效，但收益不泛化

1. **定向补库对已知缺口有效**：v1 同批 0.16 → 0.37，v2 0.29 → 0.35；
   context_recall 从 0.56 → 0.76，说明「要点出现率」确实提高了。
2. **症状词进正文解决了「症状式提问 vs 病名文档」的错位**：
   问「高烧+眼睛红+草莓舌是什么病」，补丁前 top5 全是猩红热/胃火，
   补丁后 5/5 命中川崎病文档（第一是《疑似川崎病怎么办》）。
   做法是在灌库时给病名条目补一行【常见表现】，查询链路零改动。
3. **但收益不能迁移到没补过的主题**：v3 faithfulness 0.244、context_recall 0.372、
   hit@k 0.765，比 v2 回归（0.35 / 0.76 / 0.94）明显回退。
4. **根因是索引规模**：原始语料 **101,602 条**，索引只有 **3,004 条（约 3%）**。
   按主题补库是打补丁，补 13 个主题就会冒出 20 个新主题。
5. **生成能力不是瓶颈**：v3 correctness 0.9825、库外题拒答 1.0，
   说明模型答题和拒答都可靠，短板在「检索能不能给出依据」。

### 10.8 面试口径

> 「27 条盲测 correctness 0.975，但 faithfulness 只有 0.16。
> 查索引发现猩红热、麦粒肿这些主题在库里 0～1 条——不是融合算法的问题，是覆盖问题。
> 定向补库 2100 → 2608，同批回归 faithfulness 0.16 → 0.37。
> 为了验证泛化，又建了 25 条没补过的主题：correctness 0.983、拒答 1.0，
> 但 faithfulness 掉回 0.24、context_recall 0.37——说明按主题补库不可泛化。
> 根因是语料 10 万条、索引只进了 3%。所以停在这里，下一步是全量索引，
> 而不是继续按题打补丁。」

### 10.9 冻结决定（2026-11-27）

原冻结线要求 faithfulness ≥ 0.50、context_recall ≥ 0.70；v3 未达标
（0.244 / 0.372），但**决定冻结**，理由：

- 继续按 v3 失分补库，v3 就变成回归，又要造 v4，循环没有终点；
- 剩余问题不是「再补 20 个主题」能解决的，而是索引规模（3% 覆盖率）；
- 全量索引 10 万条是另一个量级的工程（CPU embedding 约十几小时），
  不属于「作品集闭环」，写成后续计划更合适。

**后续计划（不在本轮做）**：
1. 全量索引 101,602 条（分批、可断点续跑）；
2. 评估分块粒度与 800 字截断对 context_recall 的影响；
3. 生成侧收紧「无依据不补充」的口径，再看 faithfulness。

---

