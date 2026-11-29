# MewHelp Golden Path 核心链路笔记

> 一次对话请求从「用户点发送」到「字一个个蹦出来」的完整链路，串起 RAG、Agent、结构化输出、工具安全四大块。面试前翻一遍。

## 一、完整链路图

```
浏览器 POST /api/chat {user_id, message, conversation_id}
   │
   ▼
app/main.py          入口 + lifespan（init_graph 编译图，只编译一次）
   │
   ▼
app/api/chat.py      薄壳：把事件流翻译成 SSE 文本（业务逻辑零行）
   │  StreamingResponse(event_stream())
   ▼
app/graph/runtime.py 编排层 stream_turn：
   │   ① _ensure_conversation 确认/新建会话
   │   ② append_message       用户消息落库
   │   ③ _graph_input         初始化白板(State)
   │   ④ astream              流式跑图
   │   ⑤ settle_layers+摘要    轮末收尾(不阻塞)
   ▼
app/graph/build.py   图：12 节点 + 边
   │
   ▼
  resolve_reference → classify_intent → route_by_intent(5路)
                          │
                          ├→ retrieve_knowledge → confidence_check → main_agent
                          │                                  ┌──────────┐
                          ├→ fetch_order → retrieve_policy ──→│ ReAct 环   │
                          │                                  │          │
                          └→ main_agent ◄── agent_tools ◄─────┘          │
                                     │                                    │
                                     ▼                                    │
                                   log → END ◄────────────────────────────┘
   │  runtime._stream_events 把节点输出翻译成事件
   ▼
6 种事件：delta / citations / tool / interrupt / actions / done
   │  chat.py 转 SSE（+ [DONE] 终止符）
   ▼
前端：打字机 + 参考来源 + 工具状态 + 确认卡 + 存 conversation_id
```

## 二、文件地图

| 文件 | 角色 |
|---|---|
| app/main.py | 入口 + 页面 + lifespan |
| app/api/chat.py | SSE 聊天接口（薄壳） |
| app/graph/runtime.py | 编排 + 事件翻译 |
| app/graph/build.py | 图组装（接线） |
| app/graph/routing.py | 分流规则（3 个路由函数） |
| app/graph/nodes.py | 12 节点实现 |
| app/graph/state.py | 白板类型定义 |
| app/core/intent.py | 意图识别结构化输出 |
| app/core/prompts.py | 提示词仓库 |
| app/core/retrieval.py | 检索编排（四策略） |
| app/kb/milvus_client.py | 向量库（Milvus）存取 |
| app/core/rerank.py | 精排（bge-reranker） |
| app/core/llm.py | LLM 工厂 + 结构化输出 |
| app/tools/engine.py | 工具执行引擎 |
| app/core/memory.py | 上下文三层滑窗 + 中文 token 口径 |
| app/core/summarizer.py | 后台分段摘要 |
| app/core/selfcheck.py | 语义闸（生成前证据自评） |
| app/core/coref.py | 指代消解 + 口语归一 |
| app/core/budget.py | 上下文预算（峰值 vs 稳态） |

## 三、白板 State 字段（谁写谁读）

| 字段 | 含义 | 谁写 | 谁读 |
|---|---|---|---|
| messages | 对话历史（跨轮累积，唯一不清零） | 入口 + main_agent/agent_tools | 几乎所有节点 |
| resolved_query | 指代消解后的完整问句 | resolve_reference | classify_intent、fetch_order |
| intent / intent_confidence | 意图 + 置信度 | classify_intent | route_by_intent |
| route | 出口（5 类） | classify_intent | _turn_context |
| evidence / evidence_strong | 检索证据 + 强弱 | retrieve_knowledge | confidence_gate、main_agent |
| citations | 引用列表 | retrieve_knowledge / retrieve_policy | runtime → citations 事件 |
| evidence_confidence | 证据置信度（四信号加权） | retrieve_knowledge | 落池/观测 |
| retrieved_snapshot | 召回快照 Top3 | retrieve_knowledge | 飞轮回捞 |
| answer | 确定性节点的答复 | script/complaint/fallback_reply | log_node |
| suggested_actions | 建议动作（累积） | 各节点 | runtime → actions 事件 |
| steps | ReAct 步数 | main_agent(+1) | should_continue 防死循环 |
| tokens_used | token 累计 | main_agent | 成本账 |
| order_id / order_data | 订单 | fetch_order | retrieve_policy、_turn_context |

