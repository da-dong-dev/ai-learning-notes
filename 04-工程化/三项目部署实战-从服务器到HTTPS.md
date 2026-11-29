# 三项目部署实战：从一台香港服务器到 HTTPS

> 📅 实战日期：2026-11-18
> 🔗 关联面试题：工程化 4.15（Docker/K8s 部署）、4.11（高可用/多实例/负载均衡）、4.4（熔断与备用模型）、5.3（成本控制）
> 🎯 目标：把 **evalflow / baby-ai / ecom-agent** 部署到一台 4C8G 香港轻量服务器，统一域名 + HTTPS，做到「能演示、能运维、能讲清楚」。
> 🎯 前置：读过 [Docker基础](./Docker基础.md)；不需要会 K8s。
> 📎 本次实际执行的命令与逐条解释：[部署命令实录-evalflow上线](./部署命令实录-evalflow上线.md)。
> 📊 全局进度：[部署进度看板](./部署进度看板.md)。

---

## 0. 一句话总览

> 部署不是「把代码扔到服务器上跑起来」，而是把**本地能跑**变成**别人随时能访问、挂了能发现、改了能上线**。

三个项目共用一台机器：

| 项目 | 角色 | 技术栈 |
|---|---|---|
| evalflow | 评测平台 | React + FastAPI + Chroma + Redis + Celery |
| baby-ai | 育儿 RAG 助手 | React + FastAPI + Chroma + Ollama + BGE reranker |
| ecom-agent | 电商售后 Agent | React + FastAPI + SQLite + Chroma + Ollama |

---

## 1. 先建立心智模型

### 1.1 部署到底在做什么

本地开发时：`npm run dev` + `uvicorn`，服务只活在你电脑上。

部署要做四件事：

1. **打包**：把代码 + 依赖 + 运行环境封成镜像（Docker）；
2. **编排**：把多个服务（前端/后端/数据库/队列）按依赖启动（Compose）；
3. **暴露**：让公网能访问，并且只暴露该暴露的（反向代理 + 防火墙）；
4. **运维**：知道它活没活、挂了怎么办、怎么更新（健康检查 + 日志 + 监控）。

> **前端视角**：Docker 镜像 ≈ 一个自带 node_modules 和 Node 版本的 `dist`；Compose ≈ 一份写死的启动脚本；Caddy ≈ 前端的路由 + HTTPS 网关；健康检查 ≈ 定时 `fetch('/health')`。

### 1.2 名词地图

| 名词 | 白话解释 | 前端类比 |
|---|---|---|
| **云服务器 / 轻量应用服务器** | 一台远程 Linux 电脑，按月租 | 一台永远开着的 CI 机器 |
| **公网 IP** | 别人能找到这台机器的地址 | 部署后的域名背后的 IP |
| **NAT** | 公网 IP 映射到内网 IP，网卡上只有内网地址 | 家里的路由器端口映射 |
| **防火墙 / 安全组** | 控制哪些端口能从公网进来 | 只允许 80/443 的 ingress |
| **镜像（Image）** | 只读模板：代码 + 依赖 + 启动命令 | 打包好的 `dist` + `Dockerfile` |
| **容器（Container）** | 镜像跑起来的实例 | 一个运行中的进程 |
| **卷（Volume）** | 容器删了数据还在的目录 | localStorage（但更可靠） |
| **网络（Network）** | 容器之间用服务名互相访问 | 内网 DNS |
| **Dockerfile** | 怎么构建镜像的说明书 | 一份 `build` 脚本 |
| **docker compose** | 多个容器的启动编排 | 一份 `concurrently` 启动配置 |
| **反向代理** | 对外统一入口，按域名/路径转发到内部服务 | 前端的 router + devServer proxy |
| **HTTPS / TLS** | 加密 + 身份验证 | 浏览器要求的安全上下文 |
| **SSE** | 服务器单向持续推流 | `EventSource` / 流式 fetch |
| **swap** | 内存不够时借用的磁盘空间 | 内存的「降级缓存」，慢但能防崩 |
| **OOM** | 内存耗尽，进程被系统杀掉 | 浏览器标签页崩了 |

