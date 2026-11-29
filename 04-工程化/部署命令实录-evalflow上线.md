# 部署命令实录：evalflow 从 0 到 HTTPS

> 📅 实录日期：2026-11-18 ~ 2026-11-19
> 🖥️ 环境：腾讯云轻量（中国香港）· 4 核 8G · 120G SSD · Ubuntu 24.04
> 🎯 目标：把 evalflow 部署到 `https://eval.da-dong.com`，并跑通真实评测
> 📌 约定：
>
> - `[本机]` = 你的 Mac；`[服务器]` = SSH 进去后的 Ubuntu；`[控制台]` = 腾讯云网页控制台
> - 密钥统一写成 `<你的key>`，不要把自己真实的 key 写进文档或提交到 git

---

## 0. 先看结论

| 项 | 结果 |
|---|---|
| 公网访问 | `https://eval.da-dong.com` |
| HTTPS | Caddy 自动申请 Let's Encrypt 证书 |
| 评测链路 | 前端 → backend → Redis → worker → Chroma + Ollama + DeepSeek |
| 首次评测 | 7 条样本，27 秒，`status=done` |

---

## 1. 连接服务器

### SSH 登录

```bash
[本机] ssh ubuntu@43.161.250.121
```

**含义**：

- `ssh` = 加密远程登录；
- `ubuntu` = Ubuntu 镜像的默认用户（**不是 root**）；
- `@` 后面是公网 IP。

**为什么**：轻量服务器默认只允许 `ubuntu` 登录，root 直接 SSH 被禁用。

### 首次连接的指纹确认

```text
The authenticity of host '...' can't be established.
ED25519 key fingerprint is SHA256:...
Are you sure you want to continue connecting (yes/no)?
```

输入 `yes`。这是 SSH 第一次见到这台服务器的公钥，确认后写入 `~/.ssh/known_hosts`。

### 测试端口通不通

```bash
[本机] nc -vz -G 5 43.161.250.121 22
[本机] nc -vz -G 5 43.161.250.121 443
```

| 参数 | 含义 |
|---|---|
| `-v` | 输出详细信息 |
| `-z` | 只探测端口，不发送数据 |
| `-G 5` | 连接超时 5 秒（macOS 的 nc 用 `-G`，Linux 用 `-w`） |

**结果怎么读**：

| 输出 | 含义 |
|---|---|
| `succeeded` | 端口开放且有服务 |
| `Connection refused` | 包到了服务器，但端口没程序监听 |
| `Operation timed out` | 包被防火墙/线路丢弃 |

### 排查“为什么连不上”

```bash
[本机] ping -c 5 43.161.250.121
[本机] traceroute -n 43.161.250.121
[本机] ps aux | grep -iE 'clash|mihomo|v2ray|xray' | grep -v grep
[本机] scutil --proxy
[本机] curl -s https://ifconfig.me; echo
```

| 命令 | 作用 |
|---|---|
| `ping` | 测 ICMP 连通性；很多云服务器默认屏蔽 ICMP，**不通不代表服务器坏** |
| `traceroute` | 看包在哪一跳断掉 |
| `ps aux \| grep ...` | 看有没有代理软件在跑 |
| `scutil --proxy` | 看 macOS 系统代理设置 |
| `curl ifconfig.me` | 看当前公网出口 IP |

**本次踩的坑**：

- Mac 上的 Clash Verge 拦截了 22 端口 → 退出代理后恢复；
- 第一个公网 IP 对大陆整体不可达 → 换 IP 到 `43.161.250.121` 后恢复。

### 用多节点 ping 判断 IP 是否被墙

```text
[浏览器] https://ping.chinaz.com/43.161.250.121
[浏览器] https://www.itdog.cn/ping/43.161.250.121
```

大陆节点全红、港澳台绿 = IP 被墙/不可达，不是你的网络问题。

---

## 2. 系统初始化

### 看资源

```bash
[服务器] whoami
[服务器] free -h
[服务器] df -h
[服务器] swapon --show
```

| 命令 | 作用 |
|---|---|
| `whoami` | 当前用户 |
| `free -h` | 内存 + swap，`-h` 人类可读 |
| `df -h` | 磁盘使用率 |
| `swapon --show` | 当前启用的 swap 文件/分区 |

### 时区

```bash
[服务器] sudo timedatectl set-timezone Asia/Shanghai
```

**为什么**：日志、定时任务、证书时间都依赖时区；用上海时间方便和本地对照。

