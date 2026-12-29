# 通用情绪服务协议（任何宿主）

目标：情绪内核只写一次，各宿主只写一个很薄的转接头。这里没有任何 QQ/微信/DSH 专用逻辑；QQ 机器人、微信 bot、桌宠、网页应用、游戏 NPC、语音助手，只要能发 HTTP 请求或引用 JS 模块，就能让自家角色拥有“带原因的情绪和未完结的心事”。下面把 QQ/微信只当例子。

## 1. 抽象事件

不绑定 QQ、微信、DSH；所有平台都把消息转成这个形状：

```json
{
  "platform": "qq",
  "conversationId": "private:2845006989",
  "messageId": "可选",
  "senderId": "可选",
  "isOwner": true,
  "text": "我最近真的不想活了，活着好累",
  "timestamp": 1798559267461
}
```

- `platform` + `conversationId` 唯一确定一个会话（同一个人在不同平台的账互不混）。
- 只对 `isOwner !== false` 的消息记她的情绪；别人的话可传 `isOwner:false`，会被忽略。
- 平台符号/语音/图片里的文字先由转接头提取成 `text` 再发；只发纯文本也可以。

## 2. 三个必须的调用

### 收到主人消息：`POST /v1/ingest`
```json
{ "event": { ... }, "waitModel": false }
```
- 立即按规则更新心情/心事；若服务配置了模型 provider，会后台再评估一次（默认异步）。
- `waitModel:true`：等模型评估回来再返回（最慢约 `timeoutMs`，适合愿意慢半拍换更准的场景）。

### 拼提示词前：`POST /v1/context`
```json
{ "event": { "platform": "qq", "conversationId": "private:2845006989" } }
```
返回：
```json
{ "ok": true, "conversationKey": "qq:private:2845006989", "prompt": "【你此刻心里（这不是台词，不用硬演，也不用全说出来）】你心里还悬着——……\n\n" }
```
没情绪/没事时 `prompt` 是空字符串，原样拼到系统提示或上下文即可，不要额外逼角色演。

### 发送前：`POST /v1/outbound`
```json
{ "event": { "platform": "qq", "conversationId": "private:2845006989" }, "text": "……太难受就打12356。" }
```
返回过滤后的 `{ "text": "……", "removed": ["……打12356"] }`；主人明确问热线/医生/求助渠道时原样放行。

## 3. 管理与其它
- `POST /v1/state`：查看某会话当前心情和心事（做设置页/调试工具用）
- `POST /v1/reset`：清空某会话（用户行使删除权）
- `POST /v1/flush`：等所有未完成模型评估
- `GET /health`：存活检查
- 配了 `FEELINGS_TOKEN` 时所有请求带 `Authorization: Bearer <token>`。

## 4. 启动本地服务
```powershell
cd dsh-feelings
node bin/feelings-service.mjs
```
环境变量：
- `FEELINGS_PORT`（默认 37650）、`FEELINGS_HOST`（默认 127.0.0.1，建议保持本机）
- `FEELINGS_DATA_FILE`：本地账本 JSON 路径（不设=仅内存；建议设置在宿主自己的数据目录）
- `FEELINGS_TOKEN`：本地接口口令（可选）
- `FEELINGS_LLM_BASE_URL` / `FEELINGS_LLM_MODEL` / `FEELINGS_LLM_API_KEY`：任意 OpenAI 兼容 `/chat/completions` 端点（本地 Ollama/vLLM 也能用）；不设则仅规则版
- 代码内也可通过 `createFeelingsService({ provider: { name, ask(prompt) } })` 接任何模型，provider 只需要一个 `async ask(prompt) => text`。

## 4.5 进程内引用（JS/TS 宿主最省事）

```js
import { createFeelingsService } from '@local/dsh-feelings/service';
const feelings = createFeelingsService({ file: './data/role-a-feelings.json' });

// 收到用户消息（isOwner 可按宿主关系模型设置）：
await feelings.ingest({ platform: 'my-app', conversationId: 'chat-42', text: userText, timestamp: Date.now() });
// 拼给模型的系统/上下文：
const { prompt } = feelings.context({ platform: 'my-app', conversationId: 'chat-42' });
// 发送回复前：
const { text } = feelings.filterOutbound({ platform: 'my-app', conversationId: 'chat-42' }, replyText);
```

任何宿主只需在自己的“收消息 / 拼上下文 / 发消息”三个钩子里调这三下；没有生成回复的宿主可只接 ingest/context/state。

## 5. 具体宿主转接头示例（都只是例子）

### qq-bridge
在它现有的这些点各加一次 HTTP 调用（约几十行）：
1. `appendSocialV2Message` 收到主人消息后 → `POST /v1/ingest`
2. 拼 `buildWakePromptV2` 的 `slimBase` 时 → 把 `/v1/context` 的 `prompt` 放在 `feelingsText()` 的位置
3. `sendMessagesV2` 发出前 → 每条文本 POST `/v1/outbound`，发送返回的 `text`
4. 如果不想换掉桥接现有内置情绪，可以把现有 `her-feelings/her-appraisal/her-outbound-filter` 直接换成 `dsh-feelings` 的 `lib/*.js`（本来就是同一份内核抽出来的）；适配器只负责 HTTP/函数接线。

### 微信 bot（Wechaty/Gewechat/onebot 类 / 其它框架）
同样三处：
- 收消息回调 → 提取文本 → `ingest`（群聊里只对主人发的话 `isOwner:true`，其他人 `false`）
- 构造 LLM 请求前 → `context` → 把 prompt 塞进 system/开发者消息末尾（位置尽量靠前，别跟角色规则混成一段）
- 发送回复前 → `outbound` → 过滤后再交给微信框架发
如果框架支持自定义 OpenAI `base_url`，更省事：做一个 OpenAI 兼容代理（约 100 行 Node http 服务），在 `/v1/chat/completions` 里自动完成这三步，bot 代码一行不用改。

## 6. 边界与隐私
- 服务默认只监听 `127.0.0.1`，账本只写本地文件；不要把 `FEELINGS_PORT` 暴露到公网；如必须远程，至少开 `FEELINGS_TOKEN` 并放可信反向代理后面。
- provider 收到的是对话上下文和评估 prompt；用云端模型前告知用户；本地模型（Ollama/vLLM 兼容端点）可完全离线。
- 这是情绪评估与心事记忆层，不是真的意识/临床诊断；不读取无关隐私，只处理转接头明确发来的文本。
- 规则版只做兜底；中文反话、引用、转述、混合情绪建议接模型 provider。