---

## 2. 目标架构

```
                     用户浏览器
                         │
          ┌──────────────┼──────────────┐
          │              │              │
 https://eval.xxx.com  https://baby.xxx.com  https://ecom.xxx.com
          │              │              │
          └──────────────┼──────────────┘
                         ▼
                 Caddy（80/443，自动 HTTPS）
                         │
        ┌────────────────┼────────────────┐
        ▼                ▼                ▼
 127.0.0.1:8080   127.0.0.1:8081   127.0.0.1:8082
 evalflow 前端     baby-ai 前端      ecom-agent 前端
   (nginx)           (nginx)           (nginx)
        │                │                │
        ▼                ▼                ▼
 evalflow backend   baby-ai backend   ecom backend
        │                │                │
        ├─ chroma        ├─ chroma        ├─ chroma
        ├─ redis         ├─ reranker      └─ sqlite
        └─ celery worker └────────────┐
                                      │
                              ┌───────┴────────┐
                              │  ai-net 网络   │
                              │ ollama:11434   │
                              │   bge-m3       │
                              └────────────────┘
```

### 2.1 一次请求怎么走

以 `https://baby.xxx.com` 问一个问题为例：

1. DNS 把域名解析到服务器公网 IP；
2. Caddy 收到 443 请求，自动用证书解密；
3. Caddy 按域名转发到 `127.0.0.1:8081`（baby-ai 的 nginx）；
4. nginx 返回前端静态文件；前端的 `/api/chat` 再被 nginx 反代到 `backend:8010`；
5. backend 调 Chroma 检索、调 reranker 精排、调 Ollama 生成 embedding、调 DeepSeek 生成回答；
6. 回答以 SSE 流式返回，nginx 必须关掉缓冲，否则会「憋住」；
7. 引用面板拿到检索片段，渲染在右侧。

### 2.2 为什么共享一个 Ollama

三个项目都要 `bge-m3`：

- 各起一份：每份模型 + 运行时约 **1.5–2.5G**，三份就是 5–7G；
- 共享一份：约 **2G**，而且 embedding 结果一致。

做法：单独一个 `infra` compose 起 Ollama，创建外部网络 `ai-net`，其他项目加入这个网络，用 `http://ollama:11434` 访问。

### 2.3 资源账本（4C8G / 120G）

| 服务 | 内存（估算） | 说明 |
|---|---|---|
| 系统 + Docker | 0.8–1.2G | 固定开销 |
| Ollama + bge-m3 | 1.5–2.5G | 共享一份 |
| evalflow（backend/chroma/redis/worker/frontend） | 1.0–1.8G | worker 评测时更高 |
| baby-ai（backend/chroma/reranker/frontend） | 3.5–6G | reranker 是大头 |
| ecom-agent（backend/chroma/frontend） | 0.5–1G | 最轻 |
| **合计** | **7.3–12.5G** | 8G 压线，必须加 swap + 限制 |

结论：

- 8G 能跑，但要 **6G swap + `mem_limit` + 错峰**；
- 如果 baby-ai 的 rerank 也走外部 API，内存能降到 4–5G，8G 很舒服；
- 频繁 swap 就升级 4C16G，不要靠加 swap 硬撑。

磁盘：镜像 + 模型 + 数据约 25–30G，120G 够用；记得定期 `docker system prune`。

---

## 3. 阶段 0：服务器初始化

### 3.1 买什么

推荐：**腾讯云/阿里云 香港轻量，4核8G，100G+ SSD，30Mbps+**。

为什么香港而不是北京：

| 维度 | 北京 | 香港 |
|---|---|---|
| 大陆延迟 | 10–30ms | 30–80ms |
| 域名 80/443 | **必须 ICP 备案**（1–3 周） | 免备案 |
| 带宽 | 通常 3–5Mbps | 30–200Mbps 峰值 |
| 访问海外 API | 多数不通 | 可直接访问 |

作品集优先「快速上线 + 免备案」→ 香港。

### 3.2 第一次登录

- 用户是 **`ubuntu`**，不是 root；
- root 默认禁止直接 SSH；
- 忘记密码就在控制台 **重置密码**；
- 连不上时用控制台的 **TAT 免密连接**，它走腾讯云内部通道，不依赖 22 端口。