### 更新系统

```bash
[服务器] sudo apt update
[服务器] sudo apt upgrade -y
```

- `apt update`：刷新软件包索引（不升级）；
- `apt upgrade -y`：升级已安装的包，`-y` 自动确认。

> 可能弹 debconf 键盘布局窗口：选 `English (US)`。

### 加 swap

```bash
[服务器] sudo fallocate -l 4G /swapfile
[服务器] sudo chmod 600 /swapfile
[服务器] sudo mkswap /swapfile
[服务器] sudo swapon /swapfile
[服务器] echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
[服务器] echo 'vm.swappiness=20' | sudo tee -a /etc/sysctl.conf
[服务器] sudo sysctl -p
```

| 命令 | 作用 |
|---|---|
| `fallocate -l 4G` | 快速分配 4G 文件（比 `dd` 快） |
| `chmod 600` | 只有 root 能读写 |
| `mkswap` | 把文件格式化成 swap |
| `swapon` | 启用 swap |
| 写 `fstab` | 重启后自动挂载 |
| `vm.swappiness=20` | 降低内核换出倾向，优先回收缓存 |
| `sysctl -p` | 重新加载内核参数 |

**验证**：

```bash
[服务器] swapon --show
[服务器] free -h
```

期望看到 `/swapfile 4G`，总 swap 约 6G（系统自带 2G `/swap.img`）。

### 安装 Docker 和工具

```bash
[服务器] sudo apt install -y docker.io docker-compose-v2 git curl tmux
[服务器] sudo systemctl enable --now docker
[服务器] sudo usermod -aG docker ubuntu
[服务器] newgrp docker
```

| 命令 | 作用 |
|---|---|
| `docker.io` | Docker 引擎 |
| `docker-compose-v2` | `docker compose` 插件 |
| `git` | 拉代码 |
| `curl` | 发 HTTP 请求 / 健康检查 |
| `tmux` | 会话保持，断线不丢任务 |
| `systemctl enable --now` | 开机自启 + 立即启动 |
| `usermod -aG docker ubuntu` | 把 ubuntu 加入 docker 组，免 sudo |
| `newgrp docker` | 让当前 shell 立即生效（否则要重新登录） |

**验证**：

```bash
[服务器] docker --version
[服务器] docker compose version
[服务器] docker ps
```

---

## 3. tmux 会话

```bash
[服务器] tmux new -s deploy
[服务器] tmux attach -t deploy
[服务器] tmux ls
```

**为什么**：SSH 断线时，tmux 里的进程继续跑；重连后 `attach` 就能看到进度。

### 离开 / 回来

| 操作 | 按键/命令 |
|---|---|
| 离开但保留会话 | `Ctrl+B` 松开，按 `D` |
| 重新进入 | `tmux attach -t deploy` |
| 查看会话 | `tmux ls` |
| 滚动查看历史 | `Ctrl+B` 松开，按 `[`，PageUp/↑；`q` 退出 |
| 开启鼠标滚动 | `tmux set -g mouse on` |

> 不要用 `exit` 离开 tmux，那会关掉会话。

---

## 4. 共享 Ollama（基础设施）

### 建目录

```bash
[服务器] sudo mkdir -p /opt/apps/infra
[服务器] sudo chown -R ubuntu:ubuntu /opt/apps/infra
[服务器] cd /opt/apps/infra
```

### 写 compose

```bash
[服务器] cat > docker-compose.yml <<'EOF'
services:
  ollama:
    image: ollama/ollama:latest
    container_name: ai-ollama
    restart: unless-stopped
    volumes:
      - ollama_data:/root/.ollama
    ports:
      - "127.0.0.1:11434:11434"
    networks:
      - ai-net

volumes:
  ollama_data:

networks:
  ai-net:
    name: ai-net
EOF
```

| 配置 | 含义 |
|---|---|
| `image: ollama/ollama:latest` | 从 Docker Hub 拉官方镜像 |
| `container_name` | 固定容器名，方便 `docker exec` |
| `restart: unless-stopped` | 崩溃/重启后自动拉起 |
| `volumes` | 模型持久化，容器重建不重下 |
| `ports: "127.0.0.1:11434:11434"` | 只绑本机，不暴露公网 |
| `networks: ai-net` | 自定义网络，其他项目可加入 |

### 启动并拉模型

```bash
[服务器] docker compose up -d
[服务器] docker compose exec ollama ollama pull bge-m3
[服务器] docker compose exec ollama ollama list
```

