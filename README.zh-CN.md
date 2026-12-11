# LEMON

**契约驱动的多智能体框架：构建每一条断言都能回溯到原文的医学知识图谱。**

[English](README.md) · [MIT License](LICENSE)

LEMON 把一份文献名单变成一张**双层知识图谱**：上层是实体与关系，下层是逐字证据账本。每条保留的断言都能定位到源 chunk 的一段原文；每条被拒绝的候选都按原因登记；图谱对决策任务的作用可以用四个对照臂独立检验。

参考实例是肺癌影像图谱 **LCI-KG**（11,219 篇文献、3,079 节点、25,939 边、94,111 条证据）。本仓库包含框架本体、本体包（18 类实体、7 族 23 种关系、43 份关系契约、3,410 条地名词典），以及一个可离线跑通的小型合成语料。

> 论文使用的 LCI-KG 冻结语料与验证数据**不在本仓库**：全文受出版社条款限制。这里给的是方法与机器，外加一个可运行的演示。

---

## 三条设计原则

1. **只有一层按语料规模调用模型。** 采集、刻画、质控、物化都是确定性程序，重跑可复现、成本可预测。唯一调用模型的是 L2 抽取。
2. **契约取代自由提示词。** 每份关系契约固定头/尾实体类型、方向、判定标签、必返回字段与提示词模板。一个模型调用 = 一个 chunk × 一份契约。
3. **质量是流程的一部分。** 门槛是机器可判定的；任一道不过，运行中止，不把有问题的图谱写进成品目录。

三条不可妥协的规则：

- 拒绝必须归因：`保留 + 拒绝 = 进入数`，静默丢弃被明确禁止。
- 人工环节是一等公民：每条待补文献必须有终态，不允许静默留空。
- 模型调用全部入账本，失败也留痕。

---

## 架构

```mermaid
flowchart LR
  BIB[文献名单] --> A1[A1 装载]
  A1 --> A2[A2 筛选]
  A2 --> A3[A3 获取]
  A3 -->|未获取| A4[A4 人工补充]
  A3 --> A5[A5 语料与分块]
  A4 --> A5
  A5 --> B1[B1 文献计量]
  B1 --> B2[B2 主题发现]
  B2 --> B3[B3 模块 M1-M5]
  B3 --> B4[B4 本体与契约]
  B4 --> L1[L1 路由]
  L1 --> L2[L2 契约抽取<br/>唯一调模型]
  L2 --> L3[L3 逐字校验<br/>断言裁决]
  L3 --> L4[L4 聚合<br/>置信档 + 证据账本]
  L4 --> V[V 四臂验证]
```

三层对应论文的三层：**文献采集层**（A1–A5）、**领域刻画层**（B1–B4）、**多智能体知识构建层**（L1–L4，分抽取与校验两个阶段）。

---

## 快速开始

要求：Node.js 18 或更高。无依赖、无构建、无需 API 密钥。

```bash
git clone https://github.com/baibitinghe/LEMON.git
cd LEMON

node src/cli.mjs doctor --config configs/demo.json
node src/cli.mjs plan   --config configs/demo.json
node src/cli.mjs run    --config configs/demo.json
node test/unit.mjs
node test/smoke.mjs
```

演示在 13 篇合成文献上跑完整条管线，34 道门槛全部通过，典型输出：

```text
43 nodes / 60 edges / 74 evidence records
(M1 40, M2 7, M3 17, M4 5, M5 5)
gates: 33/33 passed
```

第二次运行幂等：`nodes +0, edges +0, evidence +0`。

再做四臂验证：

```bash
node src/cli.mjs validate bank   --config configs/demo.json
node src/cli.mjs validate arms   --config configs/demo.json
node src/cli.mjs validate run    --config configs/demo.json
node src/cli.mjs validate score  --config configs/demo.json
node src/cli.mjs validate inject --config configs/demo.json
```

> **演示使用 `mock` 提供方。** mock 不是语言模型：它从提示词的原文里找一句同时包含两个候选端点的句子，原样作为 `evidence_span`。它的用途是离线、确定性地检验契约、逐字校验与评分管线；它的准确率是管线自检，**不是科研结果**。四臂 mock 对同一道题故意给出相同答案，因此测得的臂间差异恰好为 0。

---

## 产物

| 层 | 目录 | 主要产物 |
|---|---|---|
| A1 | `A1_ingest/` | `records.jsonl`、`ingest_report.json` |
| A2 | `A2_screen/` | `screened.jsonl`、`screening_rejected.jsonl`、`screening_report.json` |
| A3 | `A3_fetch/` | `fetched.jsonl`、`fetch_report.json` |
| A4 | `A4_recovery/` | `worklist.csv`、`decision_ledger.jsonl`、`recovery_report.json` |
| A5 | `A5_corpus/` | `papers.jsonl`、`chunks.jsonl`、`corpus_report.json` |
| B1–B4 | `B1_*`–`B4_*` | 计量、主题、模块、本体快照与契约 |
| L1–L4 | `L1_*`–`L4_*` | 路由、原始断言、校验后断言、节点/边/证据 |
| V | `V_validation/` | 四臂提示词、逐题结果、评分报告、注入报告 |

**双层结构**：

