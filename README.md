# dsh-feelings（私有开发版）

从 qq-bridge 抽出的情绪评估与心事记忆内核，外加第一版 DSH Host 包装（本地私有，不发布）。

## 模块

- `lib/feelings.js`：10 种带原因的残留情绪（worry / hurt / anger / joy / tenderness / guilt / gratitude / pride / relief / awe）、episode 心事账本、衰减/更新/叙事渲染
- `lib/appraisal.js`：评估 prompt、严格 JSON schema、解析清洗、应用到情绪，以及可替换的 provider 接口 `createAppraiser({ name, ask(promptText, opts) })`
- `lib/outbound-filter.js`：出口滤网（仅删未请求的求助/热线播报分句，明确求助时放行）
- `index.js`：DSH Host 插件入口（`systemPrompt.section` 注入“此刻心里”；目前是规则版即时推导）

## 测试

```powershell
node test/feelings.test.mjs
node test/appraisal.test.mjs
node test/outbound-filter.test.mjs
```

## 后续（未完成）

1. 用本地 DSH 模型做异步评估 provider（`createAppraiser` 已有插槽）
2. 影子双跑通过后再切掉 qq-bridge 里的重复调用
3. 只在本机私有开发，不建远端、不公开