- `up -d`：后台启动；
- `exec`：在运行中的容器里执行命令；
- `ollama pull`：下载模型（约 1.2G）；
- `ollama list`：确认模型存在。

### 验证 embedding

```bash
[服务器] curl -s http://127.0.0.1:11434/api/tags | head -c 300
[服务器] docker network ls | grep ai-net
```

---

## 5. 拉项目代码

```bash
[服务器] sudo mkdir -p /opt/apps
[服务器] sudo chown -R ubuntu:ubuntu /opt/apps
[服务器] cd /opt/apps

[服务器] git clone --depth 1 -b chore/ecom-port-8091 https://github.com/smallYuanbao/evalflow.git
[服务器] git clone --depth 1 -b feat/eval-meta-endpoint https://github.com/smallYuanbao/baby-ai.git
[服务器] git clone --depth 1 -b feat/ch08-frontend https://github.com/smallYuanbao/ecom-agent.git
```

| 参数 | 含义 |
|---|---|
| `--depth 1` | 只拉最新一次提交，快、省磁盘 |
| `-b <branch>` | 指定分支 |

---

## 6. 配置 evalflow `.env`

### 复制模板

```bash
[服务器] cd /opt/apps/evalflow
[服务器] cp .env.example .env
[服务器] nano .env
```

### 最小可用配置

```ini
CHAT_MODEL=deepseek-chat
CHAT_BASE_URL=https://api.deepseek.com/v1
CHAT_API_KEY=<你的 DeepSeek Key>

EMBED_BASE_URL=http://ollama:11434
EMBED_MODEL=bge-m3

CHROMA_HOST=chroma
CHROMA_PORT=8000
REDIS_URL=redis://redis:6379/0
DATABASE_URL=

APP_API_KEY=<openssl rand -hex 16 生成>
EVAL_TARGET=local
```

### 生成平台访问密钥

```bash
[服务器] openssl rand -hex 16
```

**`APP_API_KEY` 的作用**：访问平台的钥匙；后端除 `/health` 外都校验 `Authorization: Bearer <key>`。

### 权限与忽略

```bash
[服务器] chmod 600 .env
[服务器] ls -l .env
[服务器] git check-ignore .env && echo "已忽略"
```

- `600` = 只有你能读；
- `644` = 同机其他用户也能读。

### 检查但不泄露 key

```bash
[服务器] grep '^CHAT_API_KEY=' .env | sed 's/=.*/=<set>/'
[服务器] grep '^APP_API_KEY=' .env | sed 's/=.*/=<set>/'
[服务器] grep -E '^(CHAT_MODEL|CHAT_BASE_URL|EMBED_BASE_URL|CHROMA_HOST|REDIS_URL|EVAL_TARGET)=' .env
```

`sed 's/=.*/=<set>/'` 把等号后面的内容替换掉，避免把 key 打印到终端历史。

---

## 7. 写 compose override

```bash
[服务器] cd /opt/apps/evalflow
[服务器] cat > docker-compose.override.yml <<'EOF'
services:
  backend:
    env_file:
      - .env
    environment:
      - EMBED_BASE_URL=http://ollama:11434
    networks:
      - default
      - ai-net

  worker:
    env_file:
      - .env
    environment:
      - EMBED_BASE_URL=http://ollama:11434
    networks:
      - default
      - ai-net

  frontend:
    ports: !override
      - "8080:80"
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/"]
      interval: 10s
      timeout: 5s
      retries: 3

networks:
  ai-net:
    external: true
EOF
```

| 配置 | 作用 |
|---|---|
| `env_file: .env` | 把 `.env` 所有变量注入容器（**.env 本身不会自动进容器**） |
| `environment` | 覆盖/补充单个变量，优先级高于 `env_file` |
| `networks: ai-net` | 让 backend/worker 能解析 `ollama` 服务名 |
| `ports: !override` | 替换原端口列表，而不是追加（Compose v2.24+） |
| `127.0.0.1` | 避免 Alpine 里 `localhost` 解析到 IPv6 |

### 校验合并结果

```bash
[服务器] docker compose config | grep -E 'EMBED_BASE_URL|published|ai-net|8080'
```

`docker compose config` 输出的是**合并后的最终配置**。

---

## 8. 构建与启动

```bash
[服务器] docker compose up -d --build
[服务器] docker compose ps
[服务器] docker compose logs -f backend
[服务器] docker compose logs -f worker
```