```bash
ssh ubuntu@<公网IP>
```

### 3.3 防火墙

腾讯云轻量：实例 → **防火墙**（不是 CVM 的安全组，也不是「防火墙模板」）。

需要的入站规则：

| 应用 | 协议 | 端口 | 来源 |
|---|---|---|---|
| SSH | TCP | 22 | 0.0.0.0/0 |
| HTTP | TCP | 80 | 0.0.0.0/0 |
| HTTPS | TCP | 443 | 0.0.0.0/0 |

> 踩坑：如果在「防火墙模板」页面加规则，但没应用到实例，等于没加。要确认规则出现在**这台实例**的防火墙列表里。

### 3.4 初始化脚本

```bash
sudo timedatectl set-timezone Asia/Shanghai
sudo apt update && sudo apt upgrade -y

# 4G swap（系统自带 2G /swap.img，总计约 6G）
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=20' | sudo tee -a /etc/sysctl.conf
sudo sysctl -p

# Docker + 基础工具
sudo apt install -y docker.io docker-compose-v2 git curl tmux
sudo systemctl enable --now docker
sudo usermod -aG docker ubuntu

# 验证
swapon --show
free -h
docker --version
docker compose version
```

> `apt upgrade` 可能弹键盘布局/服务重启的 debconf 窗口：键盘选 `English (US)`，服务重启选 `Yes`。

### 3.5 验收

```bash
free -h          # Swap 约 6G
df -h            # / 剩余 > 80G
docker --version
docker compose version
docker ps        # 不报 permission denied
```

### 3.6 本阶段踩过的坑

| 现象 | 原因 | 解决 |
|---|---|---|
| `ping` 全丢包、22/80 全超时 | 第一个公网 IP `43.161.217.x` 对大陆整体不可达 | 换 IP 到 `43.161.250.x` 后恢复 |
| 香港探针显示 22 开放，本机连不上 | Mac 开着 Clash Verge，代理不转发 22 | 退出代理，或给服务器 IP 加 `DIRECT` 规则 |
| 控制台放行了，还是不通 | 改的是防火墙模板，没应用到实例 | 在实例的防火墙页确认/一键放通 |
| SSH 过一会就 `Broken pipe` | 跨境线路空闲回收/丢包 | `ServerAliveInterval 30` + 用 tmux |
| `apt install` 后 Docker 还是没有 | 升级/安装被断线打断 | 重新执行安装并验证 |

**判断 IP 是否被墙**：用 itdog / chinaz 多节点 ping。大陆全红、港澳台绿 = IP 问题，不是你或服务器的问题。

---

## 4. 阶段 1：共享 Ollama + bge-m3

### 4.1 目录

```
/opt/apps/
├── infra/          # 共享基础设施
├── evalflow/
├── baby-ai/
└── ecom-agent/
```

### 4.2 infra compose

`/opt/apps/infra/docker-compose.yml`：

```yaml
services:
  ollama:
    image: ollama/ollama:latest
    container_name: ai-ollama
    restart: unless-stopped
    volumes:
      - ollama_data:/root/.ollama
    ports:
      - "127.0.0.1:11434:11434"   # 只绑本机，不暴露公网
    networks:
      - ai-net

volumes:
  ollama_data:

networks:
  ai-net:
    name: ai-net
```

### 4.3 启动并拉模型

```bash
cd /opt/apps/infra
docker compose up -d
docker compose exec ollama ollama pull bge-m3
docker compose exec ollama ollama list
curl -s http://127.0.0.1:11434/api/tags | head -c 300
```

### 4.4 为什么只绑 127.0.0.1

Ollama 没有任何鉴权。暴露到公网等于把算力免费送人，还可能被拿来跑别的模型。其他容器通过 `ai-net` 内部访问即可。

### 4.5 验收

```bash
docker network ls | grep ai-net
curl -s http://127.0.0.1:11434/api/embed \
  -d '{"model":"bge-m3","input":"你好"}' | head -c 200
```

