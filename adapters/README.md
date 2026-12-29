# adapters —— 平台转接头

## OpenAI 兼容情绪代理（第一根真实转接头）

`adapters/openai-proxy.mjs` / `bin/feelings-openai-proxy.mjs`

适用对象：**任何支持自定义 OpenAI 兼容 `base_url` 的宿主/机器人/应用**——不限于 QQ、微信，桌宠、网页应用、游戏 NPC、语音助手都可以。宿主一行代码不用改，只把模型地址指到本代理。

### 启动

```powershell
cd dsh-feelings
$env:UPSTREAM_BASE_URL = "http://127.0.0.1:11434/v1"   # 任意 OpenAI 兼容上游（也可用云端）
$env:UPSTREAM_API_KEY = "sk-..."                       # 上游 key（如需要）
$env:UPSTREAM_MODEL = ""                               # 空=沿用宿主的 model 名；填了=统一覆盖
$env:FEELINGS_PROXY_PORT = "37652"                     # 默认 37652，127.0.0.1
$env:FEELINGS_DATA_FILE = "C:\path\to\feelings.json"   # 可选：本地情绪账本持久化
node bin/feelings-openai-proxy.mjs
```

宿主的模型配置改为：
- base_url：`http://127.0.0.1:37652/v1`
- path：`/chat/completions`
- model：按上游填（或代理设了 UPSTREAM_MODEL 时随意）

### 代理自动做的事（无需宿主改逻辑）

收到 `POST /v1/chat/completions` 后：
1. 取最后一条 `user` 消息文本喂给情绪服务 `ingest`（规则即时；若设了 `FEELINGS_LLM_BASE_URL/FEELINGS_LLM_MODEL`，再后台用该模型评估）
2. 若该会话有未散的情绪，prepend 一条 `system` 消息“你此刻心里……”到上游请求
3. 转发上游（非流式）
4. 回复里的 `choices[].message.content` 过 `filterOutbound`：删掉未被请求的热线/专业医生播报分句
5. 返回；宿主请求 `stream:true` 时，把完整结果合成为标准 SSE 分片（可见内容已过滤）

### 多会话/多用户怎么区分
在宿主请求头里带：
- `x-conversation-id: <会话/存档ID>`（不带则用 body 的 `user`，再没有则用 default）
- `x-platform: <任意标签>`（默认 `openai-proxy`）
- `x-is-owner: false`（群聊/多人场景里非主人发言时，不记情绪；默认 true）

### 明确限制
- 上游统一非流式调用；宿主要求流式时是“答完一次性合成 SSE”，不是逐字实时，首字延迟会变大
- 还只转发文本聊天；图片/工具调用、多模态 content 数组会原样透传但代理只用文本块做情绪
- 后台评估若配置了 `FEELINGS_LLM_*`，会与上游分开计费/耗时；不配则只有规则版
- 代理默认监听 127.0.0.1，无鉴权；不要直接暴露公网。若需跨机，放可信反代并加访问控制
- 这是情绪评估/心事层，不是真意识或医疗建议