## 四、12 节点职责

| 节点 | 职责 | 写白板关键字段 |
|---|---|---|
| resolve_reference | 指代消解 + Query 改写 | resolved_query |
| classify_intent | 意图识别（LLM 结构化输出） | intent、route |
| retrieve_knowledge | 检索 + 证据置信度闸 | evidence、citations、evidence_strong |
| confidence_check | 证据闸实体节点（留痕） | trace |
| retrieve_policy | 退款政策检索 | evidence、citations |
| fetch_order | 查订单（缺单号 interrupt） | order_id、order_data |
| main_agent | ReAct 的"想"：调 LLM | messages、steps、tokens_used |
| agent_tools | ReAct 的"做"：执行工具 | ToolMessage、suggested_actions |
| script_reply / complaint_reply / fallback_reply | 确定性兜底（零模型） | answer |
| log_node | 记日志 + assistant 落库 | 写 MySQL |

## 五、事件协议（谁产出 → 前端干什么）

| 事件 | 谁产出 | 前端 |
|---|---|---|
| delta | main_agent 流式 / 三个 *_reply 整块 | 打字机 |
| citations | retrieve_knowledge / retrieve_policy | 参考来源 |
| tool | agent_tools | "正在查询…" |
| interrupt | fetch_order / agent_tools | 确认卡 |
| actions | suggested_actions 累积 | 可点按钮 |
| done | _stream_events（正常路径才有） | 停动画 + 存 conversation_id |
| [DONE] | chat.py 传输终止符 | 关连接 |
| error | chat.py 异常分支 | 弹错误 |

> **done 是"业务办完"（中断时缺席），[DONE] 是"流发完"（永远收尾）**，两个不同层次。

## 六、三条路由函数（routing.py）

| 函数 | 岔路口 | 规则 | 核心思想 |
|---|---|---|---|
| route_by_intent | classify_intent 后 | 查 INTENT_TO_ROUTE（9 意图→5 出口） | 未知保守归 business |
| confidence_gate | confidence_check 后 | 读 evidence_strong | 证据弱→兜底，别瞎编 |
| should_continue | main_agent 后 | 无 tool_calls→stop；步数到顶→stop | 步数防死循环，token 归成本 |

## 七、RAG 检索

### 四策略（retrieval.py）

| 策略 | 靠什么 | 特点 |
|---|---|---|
| vector | 语义向量 | 懂意思，精确词可能漏 |
| bm25 | 关键词精确匹配 | 型号准，不懂同义改写 |
| hybrid | 两者召回再合并 | 互补但无精排 |
| hybrid_rerank | 混合召回 + 精排 | 最准（默认） |

### 两阶段：召回 → 精排
- **召回**（hybrid_search）：dense + sparse 各召回 recall_top_k，追求「不漏」
- **精排**（rerank）：bge-reranker 对候选重新打分，取 top_k，追求「准」

### 混合检索怎么合并：RRF（milvus_client.py）
- dense 向量检索 + sparse(BM25) 检索，两个 AnnSearchRequest
- `RRFRanker()` 用 **Reciprocal Rank Fusion** 融合两路排名：
  `score = Σ 1/(k + rank)`，k 常取 60
- 好处：不依赖两路分数的绝对数值可比，只比排名，天然适合异构信号融合

### 集合 schema（Milvus）
- `dense` FLOAT_VECTOR(1024) + `sparse` SPARSE_FLOAT_VECTOR + 标量字段
- `sparse` 由 `Function(BM25)` 从 `text` 字段自动生成（Milvus 原生 BM25）
- `dense` 走 COSINE，`sparse` 走 BM25 度量

### 子查询拆分（一问多意图）
- 「一句话问三件事」整句检索向量会被主语义带跑
- 按标点拆子句，各自检索再 `_merge_round_robin` 轮转合并

### lost-in-the-middle 缓解（arrange_head_tail）
- LLM 对长文本中间注意力弱
- 最相关放首、次相关放尾，中间塞其他