| 命令 | 作用 |
|---|---|
| `up -d --build` | 构建镜像 + 后台启动 |
| `ps` | 看容器状态、端口、健康 |
| `logs -f` | 跟踪日志 |
| `stats --no-stream` | 看一次 CPU/内存占用 |

**正常标志**：

- backend 日志出现 `Uvicorn running on http://0.0.0.0:8000`；
- worker 日志出现 `celery@... ready.`。

---

## 9. 排错命令（本次实际用到）

### `docker compose exec` 报 `the input device is not a TTY`

```bash
[服务器] docker compose exec -T backend python - <<'PY'
print("hello")
PY
```

`-T` = 不分配 TTY，适合 heredoc/管道。

### 健康检查 `localhost` 失败、`127.0.0.1` 成功

```bash
[服务器] docker compose exec -T frontend wget -q -O /dev/null http://localhost/ ; echo $?
[服务器] docker compose exec -T frontend wget -q -O /dev/null http://127.0.0.1/ ; echo $?
```

- `localhost=1`、`127=0` → IPv6 问题；
- 把 healthcheck 改成 `http://127.0.0.1/`。

### 502：nginx 缓存了 backend 旧 IP

```bash
[服务器] docker compose logs --tail=30 frontend | grep -E '502|upstream|connect'
[服务器] docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' evalflow-backend-1
[服务器] docker compose up -d --force-recreate frontend
```

**原因**：`proxy_pass http://backend:8000` 在 nginx 启动时解析一次；backend 重建后 IP 变了，nginx 还连旧 IP。

### 验证鉴权

```bash
[服务器] curl -s -o /dev/null -w 'no-key=%{http_code}\n' http://127.0.0.1:8080/api/datasets
[服务器] curl -s -o /dev/null -w 'with-key=%{http_code}\n' \
  -H 'Authorization: Bearer <你的key>' \
  http://127.0.0.1:8080/api/datasets
```

期望 `no-key=401`、`with-key=200`。

### 验证 embedding

```bash
[服务器] docker compose exec -T backend python - <<'PY'
import requests
r = requests.post(
    "http://ollama:11434/api/embeddings",
    json={"model": "bge-m3", "prompt": "你好"},
    timeout=60,
)
print("status:", r.status_code)
print("dim:", len(r.json().get("embedding", [])))
PY
```

期望 `200`、`1024`。

### `E2E_MOCK=` 导致 pydantic 报错

```text
ValidationError: e2e_mock
  Input should be a valid boolean, unable to interpret input
  input_value=''
```

修复：

```bash
[服务器] sed -i 's/^E2E_MOCK=$/E2E_MOCK=false/' .env
```

**原因**：`env_file` 把空字符串注入给 bool 字段，pydantic 无法解析。

### 查看容器 IP / 网络 / 端口

```bash
[服务器] docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <容器名>
[服务器] docker network ls
[服务器] ss -lntp | grep -E ':(80|443)\s'
[服务器] docker stats --no-stream
```

---

## 10. 建评测集、跑评测

### 造示例数据

```bash
[服务器] docker compose exec -T backend python -c "from backend.seed import seed; seed(); print('seeded')"
```

**作用**：插入「育儿-常见病」数据集和 7 条样本。

### 查数据集

```bash
[服务器] curl -s -H 'Authorization: Bearer <你的key>' \
  http://127.0.0.1:8080/api/datasets | python3 -m json.tool
```

### 创建 run

```bash
[服务器] curl -s -X POST http://127.0.0.1:8080/api/runs \
  -H 'Authorization: Bearer <你的key>' \
  -H 'Content-Type: application/json' \
  -d '{"dataset_id": 2}' | head -c 500
```

**评测集 vs 评测 run**：

| 概念 | 接口 | 含义 |
|---|---|---|
| 评测集 Dataset | `POST /datasets` | 一组问题 + 期望要点 |
| 评测 Run | `POST /runs` | 拿某个评测集跑一次模型 |

### 看 worker 执行

```bash
[服务器] docker compose logs -f worker
```

正常：

```
Task evalflow.execute_run[...] received
样本评测完成 ...
run 执行完成 ...
Task ... succeeded
```

### 查结果

```bash
[服务器] curl -s -H 'Authorization: Bearer <你的key>' \
  http://127.0.0.1:8080/api/runs/2 | python3 -m json.tool | head -120
```

本次结果：

