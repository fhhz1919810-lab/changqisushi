'use strict';

const ai = require('../ai');
const llm = require('../llm');
const lines = require('../lines');
const { sendJson, fail, requireUser, readJson } = require('../http');
const runtime = require('../runtime');

/* 浏览器不再持有 Key；模型请求由服务端用品类线路配置代发 */
async function chat(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const task = String(body.task || 'draft');
  if (!['analyze', 'ideas', 'genre', 'writingPrompt', 'style', 'draft'].includes(task)) {
    fail(400, '任务类型不对', 'bad_task');
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (!messages.length) fail(400, '没有对话内容', 'empty_messages');
  const opts = {
    maxTokens: body.maxTokens,
    temperature: body.temperature,
    retryPerRequest: 0,
  };
  const started = Date.now();
  const tokV = (n, floor) => Math.max(Math.ceil((n || 1200) * 3), floor);

  try {
    if (body.stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const push = (event, data) => {
        res.write('event: ' + event + '\n');
        res.write('data: ' + JSON.stringify(data) + '\n\n');
      };
      try {
        const result = await ai.withFallback(user.id, task, (provider) => llm.chatStream(provider, messages, {
          ...opts,
          maxTokens: tokV(body.maxTokens, 3000),
          onDelta: (delta, full) => push('delta', { text: delta, full }),
        }));
        push('done', { ok: true, content: result.content, ms: Date.now() - started,
          providerId: result.providerId, modelName: result.modelName, providerLabel: result.providerLabel });
        runtime.bump('ai_calls', 1);
      } catch (err) {
        push('error', { ok: false, reason: err.reason || err.message });
      } finally {
        res.end();
      }
      return;
    }

    const result = await ai.withFallback(user.id, task, (provider) => llm.chatOnce(provider, messages, {
      ...opts,
      maxTokens: tokV(body.maxTokens, 3000),
    }));
    runtime.bump('ai_calls', 1);
    sendJson(res, 200, {
      ok: true, content: result.content, ms: Date.now() - started,
      providerId: result.providerId, modelName: result.modelName, providerLabel: result.providerLabel,
    });
  } catch (err) {
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

module.exports = { chat };