### 精排 rerank 的退避重试（rerank.py）
- 退避重试 = 瞬时故障（429 限流 / 5xx / 连接抖动）不立刻重试，而是「等一等、越等越久」地重试
- 指数退避：等待时间 1.5 → 3 → 6 秒翻倍（`_BACKOFF * 2**i`），最多 3 次重试
- 为什么退避：立刻重试 + 大家同时重试会「惊群/雪崩」，退避给上游喘息时间
- 只对瞬时故障重试，业务错误（400/404）重试无意义
- 坑：连接层直接抛异常（非状态码）也要退避，只判状态码会漏掉「上游掐断连接」的情况

## 八、结构化输出（llm.py）

### 为什么只用 function calling，不用 json_schema
1. 中转层非流式会把 arguments 拼坏 → `{}{"faithful":...}`（非法 JSON）
2. json_schema 解析正文，会被模型多吐的"思考正文"带崩
3. json_mode 无 schema，靠模型自觉，比 function calling 弱

**解法**：只走 function calling + 默认开流式（绕开中转拼坏）；minimax 族反过来，白名单翻回非流式。

### 流式 token 计费修正
- 有些通道每个 chunk 重报累计用量，langchain 却相加 → 24 chunk 恒 11 input 变成 264
- 修法：chunk 入口把累计值换成增量

### 温度讲究
- 对话 temperature=0.3（有人味）
- 评估/评委链路必须传 0（可复现 > 多样性）

## 九、工具执行引擎（engine.py）

### 管道
```
查工具 → JSON Schema 校验 → 权限门 → 执行(超时/重试) → 分诊 → 格式化 + 审计
```

### never-raises 契约
- 无论校验拦下/权限拒绝/真故障，一律返回 ToolRun，坏消息包成 ToolMessage 回灌模型
- 让 AI 从失败中恢复，而不是一调工具就整个对话炸

### 安全三件套
1. **参数校验**：JSON Schema 拦
2. **权限门**：write 操作必须带 confirmed 令牌（interrupt 确认后由 agent_tools 传入，模型绕不过）
3. **身份注入**：user_id/conversation_id 服务端校验后强制盖上去，不信任模型（防"我是客服主管"改写身份）

### 重试原则
- 读操作可重试（超时/网络抖动），写操作恒不重试（超时未必没执行，重复执行更糟）
- 审计失败只 log，绝不反拦工具执行

## 十、贯穿始终的设计原则

1. **单一真相来源**：INTENTS / INTENT_TO_ROUTE / TOPIC_CLASSES 一处定义
2. **分层解耦**：build（接线）→ runtime（翻译事件）→ chat（SSE）→ 前端
3. **保守兜底**：未知意图→business；解析失败→其他；证据弱→兜底
4. **确定性优先**：能写死不调 LLM
5. **关注点分离**：步数防死循环 vs token 控成本；业务 done vs 传输 [DONE]
6. **旁路准备**：预热失败不阻塞；轮末结算失败不影响回复
7. **安全边界**：argv 写死、归属校验、身份注入、错误不外泄
8. **可观测**：trace 留痕、tag_intent、审计、成本账

## 十一、面试速查点

| 问题 | 答案要点 |
|---|---|
| RAG 检索怎么做？ | 混合检索（dense+BM25 互补）→ RRF 融合 → rerank 精排，两阶段 |
| 为什么混合检索？ | 向量懂语义，BM25 懂精确词，互补 |
| lost-in-the-middle？ | LLM 忽略中间，关键证据放首尾 |
| 结构化输出怎么做？ | function calling + Pydantic schema，不用 json_schema |
| 为什么评估温度设 0？ | 可复现 > 多样性 |
| AI 调工具怎么保证安全？ | 参数校验 + 权限门 + 身份注入 |
| 写操作为什么不能重试？ | 超时未必没执行，重复执行更糟 |
| 工具执行失败怎么办？ | never-raises，坏消息回灌模型自恢复 |
| 退避重试是什么？ | 瞬时故障等一等再试、指数退避、避免雪崩，只对瞬时故障重试 |
| 长对话怎么管上下文？ | 三层滑动窗口：原文(层1)/半压(层2)/摘要(层3)，两个锚点切三段，越老越糊 |
| 为什么半压留用户原话？ | 用户消息只占2%却是"指代线索"；客服43%工具54%可压 |
| prompt cache 怎么保命中？ | 摘要走用户侧消息、材料插最后用户消息后、锚点一次挪到位 |
| 分段摘要为什么重要？ | 产出新段不回炉，事实只压一次不被磨掉 |
| 证据闸为什么分两级？ | 机械闸（四信号纯计算）先便宜拦，语义闸（LLM读内容）再兜底 |
| 语义闸挂了怎么办？ | 默认关门拒答（fail-safe 宁可错杀）；对比 coref 挂了默认放行原句 |
| 指代消解的度怎么把握？ | 指订单必须带订单号；问通用规则别硬塞订单号 |
| 峰值 vs 稳态的区别？ | 峰值=本轮瞬时占用（自检用），稳态=沉淀进历史后占用（算轮数用） |