```
status: done
progress: 7 / item_count: 7
duration: 27s
scores:
  hit_at_k 1.0
  mrr 1.0
  recall 0.8833
  context_precision 0.9
  context_recall 0.9333
  faithfulness 1.0
  answer_relevance 0.92
  answer_correctness 0.96
  rejection 0.5
```

---

## 11. Caddy + HTTPS

### 确认 80/443 空闲

```bash
[服务器] ss -lntp | grep -E ':(80|443)\s'
```

`ss` = socket statistics，比 `netstat` 新；`-l` 监听、`-n` 数字端口、`-t` TCP、`-p` 进程。

### 安装 Caddy

```bash
[服务器] sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
[服务器] curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
[服务器] curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
[服务器] sudo apt update
[服务器] sudo apt install -y caddy
```

**为什么不用 Ubuntu 自带源**：自带版本较旧；官方源更新快。

### 临时配置（IP 访问）

```caddy
:80 {
    reverse_proxy 127.0.0.1:8080
}
```

### 域名配置

```caddy
eval.da-dong.com {
    reverse_proxy 127.0.0.1:8080
}
```

Caddy 会自动：

- 向 Let's Encrypt 申请证书（HTTP-01 challenge）；
- 配置 HTTPS；
- 80 → 443 跳转；
- 续期。

### 校验、重载、看日志

```bash
[服务器] sudo caddy validate --config /etc/caddy/Caddyfile
[服务器] sudo systemctl reload caddy
[服务器] sudo journalctl -u caddy -f
```

**证书成功标志**：

```
authorization finalized ... valid
certificate obtained successfully
identifier: eval.da-dong.com
```

### 验证 DNS 和 HTTPS

```bash
[本机] dig +short eval.da-dong.com
[本机] curl -I https://eval.da-dong.com
[本机] curl -I http://eval.da-dong.com
```

- `dig` 返回服务器 IP；
- HTTPS 返回 `HTTP/2 200`；
- HTTP 返回 `308` 跳转。

---

## 12. 控制台操作（不是命令）

| 操作 | 位置 | 作用 |
|---|---|---|
| 防火墙放行 22/80/443 | 轻量实例 → 防火墙 | 让公网能访问 |
| 放行 8080 | 同上 | 临时调试用，Caddy 配好后删掉 |
| TAT 免密连接 | 实例 → 登录 | 不依赖 22 端口的应急登录 |
| 信息模板审核 | 域名注册 | 实名认证，1–3 天 |
| 域名命名审核 | 域名列表 | 注册局审核域名命名，几小时 |
| DNS A 记录 | DNSPod → 解析 | `eval`/`baby`/`ecom` → 服务器 IP |

---

## 13. 命令速查表

### 系统

```bash
free -h                  # 内存/swap
df -h                    # 磁盘
swapon --show            # swap 详情
ss -lntp                 # 监听端口
systemctl status <svc>   # 服务状态
journalctl -u <svc> -f   # 服务日志
```

### Docker

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f <service>
docker compose exec -T <service> <cmd>
docker compose up -d --force-recreate <service>
docker stats --no-stream
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <container>
docker network ls
docker system df
docker system prune -af
```

### 网络

```bash
nc -vz -G 5 <ip> <port>       # macOS
nc -vz -w 5 <ip> <port>       # Linux
dig +short <domain>
curl -I https://<domain>
traceroute -n <ip>
```

### 文件权限

```bash
chmod 600 .env     # 只有所有者可读写
chmod 644 file     # 所有者可写，其他人可读
ls -l file         # 看权限
```

---

## 14. 本次最重要的 6 个教训

1. **`.env` 不等于容器环境变量**：要进容器，必须 `environment` 或 `env_file`。
2. **`env_file` 会注入空值**：bool/int 字段不能留空。
3. **nginx 缓存上游 IP**：backend 重建后要重建 frontend。
4. **`localhost` 可能是 IPv6**：容器健康检查用 `127.0.0.1`。
5. **空评测集跑 run 会 4ms"成功"**：先确认 `item_count`。
6. **香港 IP 可能被墙**：用多节点 ping 判断，换 IP 往往能解决。

---

## 15. 下一步

- [ ] baby-ai 容器化 + 部署到 `baby.da-dong.com`
- [ ] ecom-agent 容器化 + 部署到 `ecom.da-dong.com`
- [ ] 资源限制、日志轮转、备份
- [ ] Uptime Kuma 监控
- [ ] k6 压测 + 故障演练
- [ ] `docs/reports/deployment.md` 记录实测数据