- **知识层**：规范化实体与关系；每条边带 Beta 后验、置信档（`core` / `extended` / `candidate`）、冲突标记、主张论文集合。
- **证据层**：每条保留断言一条记录，含逐字 span、chunk 定位、论文、模块、章节、判定（`ASSERTED` / `DISCUSSED`）、确定度、上下文与证据等级。

一条边不是"关系为真"的断言，而是"语料支持该关系，且支持材料附在后面"的断言。

---

## 契约与校验

一份契约是一个 JSON 文件，也是委派给抽取智能体的最小单位。它固定：

- 头/尾实体类型与方向；
- 允许的判定标签；
- 必返回字段（必须包含 `evidence_span`）；
- 提示词模板。

路由是确定性的：一个 chunk 只有在同时含有头类型和尾类型的词典命中时才会送给某份契约；越具体的契约优先。

校验按顺序执行：

1. 两个端点都能解析为声明类型下的词典词；
2. 头 ≠ 尾；
3. 存在证据 span；
4. span **逐字**出现在源 chunk 中；
5. span 同时提到两个端点；
6. 判定标签合法，且与 rationale 一致；
7. 同一 `(head, relation, tail, chunk)` 不重复。

失败项全部写入 `triples_rejected.jsonl`，带原因。

**置信档**（不是临床证据等级）：

```text
posterior = Beta(1 + n_eff, 1 + m_eff)
tier = core       if 5th percentile >= 0.80
       extended   if 5th percentile >= 0.50
       candidate  otherwise
```

论文按 `(第一作者, 期刊, 两年桶)` 聚类，每个簇只取最强成员。这是**独立性代理**，代码里明确标注。

---

## 验证臂

| 臂 | 含义 |
|---|---|
| **A** | 闭卷：只给病例与选项 |
| **E** | 无关等长：另一病例的匹配块，按长度选最接近的 |
| **G** | 指南裸文本：相关指南记录以原文给出 |
| **K** | 图谱结构化：按选项分组，标注每条适用条件对本患者成立/不成立 |

四臂共用同一开头、问题与输出格式，只改证据块；`validate arms` 会打印 G−K、E−K 的长度差，而不是隐藏它。

评分用配对 McNemar 精确检验与 Wilson 区间；`validate inject` 做两段式完整性检查（逐字落位 + 记录指纹注册表）；`validate nli` 与 `validate citations` 提供审计脚手架。

---

## 用在自己的语料上

1. 把文献导出放到 `in/bibliography.csv`（或 `.jsonl`）。识别 `title`、`doi`、`eid`、`year`、`journal`、`authors`、`abstract`、`fulltext`、`doc_type`、`language`、`keywords`、`oa`。
2. 复制 `configs/lci-kg.example.json` 为 `configs/mine.json`，改路径。
3. `doctor` → `run`。
4. 若人工补充门槛阻塞，打开 `A4_recovery/worklist.csv` 填 `state/by/at/note`，另存为台账后重跑。
5. 生产级刻画（BERTopic、c-TF-IDF、networkx 战略图）用 `command` stage 替换 B1–B3，输出 schema 不变。详见 [docs/PIPELINE.md](docs/PIPELINE.md)。

框架会注入 `KG_ROOT`、`KG_OUT_DIR`、`KG_IN_DIR`、`KG_INPUT`、`KG_STAGING_DIR`、`KG_LEDGER`，不改动你的脚本。

---

## 目录

```text
src/
  cli.mjs  config.mjs  orchestrator.mjs  gates.mjs  ontology.mjs
  incremental.mjs  report.mjs  util.mjs
  llm/         client.mjs（OpenAI 兼容 + 确定性 mock）、ledger.mjs
  stages/      acquisition.mjs、characterisation.mjs、construction.mjs、human.mjs、command.mjs
  validation/  bank、arms、run、score、inject、nli、citation
assets/
  ontology/ontology.json          18 类实体、23 种关系、7 族
  ontology/contracts/*.json       43 份关系契约
  gazetteer/gazetteer.jsonl       3,410 条
  prompts/                        指南推荐抽取提示词
configs/
  demo.json                       离线可运行
  lci-kg.example.json             生产形态示例
examples/                         合成文献名单 + 12 题题库
docs/                             架构、管线、契约、配置、验证
test/                             unit（15 项）+ smoke（45 项）
```

---

## 边界

**已实现**：13 段管线、确定性 stage、可续跑抽取、幂等重跑；43 份契约与 3,410 条词典；逐字校验、拒绝账本、Beta 置信档、冲突标记、倒排索引；人在环与阻塞门槛；四臂验证、配对评分、注入检查、NLI/引用审计脚手架。

**明确不声称**：

- 本仓库**不**复现论文的 LCI-KG 数字；语料不随仓库分发。
- B1–B3 是小型参考实现；生产栈通过 `command` 适配。
- mock 不是模型，不能产出科研结果。
- NLI 与 Crossref 审计需要真实模型和网络。
- 单次模型调用仍可能返回"逐字但不支持该断言"的 span；论文中的 200 边人工审计就是为此设计的，不在此仓库范围内。

---

## 许可

MIT，见 [LICENSE](LICENSE)。引用见 [CITATION.cff](CITATION.cff)。
