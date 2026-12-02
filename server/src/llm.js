'use strict';

const runtime = require('./runtime');

class LlmError extends Error {
  constructor(message, reason, status) {
    super(message);
    this.reason = reason || message;
    this.status = status || 0;
  }
}

function normalizeBaseUrl(url) { return String(url || '').trim().replace(/\/+$/, ''); }

function describeStatus(status, bodyText) {
  if (status === 401 || status === 403) return 'Key 无效（' + status + '），检查 API Key 是否填错或已过期';
  if (status === 404) return '接口路径不对（404），检查 baseUrl 是否少了 /v1';
  if (status === 429) return '被限流（429），稍等再试或换一家服务商';
  return '服务商返回 ' + status + (bodyText ? '：' + String(bodyText).slice(0, 160) : '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 单次非流式请求；带超时、错误分类、可恢复错误重试 */
async function chatOnce(provider, messages, opts) {
  const options = opts || {};
  const url = normalizeBaseUrl(provider.baseUrl) + '/chat/completions';
  const body = {
    model: provider.modelName,
    messages,
    temperature: options.temperature ?? 0.7,
    max_tokens: options.maxTokens ?? 2048,
    stream: false,
  };
  if (options.json) body.response_format = { type: 'json_object' };
  const timeout = options.timeout ?? runtime.getConfigNum('requestTimeoutMs', 120000);
  const maxRetry = options.retryPerRequest ?? runtime.getConfigNum('retryPerRequest', 2);
  const baseMs = runtime.getConfigNum('retryBaseMs', 1000);

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetry; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + provider.apiKey,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const reason = describeStatus(res.status, text);
        const err = new LlmError(reason, reason, res.status);
        if (!retryableStatus(res.status) || attempt === maxRetry) throw err;
        lastErr = err;
        await sleep(baseMs * (attempt + 1));
        continue;
      }
      const data = await res.json().catch(() => null);
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof content !== 'string' || !content.trim()) {
        const err = new LlmError('返回体里没有内容', '服务商返回了空内容，换一个模型试试');
        if (attempt === maxRetry) throw err;
        lastErr = err;
        await sleep(baseMs * (attempt + 1));
        continue;
      }
      return { content, ms: Date.now() - started, attempts: attempt + 1 };
    } catch (err) {
      if (err instanceof LlmError && err.status && !retryableStatus(err.status)) throw err;
      if (err.name === 'AbortError') {
        const e = new LlmError('请求超时', '请求超过 ' + Math.round(timeout / 1000) + ' 秒未返回，稍后再试');
        if (attempt === maxRetry) throw e;
        lastErr = e;
        await sleep(baseMs * (attempt + 1));
        continue;
      }
      if (err instanceof LlmError && attempt === maxRetry) throw err;
      if (!(err instanceof LlmError)) {
        const e = new LlmError('网络不通', '无法连到 ' + url + '，检查 baseUrl 与网络');
        if (attempt === maxRetry) throw e;
        lastErr = e;
        await sleep(baseMs * (attempt + 1));
        continue;
      }
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new LlmError('调用失败', '调用模型失败');
}

function retryableStatus(status) {
  return status === 429 || status === 408 || status >= 500;
}

function tryParseJson(text) {
  let s = String(text || '').trim();
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const obj = JSON.parse(s);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: '不是 JSON 对象' };
    return { ok: true, value: obj };
  } catch (err) {
    return { ok: false, error: '无法解析 JSON：' + err.message };
  }
}

/* JSON 任务：解析 + 校验，失败带错误信息重试一次。
   推理模型会把 response_format 的输出预算耗在思考里，因此靠提示词约束 JSON，并放大 token 预算。 */
async function chatJson(provider, messages, validate, opts) {
  const options = opts || {};
  const callOpts = {
    ...options,
    json: false,
    maxTokens: Math.ceil((options.maxTokens || 1200) * 2),
  };
  const first = await chatOnce(provider, messages, callOpts);
  const p1 = tryParseJson(first.content);
  if (p1.ok) {
    const checked = validate(p1.value);
    if (checked.ok) return { value: checked.value, ms: first.ms, attempts: first.attempts || 1 };
  }
  const errText1 = p1.ok ? checked.errors.join('；') : p1.error;
  const retryMessages = messages.concat([
    { role: 'assistant', content: first.content },
    { role: 'user', content: '上一次输出有问题：' + errText1 + '。请重新输出，只输出修正后的 JSON 对象，不要 markdown 代码块，不要解释。' },
  ]);
  const second = await chatOnce(provider, retryMessages, callOpts);
  const p2 = tryParseJson(second.content);
  if (p2.ok) {
    const checked2 = validate(p2.value);
    if (checked2.ok) return { value: checked2.value, ms: first.ms + second.ms, attempts: (first.attempts || 1) + (second.attempts || 1) };
  }
  const errText2 = p2.ok ? checked2.errors.join('；') : p2.error;
  throw new LlmError('模型输出格式不符合要求',
    '重试一次后仍然失败：' + errText2 + '。可以换一个模型或稍后再试。');
}

/* 流式请求：把增量通过 onDelta 回调吐出，返回完整文本 */
async function chatStream(provider, messages, opts) {
  const options = opts || {};
  const url = normalizeBaseUrl(provider.baseUrl) + '/chat/completions';
  const timeout = options.timeout ?? runtime.getConfigNum('streamTimeoutMs', 180000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: 'Bearer ' + provider.apiKey,
      },
      body: JSON.stringify({
        model: provider.modelName,
        messages,
        temperature: options.temperature ?? 0.7,
        max_tokens: options.maxTokens ?? 4096,
        stream: true,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const reason = describeStatus(res.status, text);
      throw new LlmError(reason, reason, res.status);
    }
    let full = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop();
      for (const evt of events) {
        for (const line of evt.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let obj;
          try { obj = JSON.parse(payload); } catch (err) { continue; }
          const delta = obj.choices && obj.choices[0] && obj.choices[0].delta && obj.choices[0].delta.content;
          if (typeof delta === 'string' && delta) {
            full += delta;
            if (options.onDelta) options.onDelta(delta, full);
          }
        }
      }
    }
    return { content: full, ms: Date.now() - started };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (err.name === 'AbortError') throw new LlmError('流式请求超时', '生成超过时限，尝试缩短篇幅或换模型');
    throw new LlmError('流式连接中断', '无法连到 ' + url + '，检查 baseUrl 与网络');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { LlmError, chatOnce, chatJson, chatStream, tryParseJson, describeStatus, retryableStatus };
