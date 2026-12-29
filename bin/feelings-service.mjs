#!/usr/bin/env node
/** 启动通用情绪服务：node bin/feelings-service.mjs。环境变量见 docs/PROTOCOL.md。 */
import { createFeelingsService, createOpenAiCompatibleProvider } from '../lib/service.js';
import { createServiceServer } from '../lib/server.js';

const env = process.env;
const provider = env.FEELINGS_LLM_BASE_URL && env.FEELINGS_LLM_MODEL
  ? createOpenAiCompatibleProvider({ baseUrl: env.FEELINGS_LLM_BASE_URL, apiKey: env.FEELINGS_LLM_API_KEY || '', model: env.FEELINGS_LLM_MODEL })
  : null;
const service = createFeelingsService({ file: env.FEELINGS_DATA_FILE || '', provider });
const server = createServiceServer({ service, token: env.FEELINGS_TOKEN || '' });
const port = Number(env.FEELINGS_PORT) || 37650;
const host = env.FEELINGS_HOST || '127.0.0.1';
server.listen(port, host, () => console.log(`dsh-feelings service listening on http://${host}:${port} (model provider: ${provider ? 'openai-compatible' : 'rules-only'})`));
const stop = () => { try { service.close(); } catch {} server.close(() => process.exit(0)); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
