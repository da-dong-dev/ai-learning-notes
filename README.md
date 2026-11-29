# AI 应用开发 · 学习与工程笔记

> 🎯 目标岗位：AI 应用开发 / 全栈 AI 工程师
> 📅 最近更新：2026-11-30
> 👤 作者：[李东](https://github.com/da-dong-dev)

从 5 年前端转型 AI 应用开发的学习与工程记录。这里既有概念笔记和面试题，
也有三个线上系统的部署、评测与踩坑复盘。

---

## 三个线上项目

| 项目 | 做什么 | 线上 | 仓库 |
|---|---|---|---|
| **Baby AI** | 育儿 RAG 助手：意图路由、BM25 + 向量混合检索、RRF、BGE 精排、SSE | [baby.da-dong.com](https://baby.da-dong.com) | [baby-ai](https://github.com/da-dong-dev/baby-ai) |
| **Ecom Agent** | 电商售后 Agent：LangGraph 五出口、9 状态退款流水线、只读 ReAct | [ecom.da-dong.com](https://ecom.da-dong.com) | [ecom-agent](https://github.com/da-dong-dev/ecom-agent) |
| **EvalFlow** | LLM / RAG 评测平台：9 项指标、Judge 校准、回归门禁、分桶归因 | [eval.da-dong.com](https://eval.da-dong.com) | [evalflow](https://github.com/da-dong-dev/evalflow) |

评测结果与口径以各项目仓库 README 和下方部署文档为准。

---

## 当前重点（2026-11）

- **面试准备**：21 道高频题的 60 秒答法 → [21题速查-项目口径](./面试题库/21题速查-项目口径.md)
- **baby-ai 评测闭环已冻结**：补库 2,100 → 3,004；faithfulness 0.16 → 0.37（同批回归），
  新题盲测 0.244，结论「按主题补库不可泛化，瓶颈是索引覆盖（3%）」
- **精排提速**：文档截断 200 字，10 候选 39s → 19s（-51%），v3 回归质量持平
- **详细状态**：[当前任务备忘](./04-工程化/当前任务备忘.md) · [交接状态](./04-工程化/交接状态.md) · [部署进度看板](./04-工程化/部署进度看板.md)

---

## 目录导航

### 学习笔记

| 目录 | 内容 |
|---|---|
| [01-基础认知](./01-基础认知/) | Temperature/top_p、Prompt 工程、Function Calling 入门 |
| [02-RAG全链路](./02-RAG全链路/) | Embedding、向量库、分块、混合检索、Rerank、RAG 评估 |
| [03-Agent开发](./03-Agent开发/) | ReAct、Self-Reflection、MCP、多 Agent、跨会话记忆 |
| [04-工程化](./04-工程化/) | Docker、pytest、流式、安全、成本、vLLM，以及三项目部署实录 |
| [05-框架与协议](./05-框架与协议/) | LangChain / LangGraph / MCP 协议细节 |
| [06-微调入门](./06-微调入门/) | SFT / LoRA / RAG vs 微调 / MiniLoRA 实战 |
| [07-业务场景](./07-业务场景/) | 客服、售后等场景设计 |

### 面试与求职

| 目录 | 内容 |
|---|---|
| [面试题库](./面试题库/) | 10 个专题的概念题与回答（部分项目关联已过期，以代码为准） |
| [21题速查](./面试题库/21题速查-项目口径.md) | 高频 21 题：60 秒答法 + 项目位置 + 别说错的旧口径 |
| [resume-ai](./resume-ai/) | 不同模型对简历的评审意见（v1–v6） |
| [项目迭代](./项目迭代/) | 电商客服 Agent 的场景与设计草稿 |

### 部署与运维

- [部署-baby-ai](./04-工程化/部署-baby-ai.md)：灌库、精排、评测闭环、性能口径修正
- [部署-ecom-agent](./04-工程化/部署-ecom-agent.md)：退款流水线、限流预算、压测
- [部署-evalflow](./04-工程化/部署-evalflow.md)：评测平台部署
- [三项目部署实战](./04-工程化/三项目部署实战-从服务器到HTTPS.md)：服务器、DNS、Caddy、备份

---

## 学习路线（已完成）

- **阶段 1｜AI 基础**：LLM 原理、temperature 实验、Prompt 工程、Function Calling
- **阶段 2｜RAG 全链路**：Embedding 选型、向量库、分块、混合检索、Rerank、评估
- **阶段 3｜Agent**：ReAct、反思、MCP、多 Agent、跨会话记忆
- **阶段 4｜工程化**：Docker、测试、流式、安全、成本、部署与监控
- **阶段 5｜微调入门**：LoRA 原理、RAG vs 微调、Qwen-7B 医疗问答小实验（可训练参数 0.42%）

详细进度见各目录内笔记；原路线图任务清单已归档，不再逐项勾选。

---

## 说明

- 笔记中出现的性能数字、评测结论都有对应的部署文档或仓库记录；
- 旧笔记里的项目口径（如 α=0.5、Dense+Sparse、精排 14s）已过期，
  以 [21题速查](./面试题库/21题速查-项目口径.md) 和当前代码为准。
