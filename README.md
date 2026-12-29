# dsh-feelings（私有开发版）

从 qq-bridge 抽出的情绪评估与心事记忆内核，外加第一版 DSH Host 包装（本地私有，不发布）。

## 模块

- `lib/feelings.js`：10 种带原因的残留情绪（worry / hurt / anger / joy / tenderness / guilt / gratitude / pride / relief / awe）、episode 心事账本、衰减/更新/叙事渲染
- `lib/appraisal.js`：评估 prompt、严格 JSON schema、解析清洗、应用到情绪，以及可替换的 provider 接口 `createAppraiser({ name, ask(promptText, opts) })`
- `lib/outbound-filter.js`：出口滤网（仅删未请求的求助/热线播报分句，明确求助时放行）
- `index.js`：DSH Host 插件入口（`systemPrompt.section` 注入“此刻心里”；规则版即时兜底 + 后台 DSH `llm.stream()` 情境评估）
  - `lib/service.js` + `lib/server.js` + `bin/feelings-service.mjs`：**平台无关情绪服务**（HTTP 接口、本地账本、provider 可换），供 qq-bridge、微信 bot、OpenAI 兼容代理等薄转接头接入；协议见 `docs/PROTOCOL.md`
  - `adapters/openai-proxy.mjs` + `bin/feelings-openai-proxy.mjs`：**OpenAI 兼容情绪代理**（第一根真实外部转接头）——任何能改模型地址的宿主指过来就自动 ingest/context/outbound-filter；说明见 `adapters/README.md`

## 测试

```powershell
node test/feelings.test.mjs
node test/appraisal.test.mjs
node test/outbound-filter.test.mjs
  node test/service.test.mjs
  node test/openai-proxy.test.mjs
```

## 配置（`cordis.patch.yml`）

- `enabled`：总开关
- `sessionIds` / `agentPresets`：点名哪些会话或角色预设生效；**默认两个都空且 `allSessions:false`，即不碰任何会话**
- `provider` / `model` / `reasoningEffort`：后台情境评估用的 DSH 模型路线（默认 `deepseek-official/deepseek-flash`，`low`）
- `modelEnabled:false`：只跑规则版，不调用模型
- `inject:false`：只记录不注入“此刻心里”
- `persist:true` / `storageFile:"default"`：启用本地账本，默认写 `~/.dsh/feelings/ledger.json`
- `useSettingsFile:true` / `settingsFile:"default"`：首次启动自动生成 `~/.dsh/feelings/config.json`，以后用户直接改这个文件即可，下一条消息生效，不需要改 YAML 或重启

### 用户设置文件（`~/.dsh/feelings/config.json`）

```json
{
  "enabled": true,
  "allSessions": false,
  "sessionIds": [],
  "agentPresets": [],
  "provider": "deepseek-official",
  "model": "deepseek-flash",
  "reasoningEffort": "low",
  "persist": true,
  "storageFile": "default"
}
```

- 要启用某个会话：把会话 id 填进 `sessionIds`（例如 `["session-..."]`）
- 要全部启用：`allSessions:true`（不建议一上来全开）
- 暂停：`enabled:false`；不注入只记录：`inject:false`
- 清空记忆：停用插件后删除 `~/.dsh/feelings/ledger.json`（或只删其中某个会话）

## 当前限制

- 模型评估是后台异步的，当前这轮提示可能先用规则版，下一轮才用模型校正结果
- 插件状态只在当前进程内按会话推导，重启从会话消息重算；还没做独立持久账本
- 没有 UI 面板；出口滤网仍在 qq-bridge 里，还没搬进插件
