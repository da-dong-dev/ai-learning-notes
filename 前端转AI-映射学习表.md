# 前端转 AI · 映射学习表（本仓库 ↔ ai-agents-from-zero）

> 🎯 用途：把本仓库（ai-learning-notes）的学习主线，对照系统教程 [ai-agents-from-zero](https://github.com/didilili/ai-agents-from-zero) 的对应章节
> 📅 生成日期：2026-08-24
> 🧭 结论：本仓库是「路线范本」（前端转 AI 的镜像），ai-agents-from-zero 是「系统地图」。左列按本仓库 6 阶段组织，右列是对应章节
> 🔗 关联：[前端转AI-补充学习清单](./前端转AI-补充学习清单.md)

> 图例：★★★ 必读 · ★★ 重点 · ★ 了解即可 · ⏭️ 可跳过（对求职帮助小）

---

## 阶段 1 · 大模型基础认知

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| LLM 原理 / Token / Temperature-TopP | [1-1 大模型认知与工程概览](../ai-agents-from-zero/1-1-大模型认知与工程概览.md) | ★★★ |
| 提示词工程（吴恩达 + 实验） | [1-2 提示词工程基础](../ai-agents-from-zero/1-2-提示词工程基础.md)、[13 提示词与消息模板](../ai-agents-from-zero/13-提示词与消息模板.md) | ★★★ |
| NLP 核心概念扫盲 | [全书术语表](../ai-agents-from-zero/全书术语表.md) | ★★ |

## 阶段 2 · RAG 全链路

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| Embedding 原理与选型 | [18 向量数据库与 Embedding 实战](../ai-agents-from-zero/18-向量数据库与Embedding实战.md) | ★★★ |
| 向量数据库对比 | [18 向量数据库与 Embedding 实战](../ai-agents-from-zero/18-向量数据库与Embedding实战.md) | ★★ |
| 文档解析 / 分块策略 | [19 RAG 检索增强生成](../ai-agents-from-zero/19-RAG检索增强生成.md) | ★★ |
| 混合检索 / Rerank / 意图路由 / 评估 | [2 RAG 搭建企业私有&个人知识库](../ai-agents-from-zero/2-RAG-搭建企业私有&个人知识库.md)、[19 RAG](../ai-agents-from-zero/19-RAG检索增强生成.md) | ★★★ |

## 阶段 3 · Agent 智能体开发

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| Function Calling | [17 Tools 工具调用](../ai-agents-from-zero/17-Tools工具调用.md) | ★★★ |
| ReAct / Self-Reflection / 多 Agent | [21 Agent 智能体](../ai-agents-from-zero/21-Agent智能体.md)、[26 LangGraph 多智能体与 A2A](../ai-agents-from-zero/26-LangGraph多智能体与A2A.md) | ★★★ |
| MCP 协议 | [20 MCP 模型上下文协议](../ai-agents-from-zero/20-MCP模型上下文协议.md) | ★★★ |
| 跨会话记忆 | [16 记忆与对话历史（含 Redis）](../ai-agents-from-zero/16-记忆与对话历史（含Redis基础）.md) | ★★ |
| OpenClaw（前端熟悉的 Agent 框架） | 无对应（本仓库独有） | ★ |

## 阶段 4 · 工程化与生产落地

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| Docker | [8 Docker 快速入门与 Dify 部署排障](../ai-agents-from-zero/8-Docker快速入门与Dify部署排障.md) | ★★★ |
| vLLM / 模型部署 / 高并发 | [7 企业级大模型部署](../ai-agents-from-zero/7-企业级大模型部署.md)、[12 Ollama 本地部署](../ai-agents-from-zero/12-Ollama本地部署与调用.md) | ★★ |
| pytest / 流式 / 安全 / 成本 / 缓存 / 限流 | 无系统对应（散落在面试题库，见 [AI 面试题库](../ai-agents-from-zero/AI智能体与大模型应用开发面试题库.md)） | ★★★（本仓库独有强项） |

## 阶段 5 · 微调入门

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| 微调概念 / LoRA / RAG vs 微调选型 | [1-3 RAG、微调、续训与智能体选型](../ai-agents-from-zero/1-3-RAG、微调、续训与智能体选型.md)、[28 大模型微调概述](../ai-agents-from-zero/28-大模型微调概述与整体流程.md) | ★★（转岗够用即可） |

## 框架与协议（横跨各阶段）

| 本仓库学习点 | ai-agents-from-zero 对应章节 | 优先级 |
|---|---|---|
| LangChain 核心概念 | [9 LangChain 概述](../ai-agents-from-zero/9-LangChain概述与架构.md) ~ [15 LCEL](../ai-agents-from-zero/15-LCEL与链式调用.md) | ★★★ |
| LangGraph 核心概念 | [22~25 LangGraph 系列](../ai-agents-from-zero/22-LangGraph概述与快速入门.md) | ★★★ |
| Transformer 基础 | [1-1 大模型认知](../ai-agents-from-zero/1-1-大模型认知与工程概览.md)（架构部分） | ★ |
| HuggingFace / LlamaIndex / AutoGen | 无直接对应 | ⏭️（了解） |

---

## 两个仓库互不可替代的部分

| 内容 | 只有本仓库有 | 只有 ai-agents-from-zero 有 |
|---|---|---|
| **前端视角优化** | [./07-业务场景/LLM接口延迟的前端优化.md](./07-业务场景/LLM接口延迟的前端优化.md)、[长上下文工程方案](./07-业务场景/长上下文的工程解决方案.md) | — |
| **完整实战项目** | baby-ai（个人项目，在另一个仓库） | [电商问数 NL2SQL](../ai-agents-from-zero/实战项目-电商问数/0-前言.md)（17 章）、[深度研搜](../ai-agents-from-zero/实战项目-深度研搜/0-前言.md)（14 章） |
| **低代码平台** | 无 | [3~6 章 Coze/Dify](../ai-agents-from-zero/3-基于Coze&Dify平台的智能体开发.md) |
| **实验数据** | α / RRF / ANN 对照实验、降级策略验证 | 无（偏讲解） |

---

## 落地顺序

1. **按本仓库 6 阶段走主线**（它帮你划掉了算法岗 / 低代码这类低价值内容），每个知识点做完实验、写完笔记。
2. **每进入一个新主题，跳到 ai-agents-from-zero 对应章节补系统深度**。
3. **阶段 4 工程化以本仓库为主** —— pytest / 流式 / 安全 / 成本 / 限流是 ai-agents-from-zero 缺的，对「会写业务代码的前端」最能体现工程能力。
4. **最后读 ai-agents-from-zero 的电商问数** 当「完整项目参考答案」—— 借它看懂 FastAPI 怎么把一次请求变成一次图执行，这是面试讲项目的模板。