> 注意：Ollama 新接口是 `/api/embed`，旧接口 `/api/embeddings` 仍可用但已不推荐。evalflow 目前用的是旧接口，能跑就暂时不改。

---

## 5. 阶段 2：evalflow 上线

> 详细流程、命令与踩坑已拆到独立文档：**[evalflow 部署实录](./部署-evalflow.md)**。
> 逐条命令解释见 **[evalflow 命令实录](./部署命令实录-evalflow上线.md)**。

要点：

- compose 最完整，先跑通「构建 → 网络 → 数据库 → 异步任务 → 外部 API」；
- 共享 Ollama + 独立 Chroma + Redis + Celery；
- 前端映射 8080，Caddy 反代 `eval.da-dong.com`；
- `env_file`、`!override`、健康检查 IPv6、nginx 缓存上游 IP 等细节见独立文档。

---

## 6. 阶段 3：Caddy + 域名 + HTTPS

### 6.1 为什么不用裸 IP + 端口

- `http://43.x.x.x:8080` 不像作品集；
- 浏览器很多能力要求 HTTPS（剪贴板、麦克风、Service Worker）；
- 一个域名 + 三个子域，比记三个端口清楚。

### 6.2 域名

1. 买 `.com` 或 `.cn`（一年几十块）；
2. DNS 加三条 A 记录：

```
eval  → 43.x.x.x
baby  → 43.x.x.x
ecom  → 43.x.x.x
```

香港服务器**不需要备案**；大陆服务器需要 ICP 备案。

### 6.3 安装 Caddy

用官方源：

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

### 6.4 Caddyfile

`/etc/caddy/Caddyfile`：

```caddy
eval.example.com {
    reverse_proxy 127.0.0.1:8080
}

baby.example.com {
    reverse_proxy 127.0.0.1:8081
}

ecom.example.com {
    reverse_proxy 127.0.0.1:8082
}
```

```bash
sudo systemctl reload caddy
sudo journalctl -u caddy -f
```

Caddy 会自动：

- 申请 Let's Encrypt 证书；
- 80 → 443 跳转；
- 到期自动续期。

前提：**80 和 443 都要能从公网访问**（防火墙放行，DNS 已生效）。

### 6.5 验收

```bash
curl -I https://eval.example.com
curl -I http://eval.example.com   # 应 308 跳转到 https
```

### 6.6 常见问题

| 现象 | 原因 |
|---|---|
| 证书申请失败 | 80/443 没放行，或 DNS 没生效 |
| 502 | 后端端口不对/服务没起 |
| 一直 404 | 子域没配，或 Caddyfile 没 reload |
| Cloudflare 橙云导致验证失败 | 先把 DNS 设为灰云（DNS only），证书签好后再开代理 |

---

## 7. 阶段 4：baby-ai 上线

> 详细流程、13 个坑与实测数据：**[baby-ai 部署实录](./部署-baby-ai.md)**。

要点：

- 补前端 Dockerfile + nginx（SPA、`/api` 反代、SSE 关缓冲）；
- 统一端口 8010 / 8011；
- reranker 需要 `numpy>=2` + CPU 版 torch；
- Chroma 需灌 `rag_medical` / `rag_samples`；
- 应用鉴权用 `X-API-Key`，避免和边缘 Basic Auth 抢 `Authorization`；
- 公开演示靠每日预算 + 按真实 IP 限流兜底。

---

## 8. 阶段 5：ecom-agent 上线

> 详细计划：**[ecom-agent 部署实录](./部署-ecom-agent.md)**。

要点：

- 后端 FastAPI + SQLite + Chroma + 共享 Ollama；
- 前端 Vite + nginx；
- 目标 `ecom.da-dong.com`；
- 已部署：`https://ecom.da-dong.com`（订单 1001 物流 + 订单 1002 退款验收通过）。

---

## 9. 阶段 6：运维与证据

### 9.1 资源限制与日志

每个服务加：

```yaml
    mem_limit: 4g
    cpus: "2.0"
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
```

防止一个服务 OOM 拖垮整机，也防止日志写满磁盘。

### 9.2 健康检查与重启