## 十二、上下文管理（ch07 三层滑动窗口）

### 定位
`main_agent` 调模型前 `_agent_messages(state)` → `memory.build_window(...)`。
State 存**全量历史**一句不删，每次调模型前**现场渲染一份精简版**。
与前面的区别：intent/retrieval/engine 管"这一轮干什么"，memory/summarizer 管"前面几十轮怎么带着走"。

### 三层 + 两个锚点
```
消息时间轴（越右越新）
├── 更早的 ────────┤ 中段的 ──────┤ 最近的 ──┤
│  层3：已进摘要     │ 层2：半压     │ 层1：原文 │
│ （不出现在窗口）   │ 压客服+工具   │ 原样     │
└──────────────────┴──────────────┴─────────┘
        ↑ summary_upto_msg_id       ↑ layer1_from_msg_id
```
| 锚点字段 | 含义 | 谁更新 |
|---|---|---|
| summary_upto_msg_id | ≤它 → 已进摘要 | 摘要跑完推进 |
| layer1_from_msg_id | ≤它 → 层2，>它 → 层1 | 层1超预算往后挪 |

`build_window` 切三刀：切掉已摘要 → 中段 `to_layer2` 半压 → `trim_messages` token 兜底。
**State 全量不动，只现拼精简版；纯函数，重算多少次结果一样。**

### 中文 token 口径（坑）
默认计数器 `chars_per_token=4.0` 是英文口径，中文 1 字≈1 token，会**低估 4 倍**。
统一走 `zh_chars_per_token=1.2`，三个方向口径强制一致：
`count_tokens`(除) / `chars_to_tokens`(除) / `tokens_to_chars`(乘)。
写反不报错，只会让裁剪悄悄过严——所以换算必须都走这三个函数。

### 层2 半压（to_layer2）
实测历史占比：**用户消息 2%，客服答复 43%，工具结果 54%** → 压后两者，留用户原话。
| 类型 | 层2 处理 | 为什么 |
|---|---|---|
| HumanMessage | 原样保留 | 是"那双跑鞋""订单1001"这类**指代线索** |
| AIMessage | 留头 60 字 + …(略) | 客服第一句通常就是结论 |
| ToolMessage | <200 token 原样留，大的压成"已调用xx结果从略" | 小结果下轮还用；大块证据答完就没用 |

**坑**：压 AIMessage 时 `tool_calls` 必须原样带——后面 ToolMessage 靠 tool_call_id 指着它，漏掉报 400。

### 拼装顺序 + 前缀缓存（高阶分水岭）
最终形态：`[SystemMessage(人设+红线)] + 滑窗`；摘要和本轮材料(证据/订单)作为 HumanMessage 插在**最后一条用户消息之后**。三个反直觉设计全为**保 prompt cache 前缀逐字节稳定**：
1. **摘要不单独放 SystemMessage**：chat template 会把所有 system 上提合并，摘要会把工具 schema 挤到可变内容后 → 前缀整段 miss（实测 cache_read 2048→0）。故摘要走用户侧消息。
2. **材料插最后用户消息后、不是列表末尾**：ReAct 第2步 `[Sys,问,材料,AI,Tool]` 完整包含第1步 `[Sys,问,材料]` 作前缀。
3. **锚点一次挪到位**（settle_layers）：每轮微调边界=每轮重写中间内容=缓存作废。`next_layer1_from` 从最新往回累加一次算好。

