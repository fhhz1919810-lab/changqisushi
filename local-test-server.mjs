import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function reply(res, status, payload, type) {
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8' });
  res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function taskOf(messages) {
  const text = messages.map((m) => m.content).join('\n');
  if (text.includes('"cards"')) return 'cards';
  if (text.includes('"options"')) return 'genre';
  if (text.includes('"structure"')) return 'prompt';
  if (text.includes('"stylePrompt"')) return 'style';
  if (text.includes('"themes"')) return 'analyze';
  return 'draft';
}

function targetOf(messages) {
  const text = messages.map((m) => m.content).join('\n');
  const hit = text.match(/目标字数：(\d+)/) || text.match(/全文约 (\d+) 字/);
  return hit ? Number(hit[1]) : 800;
}

function repeatTo(text, n) {
  let out = '';
  while (out.length < n) out += text;
  return out.slice(0, n);
}

function payloadFor(task, target) {
  if (task === 'analyze') return {
    themes: ['修表铺', '告别', '手艺'],
    angles: ['从一只停摆的表写起', '最后一天的顾客', '工具柜的沉默'],
    emotion: '安静而不舍',
    materials: ['铜制镊子', '玻璃柜台', '走针声'],
    risks: ['直接喊情怀'],
  };
  if (task === 'cards') return {
    cards: [
      { title: '最后一块表', direction: '写修表铺关门前接下的最后一块表。', angle: '从顾客的角度看师傅的手。', hook: '门牌摘下来时，玻璃还在响。', suggestedGenre: '散文', risk: '写成煽情公告' },
      { title: '抽屉里的零件', direction: '写整理工具柜时翻出的旧零件。', angle: '用小物件串起二十年。', hook: '那盒螺丝按年份排着。', suggestedGenre: '短篇小说', risk: '变成流水账' },
      { title: '巷口的新店', direction: '写修表铺隔壁新开的自习室。', angle: '两种时间观的并置。', hook: '早上七点，两种铃声同时响起。', suggestedGenre: '时评', risk: '写成怀旧对比' },
      { title: '不会走的钟', direction: '写一块怎么也修不好的钟。', angle: '故障作为隐喻。', hook: '它停在三点十七分。', suggestedGenre: '散文', risk: '故作神秘' },
    ],
  };
  if (task === 'genre') return {
    options: [
      { genre: '散文', length: 800, why: '适合写日常细节与告别。' },
      { genre: '短篇小说', length: 1200, why: '适合把最后一天写成场景。' },
      { genre: '人物特写', length: 1200, why: '适合把师傅作为主角。' },
    ],
  };
  if (task === 'prompt') return {
    title: ['停摆之前', '最后一块表', '三种时间'],
    coreIdea: '一间旧修表铺关门时，时间怎样被具体的人保存下来。',
    structure: [
      { section: '开场', goal: '写摘门牌的那个早晨', words: Math.round(target / 3) },
      { section: '中段', goal: '写最后一位顾客与那块表', words: Math.round(target / 3) },
      { section: '收尾', goal: '写工具柜合上的声音', words: target - 2 * Math.round(target / 3) },
    ],
    mustInclude: ['铜镊子', '玻璃柜台', '走针声'],
    avoid: ['直接喊情怀', '空泛抒情', '大段议论'],
    hardConstraints: { genre: '散文', person: '第一人称', tense: '过去', targetLength: target },
  };
  if (task === 'style') return {
    analysis: {
      sentenceLength: '短句为主，常在一句里塞进一个具体动作',
      rhythm: '场景推进快，收尾慢',
      person: '第一人称',
      diction: '常用“柜台、镊子、走针、木盒、黄昏”',
      rhetoric: '以物代人，两处借代',
      punctuation: '逗号多，段落短，破折号少',
      taboo: ['不用成语堆砌', '不写感叹号'],
    },
    stylePrompt: '在不违反给定体裁、人称与篇幅要求的前提下，用短句写具体动作，让物件自己说话。每段控制在五句以内，结尾留一个声音。少用形容词，多用动词，避免感叹号与成语堆砌，让情绪藏在细节里。',
  };
  return { content: repeatTo('门口的铃声停了，铜镊子还搁在桌上。', target) };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/v1/models') {
    console.log('GET /v1/models');
    return reply(res, 200, { data: [{ id: 'test-model' }] });
  }
  if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const task = taskOf(body.messages || []);
    const target = targetOf(body.messages || []);
    console.log('POST /v1/chat/completions', task, 'target=' + target, 'stream=' + !!body.stream);
    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const text = repeatTo('门口的铃声停了，铜镊子还搁在桌上。', target);
      for (let i = 0; i < text.length; i += 24) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 24) }, index: 0 }] }) + '\n\n');
      }
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    const data = payloadFor(task, target);
    const content = data.content || JSON.stringify(data);
    return reply(res, 200, {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    });
  }
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.join(root, path.normalize(rel).replace(/^[/\\]+/, ''));
  if (!file.startsWith(root)) return reply(res, 403, 'forbidden', 'text/plain; charset=utf-8');
  try {
    const bytes = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    return res.end(bytes);
  } catch (err) {
    return reply(res, 404, 'not found', 'text/plain; charset=utf-8');
  }
});

server.listen(8765, '127.0.0.1', () => console.log('test server: http://127.0.0.1:8765'));
