#!/usr/bin/env node
/** 启动 OpenAI 兼容情绪代理：任何支持自定义模型地址的宿主把 base_url 指到本服务。 */
import { createOpenAIProxy } from '../adapters/openai-proxy.mjs';
import { createFeelingsService, createOpenAiCompatibleProvider } from '../lib/service.js';

const env = process.env;
const upstreamBaseUrl = env.UPSTREAM_BASE_URL || env.OPENAI_BASE_URL || '';
if (!upstreamBaseUrl) {
  console.error('缺少 UPSTREAM_BASE_URL（上游 OpenAI 兼容 base_url，例如 http://127.0.0.1:11434/v1）');
  process.exit(2);
}
const provider = env.FEELINGS_LLM_BASE_URL && env.FEELINGS_LLM_MODEL
  ? createOpenAiCompatibleProvider({ baseUrl: env.FEELINGS_LLM_BASE_URL, apiKey: env.FEELINGS_LLM_API_KEY || '', model: env.FEELINGS_LLM_MODEL })
  : null;
const service = createFeelingsService({ file: env.FEELINGS_DATA_FILE || '', provider });
const server = createOpenAIProxy({
  upstreamBaseUrl,
  upstreamApiKey: env.UPSTREAM_API_KEY || '',
  upstreamModel: env.UPSTREAM_MODEL || '',
  service,
});
const port = Number(env.FEELINGS_PROXY_PORT) || 37652;
const host = env.FEELINGS_PROXY_HOST || '127.0.0.1';
server.listen(port, host, () => console.log(`dsh-feelings OpenAI proxy on http://${host}:${port}/v1/chat/completions -> ${upstreamBaseUrl}`));
const stop = () => { try { server.feelingsService?.close?.(); } catch {} server.close(() => process.exit(0)); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
