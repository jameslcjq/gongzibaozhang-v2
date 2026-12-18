# raw_json / rawValues 消费者盘点

对应《已实施-工资本地主本改造》阶段 0.2。目的:确认本地三张表快照(不含一体化内部字段
hold\*/sf\*/saltype_\*/agency_\* 等)写入历史工资信息表后,每个消费者都有等价来源或可用回退。

范围:`history_salary_records.raw_json`(经 `HistorySalaryRecord.rawValues` 暴露)与
`history_salary_periods.raw_complete`。**不含**报账模块的 `raw_json`(发票/直付,与工资无关,
见 mobileInvoiceSyncService / integratedDirectPaymentSyncService)。

## 结论

**无阻塞缺口。** 展示层本身已内置"raw → values → 记录字段"的三级回退链,只要本地快照写全
`values_json`(按列名)与 `field_configs_json`(列配置),历史页在切换前后表现一致。
唯一降级项是记录详情抽屉里的「原始字段」列表,可通过用本地列名充当 code 写入 rawValues 消除。

## 逐个消费者

### 1. historySalaryFieldDisplayValue —— 主消费者(展示取值)

`app/src/shared/historySalary.ts:130`

历史工资页每个单元格的取值函数。取值顺序:

1. 引用型字段(`field_disptype === '005'` 或 code 以 `_id` 结尾):依次试
   `${code}_codename`、`${base}_codename`、`${code}_name`、`${base}_name`、`code`
   —— 例如 `saltype_id` → `saltype_codename` / `saltype_name`;
2. 普通字段:`rawValues[column.code]`;
3. **回退 `record.values[column.name]`**;
4. 再回退到记录固有字段:`agency_id`→单位名称、`name`→姓名、`ic_id`→身份证、
   `saltype_id`→工资类别、`month`→月份。

**本地快照对策**:第 3 级回退即为兜底。本地快照的 `values` 以**列名**为键写入,
`field_configs_json` 用本地三张表列序生成(code 用本地列名),使 `column.code` 与
`values` 键一致,第 2、3 级同时命中。第 4 级覆盖了引用型字段中最关键的几个。

风险:低。需在阶段 1 回归中验证本地快照月份的历史页渲染。

### 2. resolveHistoryBudgetCategoryLabel —— 预算归类

`app/src/shared/historyBudgetComparison.ts:160`,调用点 `historyBudgetComparison.ts:350`

读 `saltype_name` → `saltype_codename` → **回退 `salary_category`**。

**本地快照对策**:已有回退(1.92 版为修正"纯代码类别"引入)。本地快照的
`salary_category` 取「工资类别名称」列(如 `006事业退休`),含"退休"关键字,归类正确。

风险:无。既有回退直接覆盖,且已有单元测试钉住。

### 3. rawDetails —— 记录详情「原始字段」列表

`app/src/renderer/src/components/HistorySalaryPage.vue:62`

遍历 `record.rawValues` 全部键值,按 fieldColumns 的 code 映射列名后排序展示。
纯展示用途,无业务计算依赖。

**本地快照对策**:若 rawValues 为空,该列表为空(功能降级,不影响正确性)。
建议本地快照将本地行以**列名为 code** 写入 rawValues,该列表即可正常显示。

风险:低(降级而非错误)。

### 4. rawComplete —— 原始数据完整性提示

`historySalary.ts:96/360/398`、`HistorySalaryPage.vue:367/459`

`history_salary_periods.raw_complete` 标记该月是否已取回完整原始行;为 0 时页面提示
"原始数据不完整"。同步流程会重取 `raw_complete = 0` 的月份(`historySalary.ts:360`)。

**本地快照对策**:本地快照月份须置 `raw_complete = 1`,**否则会被同步流程误判为
"待补取"并尝试从一体化重新拉取,可能覆盖本地快照。** 这是本盘点发现的唯一真实陷阱,
阶段 1 实现时必须处理(结合新增的 `snapshot_source = 'local'` 一并判定:
本地来源月份不参与一体化重取)。

风险:**中 —— 已识别,阶段 1 必做项。**

### 5. buildHistorySalarySnapshotRecord —— 写入侧(非消费者)

`app/src/main/services/historySalarySnapshot.ts:54`

一体化导出 → 快照记录的构造器,`rawValues: { ...row }` 原样保存一体化行。
其 `rawValue()` 辅助函数已支持中英文双候选(如 `agency_code` / `单位编码`、
`ic_id` / `证件号码`),**本地行同样可复用该构造器**,只需传入本地列配置。

阶段 1 倾向:复用此文件新增 `buildLocalSalarySnapshotRecord`,共享
`findHistorySalaryColumnCode` 与 `rawValue` 的容错逻辑,避免两套映射规则漂移。

## 阶段 1 必办清单(由本盘点得出)

1. 本地快照月份置 `raw_complete = 1` 且标记 `snapshot_source = 'local'`;
   **同步流程须跳过本地来源月份的一体化重取**(否则覆盖主本)。
2. `values_json` 以列名为键写入;`field_configs_json` 用本地列序生成,code = 本地列名。
3. `salary_category` 取「工资类别名称」列原值(保留 `006事业退休` 这类含关键字的写法)。
4. rawValues 以本地列名为 code 写入,保住「原始字段」列表。
5. 复用 `historySalarySnapshot.ts` 的容错构造逻辑,不另起一套。
