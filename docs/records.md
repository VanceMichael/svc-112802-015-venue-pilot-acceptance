# 来源资料

每个资料类型对应 `fixtures/` 下同名的 UTF-8 JSON 文件。顶层是记录数组，`id` 是这份来源资料内的行号。
文件中的时间字符串如果含 `Z` 则使用 UTC，其他完整时刻含本地偏移。资料保留各来源分别报告的事实，某个来源版本可能先于另一个来源取得。
不同来源的业务字段按下表对应。空值表示该记录未提供该字段。

| 文件 | 字段说明 |
| --- | --- |
| `pilot.json` | baselineRevision 是馆方确认的预期体验版本，deliverables 是约定阶段与款项上限 |
| `grant.json` | visitorGroups/rooms 是馆方授权使用范围，purpose 区分受控试用和正式运营 |
| `trial.json` | runRef 是馆方登记的现场演练，source 属于实际执行馆，materialRevision 指当次材料 |
| `signoff.json` | observationRef 是馆方认可的原始证据，approvalScope 是某一阶段允许验收的范围。signedAt 为空表示签字尚未取得；site 是见证馆点。 |
| `receipt.json` | signoff 对应采购验收记录，kind 是财务或开放平台的返回结果。 |
| `amendment.json` | pilot、site 与 stage 界定变更作用范围，agreedBy 是分别签认的各方，effectiveAt 是新阶段约定生效时间。 |