> 一句话：整套上下文管理的隐藏目标不是省 token，是**保前缀缓存命中**。

### 轮末两个后台管家（都不阻塞回复）
```python
await settle_layers(cid, ...)          # ① 层1超预算 → layer1_from 往后挪（纯计算，层1占预算70%）
await summarizer.maybe_schedule_summary(cid)  # ② 层2超预算 → 后台压摘要
```
- settle_layers：纯计算不调模型。
- 摘要：`create_task` 后台跑不 await；判据只有一条"层2超预算"；**分段摘要不回炉**（old_summary 只作背景，产出新段追加，订单号这类事实只压一次不被磨掉）；`_running` 字典防抖 + TOCTOU 二次检查；失败只 log 不重试（下一轮重来）。

### 生命周期闭环
```
第N轮 → runtime 带出 summary+两锚点 → main_agent 拼窗口(摘要+半压+原文) → 调LLM(前缀命中)
     → 轮末 settle_layers 层1降级 / maybe_schedule 层2压摘要 → 下轮锚点已更新，自动"老了就糊"
```

## 十三、两级过滤 + 指代消解 + 上下文预算

三条支线共同套路：**都是"LLM 结构化输出 + 出错兜底"**，但兜底方向因"关的性质"而异。

### 1. selfcheck.py：语义闸（两级过滤的另一半）
`retrieve_knowledge` 里有两道闸，顺序"先便宜后贵"：
1. **机械闸**（confidence 四信号加权，纯计算零模型调用）：分数低于阈值 → 拒答 `retrieval_low_conf`
2. **语义闸**（selfcheck，LLM 读证据判断够不够）：`useful=false` → 拒答 `self_check`

**为什么分两级**：机械闸看的是"分数的形状"（top1分/margin/命中数），不知道内容答不答得上——分数高但全命中无关内容照样放行。语义闸补这个盲区，真读一遍。

**fail-safe（核心）**：模型异常时按"证据不足"**默认关门拒答**，不按"够用"放行——闸的职责是拦证据撑不住的回答，它挂了就无从判断，放行=把没过闸的内容送去生成可能编假政策；判不足最多兜底话术+走人工，代价小得多。
> 兜底方向对比：selfcheck 挂了**默认关门**（安全闸），coref 挂了**默认放行原句**（只是优化）——兜底方向取决于这道关的性质。

### 2. coref.py：指代消解 + 口语归一
图第一个节点 `resolve_reference` 调用，吃"最近历史 + 用户这句"，补成完整问句：
「这个能退吗」+上文蓝牙耳机 → 「蓝牙耳机还能申请退货吗」。
**核心价值**：让下游（意图/检索）不用理解上下文——"理解上下文"在入口节点一次性消化成完整句，下游只吃 `resolved_query`。

提示词两条反直觉规则（度的把握）：
1. 指代指向**订单**时，必须带**订单号**（同商品多单，只给商品名锁不到）。
2. 问**通用规则**（"支持花呗分期吗"）时，别把上文订单号硬塞（塞了检索反而查不到通用政策）。

### 3. budget.py：上下文预算（峰值 vs 稳态）
lifespan 启动自检调用，算滑窗能用多少 token（memory 的 `window_budget` 依赖它）。

| | 峰值 turn_peak_tokens() | 稳态 history_per_turn() |
|---|---|---|
| 是什么 | 本轮跑起来的瞬时占用 | 本轮沉淀进历史后的占用 |
| 为什么 | ReAct 每步的 AI+工具结果同时挂着喂下一步 | 层1边界挪后，大块工具结果被压成一行 |
| 用在哪 | 自检"这一轮跑得起来吗" | 滑窗"多少轮不被裁掉" |

拿峰值乘轮数 = 给系统承诺不会出现的状态留位置（历史里的消息早被压扁了）。
**滑窗预算 = min(轮数项, 窗口项)**：`轮数项 = N×稳态`（想留 N 轮倒推），`窗口项 = W − 固定开销 − 峰值`（扣完成本实际匀得出的）。`room≤0` → `healthy=False` 启动报警。
**窗口大小本地查表** `_KNOWN_WINDOWS`（/v1/models 拿不到窗口，键=模型名小写前缀最长匹配），查不到给保守值 32K——宁可估小也别撞墙。