```yaml
    healthcheck:
      test: ["CMD", "curl", "-f", "http://127.0.0.1:8000/health"]
      interval: 30s
      timeout: 5s
      retries: 3
    restart: unless-stopped
```

> 用 `127.0.0.1` 而不是 `localhost`：Alpine 容器里 `localhost` 可能先解析到 IPv6 `::1`，而服务只监听 IPv4，健康检查会误报 `unhealthy`。

### 9.3 备份

```bash
# SQLite
docker compose exec backend sh -c 'sqlite3 /app/data/app.db ".backup /app/data/backup.db"'

# 卷
docker run --rm -v evalflow_sqlite_data:/data -v $(pwd):/backup \
  alpine tar czf /backup/evalflow-data-$(date +%F).tgz -C /data .
```

建议每天 cron 一次，保留 7 天。

### 9.4 监控

最低配：Uptime Kuma（Docker 起一个），监控三个 URL 的 200 和响应时间。

进阶：Prometheus + Grafana + cAdvisor，看 CPU/内存/磁盘/容器状态；应用侧暴露 `/metrics`。

### 9.5 更新流程

```bash
cd /opt/apps/evalflow
git pull
docker compose up -d --build
docker image prune -f
```

面试时能讲「push 到 main → CI 构建 → 服务器拉取」，比手工 `git pull` 值钱。可以照 evalflow 的 `.github/workflows/ci.yml` 补 CD。

### 9.6 压测与故障演练

```bash
# 压测（k6）
k6 run --vus 20 --duration 30s script.js

# 故障演练
docker kill evalflow-backend-1      # 看是否自动恢复
docker compose stop worker          # 看评测任务是否排队
# 把 API Key 改错，看错误是否友好、是否泄露
# 断网/改 DNS，看前端兜底
```

记录：P95、错误率、内存峰值、恢复时间。

### 9.7 产出文档

在项目里建 `docs/reports/deployment.md`：

- 架构图；
- 每台机器的配置与端口；
- 部署步骤；
- 压测结果；
- 故障演练记录；
- 已知限制（单机、无高可用、演示环境）。

**数字必须有出处**，这份文档就是简历数字的来源。

---

## 10. 排障手册

| 现象 | 优先怀疑 | 怎么查 |
|---|---|---|
| SSH/HTTP 全超时 | 公网 IP 对大陆不可达 | itdog/chinaz 多节点 ping；换 IP |
| 香港探针通、本机不通 | 本机代理/VPN | 退出 Clash；`scutil --proxy`；手机热点 |
| 控制台放行但仍不通 | 防火墙模板没应用到实例 | 实例防火墙页确认；一键放通 |
| 80 timeout vs refused | timeout=包被丢；refused=到了但没服务 | 先分清网络层还是应用层 |
| 502 Bad Gateway | 后端没起/端口错 | `docker compose ps` + `logs` |
| SSE 一次性吐出 | nginx 缓冲 | `proxy_buffering off` |
| 容器反复重启 | 依赖未 ready / 配置错 | `docker compose logs -f` |
| OOM / 容器被杀 | 内存超限 | `dmesg -T | grep -i oom`；`docker stats` |
| 磁盘满 | 镜像/日志/缓存 | `df -h`；`docker system df` |
| 证书申请失败 | 80/443 未放行 / DNS 未生效 | `dig`；`journalctl -u caddy` |
| `permission denied` 连 Docker | 用户不在 docker 组 | `newgrp docker` 或重新登录 |
| apt 被锁 | unattended-upgrades | `ps aux | grep apt`；等或停服务 |
| `git branch --set-upstream-to=origin/main` 报 `not a branch` | 单分支浅克隆的 fetch refspec 只包含 feat | `git config --replace-all remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"`，再 `git fetch origin` |

---

## 11. 面试怎么讲

### 11.1 用 STAR 讲部署

- **S（背景）**：三个 AI 项目只能本地跑，需要一个可访问的演示环境；
- **T（任务）**：一台 4C8G 香港服务器，三个项目 + 共享 embedding + HTTPS；
- **A（行动）**：
  - Docker Compose 编排，共享 Ollama 省内存；
  - Caddy 统一入口，自动 HTTPS；
  - nginx 反代 + SSE 关闭缓冲；
  - 资源限制、健康检查、日志轮转、备份；
  - 压测和故障演练；
- **R（结果）**：三个 URL 可访问；P95 xx ms；50 并发错误率 x%；OOM 恢复时间 x 秒。

### 11.2 会被追问什么

| 问题 | 回答要点 |
|---|---|
| 为什么用 Docker？ | 环境一致、依赖隔离、可复现、易回滚 |
| 为什么共享 Ollama？ | 内存账：三份 6G vs 一份 2G；embedding 一致 |
| 为什么用 Caddy 不用 Nginx？ | 自动 HTTPS/续期，配置少；Nginx 也能做，但要 certbot |
| HTTPS 证书怎么来的？ | Let's Encrypt + ACME HTTP-01；Caddy 自动申请续期 |
| SSE 为什么要关缓冲？ | 代理默认攒批，流式会变成一次性 |
| 内存不够怎么办？ | 先量化（docker stats）→ 共享服务 → 外部 API → 加 swap → 升配 |
| 单机挂了怎么办？ | 演示环境单点；生产要多实例 + 负载均衡 + 健康检查 |
| 怎么回滚？ | 镜像打 tag，`docker compose up -d` 指定旧 tag；数据库迁移要可逆 |
| 密钥怎么管？ | `.env` 不进 git；服务器文件权限 600；日志脱敏；定期轮换 |

### 11.3 不要说的话

- 「高可用」「千万级流量」「K8s 集群」——没做就别写；
- 「自动扩缩容」——单机没有；
- 「生产级」——这是演示环境，说清楚边界反而加分。

---

## 12. 命令速查

### Docker / Compose

```bash
docker compose up -d --build      # 构建并后台启动
docker compose ps                 # 状态
docker compose logs -f backend    # 跟踪日志
docker compose exec backend sh    # 进容器
docker stats --no-stream          # 资源占用
docker compose down               # 停止（保留卷）
docker compose down -v            # 停止并删卷（危险）
docker system df                  # 磁盘占用
docker system prune -af           # 清理无用镜像/缓存
docker network ls                 # 网络
docker volume ls                  # 卷
```

### 系统

```bash
free -h                           # 内存/swap
df -h                             # 磁盘
ss -lntp                          # 监听端口
systemctl status docker           # 服务状态
journalctl -u caddy -f            # Caddy 日志
dmesg -T | grep -i oom            # OOM 记录
```

### 网络排查

```bash
ping -c 5 <IP>
nc -vz -G 5 <IP> 22
traceroute -n <IP>
mtr -n <IP>
dig +short <域名>
curl -I https://<域名>
```

---

## 13. 术语表（补充）

| 术语 | 一句话 |
|---|---|
| **ACME** | 自动签发证书的协议，Let's Encrypt 用它 |
| **反向代理** | 对外一个入口，对内按域名/路径转发 |
| **正向代理** | 客户端侧的代理（Clash/VPN 属于这类） |
| **NAT** | 公网 IP 与内网 IP 的映射 |
| **SSE** | Server-Sent Events，服务器持续单向推送 |
| **CORS** | 浏览器跨域限制；前后端同域反代可绕过 |
| **OOM Killer** | 内存耗尽时 Linux 杀进程的机制 |
| **swappiness** | 内核多积极地把内存换到 swap（0–100） |
| **健康检查** | 定期探测服务是否可用，失败则重启/告警 |
| **幂等** | 同一操作执行多次，结果一致 |
| **蓝绿/滚动发布** | 两种不停机更新策略；单机演示用不到，但面试会问 |

---

## 14. 下一步清单

- [ ] 三个项目 Docker 化并跑通
- [ ] Caddy + 域名 + HTTPS
- [ ] 资源限制 + 日志轮转
- [ ] 备份脚本 + cron
- [ ] Uptime Kuma 监控
- [ ] k6 压测，记录 P95/错误率
- [ ] 故障演练（kill 容器、错 key、断网）
- [ ] 写 `docs/reports/deployment.md`
- [ ] 简历补一条「容器化部署 + HTTPS + 监控」，数字来自实测
