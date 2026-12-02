// ==UserScript==
// @name         百度划词右键翻译
// @namespace    local.baidu.selection.translator
// @version      2.4.0
// @description  划词右键翻译，支持百度通用/大模型文本/大模型文档翻译及 OpenAI、Claude、Gemini、Ollama。
// @match        http://*/*
// @match        https://*/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @connect      api.fanyi.baidu.com
// @connect      fanyi-api.baidu.com
// @connect      *
// ==/UserScript==

(() => {
  'use strict';

  const STORAGE_KEY = 'selection-translator.config.v2';
  const LEGACY_STORAGE_KEY = 'baidu-selection-translator.config.v1';
  const BAIDU_API = 'https://api.fanyi.baidu.com/api/trans/vip/translate';
  const BAIDU_LLM_API = 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate';
  const BAIDU_DOCUMENT_API = 'https://fanyi-api.baidu.com/transapi/doctrans';
  const DOCUMENT_TASK_KEY = 'selection-translator.document-task.v1';
  const MAX_DOCUMENT_BASE64 = 50000000;
  const DOCUMENT_FORMATS = {
    doc: ['docx', 'pdf'], docx: ['docx', 'pdf'], pdf: ['docx', 'pdf'],
    xls: ['xlsx'], xlsx: ['xlsx'], ppt: ['pptx'], pptx: ['pptx'],
    html: ['html'], htm: ['html'], txt: ['txt'], xml: ['xml'],
  };
  const MAX_TEXT_LENGTH = 20000;
  const LANGUAGES = { zh: '简体中文', en: '英语' };
  const FORMATS = {
    chat: 'OpenAI 兼容 · Chat Completions',
    responses: 'OpenAI · Responses',
    anthropic: 'Anthropic · Messages',
    gemini: 'Google · Gemini generateContent',
  };
  const PROVIDERS = {
    baidu: { name: '百度通用翻译', format: 'chat', baseUrl: '' },
    baidu_llm: { name: '百度大模型文本翻译', format: 'chat', baseUrl: '' },
    openai: { name: 'OpenAI', format: 'responses', baseUrl: 'https://api.openai.com/v1' },
    deepseek: { name: 'DeepSeek', format: 'chat', baseUrl: 'https://api.deepseek.com' },
    openrouter: { name: 'OpenRouter', format: 'chat', baseUrl: 'https://openrouter.ai/api/v1' },
    siliconflow: { name: 'SiliconFlow', format: 'chat', baseUrl: 'https://api.siliconflow.cn/v1' },
    ollama: { name: 'Ollama（本地/云端）', format: 'chat', baseUrl: 'http://localhost:11434/v1' },
    anthropic: { name: 'Anthropic Claude', format: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' },
    gemini: { name: 'Google Gemini', format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
    custom: { name: '自定义兼容服务', format: 'chat', baseUrl: 'https://api.openai.com/v1' },
  };
  const BAIDU_ERRORS = {
    '52001': '百度翻译请求超时。', '52002': '百度翻译服务异常。', '52003': 'APPID 无效。',
    '54000': '百度翻译请求参数不完整。',
    '54001': '百度鉴权失败，请检查 APPID、配对密钥或翻译开放平台 API Key。',
    '54003': '百度翻译请求过于频繁。', '54004': '百度翻译账户余额不足。',
    '54005': '百度翻译长文本请求过于频繁。', '58000': '百度翻译 IP 白名单校验失败。',
    '58001': '百度翻译不支持该语言。', '58002': '百度通用翻译服务尚未开通。',
    '58003': '百度翻译 IP 已被封禁，请查看平台控制台。', '58004': '百度翻译模型参数错误。',
    '59002': '百度翻译指令超过 500 字符。', '59003': '百度请求文本超过 6000 字符。',
    '59004': '百度大模型接口请求过于频繁。', '90107': '百度翻译应用认证失败或尚未开通服务。',
  };
  const encoder = new TextEncoder();
  const DEFAULT_PROMPT = '识别输入内容的原始语言，并将其完整翻译为{{target}}。只输出译文，不要解释、不要添加引号或语言标签；保留原文换行、格式、专名、数字与代码。';
  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const constants = Array.from({ length: 64 }, (_, i) =>
    Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

  function md5(text) {
    const source = encoder.encode(text);
    const bytes = new Uint8Array(Math.ceil((source.length + 9) / 64) * 64);
    bytes.set(source);
    bytes[source.length] = 0x80;
    const view = new DataView(bytes.buffer);
    view.setUint32(bytes.length - 8, (source.length * 8) >>> 0, true);
    view.setUint32(bytes.length - 4, Math.floor(source.length / 0x20000000), true);
    const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    for (let offset = 0; offset < bytes.length; offset += 64) {
      let [a, b, c, d] = state;
      for (let i = 0; i < 64; i++) {
        let f;
        let g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const sum = (a + f + constants[i] + view.getUint32(offset + g * 4, true)) | 0;
        const next = (b + ((sum << shifts[i]) | (sum >>> (32 - shifts[i])))) | 0;
        a = d; d = c; c = b; b = next;
      }
      state[0] = (state[0] + a) | 0;
      state[1] = (state[1] + b) | 0;
      state[2] = (state[2] + c) | 0;
      state[3] = (state[3] + d) | 0;
    }
    return state.map(word => [0, 8, 16, 24].map(shift =>
      ((word >>> shift) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }

  function getConfig() {
    const saved = GM_getValue(STORAGE_KEY, {});
    const legacy = GM_getValue(LEGACY_STORAGE_KEY, {});
    return {
      provider: 'baidu', format: 'chat', baseUrl: '', apiKey: '', model: '',
      target: 'zh', effort: 'auto', prompt: DEFAULT_PROMPT,
      appid: legacy?.appid || '', baiduSecret: '', baiduAuth: 'sign', baiduApiKey: '', baiduReference: '',
      quickMenu: legacy?.quickMenu ?? true,
      ...(saved && typeof saved === 'object' ? saved : {}),
    };
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function optionList(select, entries, selected) {
    select.replaceChildren();
    for (const [value, label] of entries) {
      const option = element('option', '', label);
      option.value = value;
      select.append(option);
    }
    select.value = selected;
  }

  function normalizeBaseUrl(value) {
    let url;
    try { url = new URL(value.trim()); }
    catch { throw new Error('请填写有效的 API 基础地址。'); }
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) {
      throw new Error('API 地址须使用 HTTPS；本机 Ollama 可使用 localhost 的 HTTP 地址。');
    }
    if (url.username || url.password || url.hash) throw new Error('API 地址中请勿填写账号、密码或片段。');
    url.search = '';
    let path = url.pathname.replace(/\/+$/, '');
    path = path.replace(/\/(?:chat\/completions|responses|messages|models|generateContent)$/i, '');
    return `${url.origin}${path}`;
  }

  function authHeaders(config, format = config.format) {
    const key = config.apiKey?.trim() || (config.provider === 'ollama' ? 'ollama' : '');
    if (format === 'anthropic') {
      return { ...(key ? { 'x-api-key': key } : {}), 'anthropic-version': '2023-06-01' };
    }
    if (format === 'gemini') return key ? { 'x-goog-api-key': key } : {};
    return key ? { Authorization: `Bearer ${key}` } : {};
  }

  function targetName(target) { return target === 'en' ? '英语' : '简体中文'; }

  function translationPrompt(config) {
    const prompt = config.prompt?.trim() || DEFAULT_PROMPT;
    return prompt.replaceAll('{{target}}', targetName(config.target));
  }

  function buildAiRequest(config, text) {
    const base = normalizeBaseUrl(config.baseUrl);
    const format = config.format;
    if (!FORMATS[format]) throw new Error('不支持的 AI 请求格式。');
    if (!config.model?.trim()) throw new Error('请先从模型下拉列表选择或填写模型名。');
    const model = config.model.trim();
    const prompt = translationPrompt(config);
    const headers = { 'Content-Type': 'application/json', ...authHeaders(config, format) };
    let url;
    let body;
    if (format === 'chat') {
      url = `${base}/chat/completions`;
      body = { model, messages: [{ role: 'system', content: prompt }, { role: 'user', content: text }], stream: false };
      if (config.effort !== 'auto') body.reasoning_effort = config.effort;
    } else if (format === 'responses') {
      url = `${base}/responses`;
      body = { model, instructions: prompt, input: text, stream: false };
      if (config.effort !== 'auto') body.reasoning = { effort: config.effort };
    } else if (format === 'anthropic') {
      url = `${base}/messages`;
      body = { model, max_tokens: 4096, system: prompt, messages: [{ role: 'user', content: text }] };
      if (config.effort !== 'auto') {
        const version = model.match(/claude-(?:opus|sonnet|haiku)-(\d+)[.-](\d+)/i);
        const major = version ? Number(version[1]) : null;
        const minor = version ? Number(version[2]) : null;
        if (major === null || major > 4 || (major === 4 && minor >= 6)) {
          body.thinking = { type: 'adaptive' };
          body.output_config = { effort: config.effort === 'minimal' ? 'low' : config.effort };
        } else if (major >= 4) {
          const budget = { minimal: 1024, low: 1024, medium: 4096, high: 8192 }[config.effort];
          body.max_tokens = Math.max(4096, budget + 2048);
          body.thinking = { type: 'enabled', budget_tokens: budget };
        }
      }
    } else {
      const modelPath = model.replace(/^models\//, '');
      url = `${base}/models/${encodeURIComponent(modelPath)}:generateContent`;
      body = {
        systemInstruction: { parts: [{ text: prompt }] },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { responseMimeType: 'text/plain' },
      };
      if (config.effort !== 'auto') {
        const level = config.effort === 'minimal' ? 'MINIMAL' : config.effort.toUpperCase();
        if (/gemini-2\.5/i.test(model)) {
          body.generationConfig.thinkingConfig = {
            thinkingBudget: { minimal: 256, low: 1024, medium: 8192, high: 24576 }[config.effort],
          };
        } else {
          body.generationConfig.thinkingConfig = { thinkingLevel: level };
        }
      }
    }
    return { method: 'POST', url, headers, data: JSON.stringify(body), timeout: 60000, anonymous: true };
  }

  function buildModelRequest(config) {
    const base = normalizeBaseUrl(config.baseUrl);
    const format = config.format;
    const headers = authHeaders(config, format);
    let url;
    if (format === 'gemini') url = `${base}/models?pageSize=100`;
    else url = `${base}/models?limit=100`;
    return { method: 'GET', url, headers, timeout: 20000, anonymous: true };
  }

  function parseModelList(payload, format) {
    const rows = format === 'gemini'
      ? (Array.isArray(payload?.models) ? payload.models : [])
      : (Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : []);
    return rows.filter(row => {
      if (!row || typeof row !== 'object') return false;
      if (format === 'gemini' && Array.isArray(row.supportedGenerationMethods)) {
        return row.supportedGenerationMethods.includes('generateContent');
      }
      return true;
    }).map(row => String(row.id || row.name || row.model || '').replace(/^models\//, '')).filter(Boolean);
  }

  function parseAiTranslation(payload, format) {
    if (typeof payload === 'string') return payload.trim();
    if (!payload || typeof payload !== 'object') return '';
    if (typeof payload.output_text === 'string') return payload.output_text.trim();
    if (format === 'chat') {
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content.trim();
      if (Array.isArray(content)) return content.map(part => part?.text || '').join('').trim();
    }
    const texts = [];
    const blocks = format === 'anthropic' ? payload.content
      : format === 'gemini' ? payload.candidates?.[0]?.content?.parts
        : Array.isArray(payload.output) ? payload.output.flatMap(item => item?.content || []) : [];
    if (Array.isArray(blocks)) {
      for (const block of blocks) {
        if (typeof block?.text === 'string' && (!block.type || ['text', 'output_text'].includes(block.type))) texts.push(block.text);
      }
    }
    return texts.join('\n').trim();
  }

  function apiError(payload, response) {
    const message = payload?.error?.message || payload?.error?.status || payload?.message || payload?.error_msg;
    if (message) return `接口错误（HTTP ${response.status}）：${String(message).slice(0, 500)}`;
    return `接口请求失败（HTTP ${response.status}），请检查地址、密钥、模型名和服务商文档。`;
  }

  function normalizeSource(text) {
    return text.normalize('NFKC');
  }

  function getBaiduRequest(config, text) {
    const random = new Uint32Array(2);
    crypto.getRandomValues(random);
    const salt = `${Date.now()}${random[0].toString(16)}${random[1].toString(16)}`;
    const data = new URLSearchParams({
      q: text, from: 'auto', to: config.target, appid: config.appid.trim(), salt,
      sign: md5(config.appid.trim() + text + salt + config.baiduSecret.trim()),
    }).toString();
    return {
      method: 'POST', url: BAIDU_API,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      data, timeout: 20000, anonymous: true,
    };
  }

  function isBaiduProvider(provider) { return provider === 'baidu' || provider === 'baidu_llm'; }

  function baiduCredentialError(config, modern = true) {
    if (!(modern ? /^\d{17}$/ : /^\d+$/).test(config.appid?.trim() || '')) return '请填写百度翻译开放平台的 APPID（大模型接口为 17 位数字）。';
    if (modern && config.baiduAuth === 'apiKey') {
      return config.baiduApiKey?.trim() ? '' : '请填写百度翻译开放平台的 API Key。';
    }
    return config.baiduSecret?.trim() ? '' : '请填写与百度 APPID 对应的密钥。';
  }

  function getBaiduLlmRequest(config, text) {
    const credentialError = baiduCredentialError(config);
    if (credentialError) throw new Error(credentialError);
    if (Array.from(text).length > 6000) throw new Error('百度大模型文本翻译单次最多 6000 字符，请分段选择。');
    const reference = (config.baiduReference || '').trim().replaceAll('{{target}}', targetName(config.target));
    if (Array.from(reference).length > 500) throw new Error('百度大模型文本翻译指令最多 500 字符。');
    const body = { appid: config.appid.trim(), q: text, from: 'auto', to: config.target, model_type: 'llm' };
    const headers = { 'Content-Type': 'application/json' };
    if (config.baiduAuth === 'apiKey') headers.Authorization = `Bearer ${config.baiduApiKey.trim()}`;
    else {
      const signed = new URLSearchParams(getBaiduRequest(config, text).data);
      body.salt = signed.get('salt');
      body.sign = signed.get('sign');
    }
    if (reference) body.reference = reference;
    return { method: 'POST', url: BAIDU_LLM_API, headers, data: JSON.stringify(body), timeout: 60000, anonymous: true };
  }

  function bytesToBase64(bytes) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    return chunks.join('');
  }

  function sha256(source) {
    const k = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const bytes = new Uint8Array(Math.ceil((source.length + 9) / 64) * 64);
    bytes.set(source);
    bytes[source.length] = 128;
    const view = new DataView(bytes.buffer);
    view.setUint32(bytes.length - 8, Math.floor(source.length / 0x20000000));
    view.setUint32(bytes.length - 4, (source.length * 8) >>> 0);
    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const w = new Uint32Array(64);
    const rotate = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        w[i] = w[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + w[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (hh + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0;
        const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, hh].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
    }
    const result = new Uint8Array(32);
    const output = new DataView(result.buffer);
    h.forEach((v, i) => output.setUint32(i * 4, v));
    return result;
  }

  async function hmacSha256(key, text) {
    if (crypto.subtle) {
      const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(text)));
    }
    const secret = encoder.encode(key);
    const block = secret.length > 64 ? sha256(secret) : secret;
    const message = encoder.encode(text);
    const inner = new Uint8Array(64 + message.length);
    const outer = new Uint8Array(96);
    for (let i = 0; i < 64; i++) { inner[i] = (block[i] || 0) ^ 0x36; outer[i] = (block[i] || 0) ^ 0x5c; }
    inner.set(message, 64);
    outer.set(sha256(inner), 64);
    return sha256(outer);
  }

  async function buildBaiduDocumentRequest(config, route, body) {
    const credentialError = baiduCredentialError(config);
    if (credentialError) throw new Error(credentialError);
    if (!['createjob/quote', 'createjob/trans', 'query/quote', 'query/trans'].includes(route)) throw new Error('文档翻译接口路径无效。');
    const data = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'X-Appid': config.appid.trim() };
    if (config.baiduAuth === 'apiKey') headers.Authorization = `Bearer ${config.baiduApiKey.trim()}`;
    else {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers['X-Timestamp'] = timestamp;
      headers['X-Sign'] = bytesToBase64(await hmacSha256(config.baiduSecret.trim(), config.appid.trim() + timestamp + data));
    }
    return { method: 'POST', url: `${BAIDU_DOCUMENT_API}/${route}`, headers, data, timeout: 120000, anonymous: true };
  }

  function documentFileInfo(file) {
    if (!file) throw new Error('请先选择要翻译的文档。');
    const format = file.name?.split('.').pop().toLowerCase();
    if (!Object.hasOwn(DOCUMENT_FORMATS, format)) throw new Error('请选择 Word、Excel、PPT、PDF、HTML、XML 或 TXT 文档。');
    if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('请选择包含内容的文档。');
    if (Math.ceil(file.size / 3) * 4 > MAX_DOCUMENT_BASE64) throw new Error('文档 Base64 编码后超过 50 MB，请选择约 37.5 MB 以内的原文件。');
    return { format, filename: file.name };
  }

  function documentDownloadUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('接口未返回有效的译文下载地址。'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('译文下载地址格式无效。');
    return url.href;
  }

  function getBaiduError(payload) {
    const code = String(payload?.error_code || '');
    return `${BAIDU_ERRORS[code] || '百度翻译未返回有效译文。'}${code ? `（${code}）` : ''}`;
  }

  function extractBaiduTranslation(payload) {
    if (!Array.isArray(payload?.trans_result) || payload.trans_result.length === 0 ||
        payload.trans_result.some(item => !item || typeof item.dst !== 'string')) return '';
    return payload.trans_result.map(item => item.dst).join('\n');
  }

  function parseJson(response) {
    try { return JSON.parse(response.responseText); }
    catch { return null; }
  }

  const host = element('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = element('style');
  style.textContent = `
    :host { color-scheme: light dark; --st-bg:#fff; --st-fg:#1f2937; --st-border:#d8dee8; --st-shadow:0 10px 38px #0003; --st-hint:#64748b; --st-muted:#475569; --st-hover-bg:#eff6ff; --st-hover-fg:#1d4ed8; --st-field-bg:#fff; --st-field-fg:#1f2937; --st-danger:#b91c1c; --st-action-bg:#f8fafc; --st-divider:#e2e8f0; --st-focus:#2563eb; --st-primary-bg:#2563eb; --st-primary-border:#2563eb; --st-result-label:#1e40af; --st-result-text:#111827; }
    @media (prefers-color-scheme: dark) { :host { color-scheme:dark; --st-bg:#1e293b; --st-fg:#e2e8f0; --st-border:#475569; --st-shadow:0 10px 38px #0008; --st-hint:#94a3b8; --st-muted:#cbd5e1; --st-hover-bg:#334155; --st-hover-fg:#bfdbfe; --st-field-bg:#0f172a; --st-field-fg:#e2e8f0; --st-danger:#fca5a5; --st-action-bg:#334155; --st-divider:#475569; --st-focus:#60a5fa; --st-primary-bg:#2563eb; --st-primary-border:#3b82f6; --st-result-label:#93c5fd; --st-result-text:#f8fafc; } }
    *, *::before, *::after { box-sizing: border-box; }
    .menu, .panel { font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; color:var(--st-fg); background:var(--st-bg); border:1px solid var(--st-border); box-shadow:var(--st-shadow); pointer-events:auto; border-radius:10px; }
    [hidden] { display:none !important; }
    button, input, select, textarea { font:inherit; }
    button { cursor:pointer; color:inherit; }
    button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline:2px solid var(--st-focus); outline-offset:2px; }
    .menu { position:fixed; width:220px; padding:6px; }
    .menu button { display:block; width:100%; border:0; background:transparent; text-align:left; border-radius:6px; padding:8px 10px; }
    .menu button:hover { background:var(--st-hover-bg); color:var(--st-hover-fg); }
    .hint { font-size:12px; color:var(--st-hint); }
    .menu .hint { padding:5px 10px; }
    .panel { position:fixed; right:20px; top:20px; width:min(540px,calc(100vw - 24px)); max-height:calc(100vh - 40px); overflow:auto; padding:16px; overflow-wrap:anywhere; }
    .panel[data-anchor="pointer"] { right:auto; }
    .header { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px; }
    .title { font-weight:700; font-size:16px; }
    .close { border:0; background:transparent; font-size:22px; padding:0 5px; line-height:1.2; }
    .label { display:block; font-weight:600; margin:12px 0 5px; }
    .field { display:block; width:100%; margin-top:4px; padding:8px 10px; border:1px solid var(--st-border); border-radius:6px; color:var(--st-field-fg); background:var(--st-field-bg); color-scheme:inherit; }
    .row { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
    .check { display:flex; gap:8px; margin-top:13px; align-items:center; }
    .text { white-space:pre-wrap; user-select:text; margin:6px 0 14px; max-height:36vh; overflow:auto; color:var(--st-result-text); font-size:16px; font-weight:500; line-height:1.75; }
    .result-label { color:var(--st-result-label); font-size:14px; font-weight:700; line-height:1.6; }
    .original { color:var(--st-result-text); }
    .status { color:var(--st-muted); margin:8px 0; white-space:pre-wrap; }
    .error { color:var(--st-danger); }
    .actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:14px; }
    .action { display:inline-block; color:var(--st-fg); text-decoration:none; border:1px solid var(--st-border); border-radius:6px; padding:7px 12px; background:var(--st-action-bg); }
    .primary { color:#fff; background:var(--st-primary-bg); border-color:var(--st-primary-border); }
    .action:disabled { opacity:.5; cursor:default; }
    .note { margin:9px 0 0; }
    .section { margin-top:14px; padding-top:10px; border-top:1px solid var(--st-divider); }
    .section-title { margin:0 0 4px; font-weight:700; }
    .field-note { margin:3px 0 0; font-size:12px; color:var(--st-hint); }
    .prompt { min-height:84px; resize:vertical; }
    @media (max-width:560px) { .panel { right:8px; top:8px; max-height:calc(100vh - 16px); width:calc(100vw - 16px); } .panel[data-anchor="pointer"] { right:auto; } .row { grid-template-columns:1fr; gap:0; } }
  `;
  shadow.append(style);
  (document.body || document.documentElement).append(host);

  const menu = element('div', 'menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const panel = element('section', 'panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '划词翻译设置与结果');
  panel.hidden = true;
  shadow.append(menu, panel);

  let selectedText = '';
  let pendingText = '';
  let settingsFields = null;
  let currentRequest = null;
  let modelRequest = null;
  let documentPollTimer = null;
  let requestVersion = 0;
  let lastRequestAt = 0;
  let pointerX = null;
  let pointerY = null;
  let anchorX = null;
  let anchorY = null;
  let panelAnchor = 'corner';

  function cancelRequest() {
    requestVersion++;
    const request = currentRequest;
    const modelCall = modelRequest;
    currentRequest = null;
    modelRequest = null;
    if (documentPollTimer !== null) clearTimeout(documentPollTimer);
    documentPollTimer = null;
    if (request) request.abort();
    if (modelCall) modelCall.abort();
  }

  function hideMenu() { menu.hidden = true; }

  function closePanel() {
    cancelRequest();
    panel.hidden = true;
  }

  function selectionAnchor() {
    try {
      const selection = window.getSelection?.();
      if (!selection || !selection.rangeCount) return null;
      const rect = selection.getRangeAt(0).getBoundingClientRect?.();
      if (!rect || (!rect.width && !rect.height)) return null;
      return { x: rect.right, y: rect.bottom };
    } catch {
      return null;
    }
  }

  function placePanel() {
    if (panelAnchor !== 'pointer' || anchorX === null || anchorY === null) {
      panel.removeAttribute('data-anchor');
      panel.style.left = '';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
      panel.style.maxHeight = '';
      return;
    }
    panel.setAttribute('data-anchor', 'pointer');
    const gap = 14;
    const margin = 8;
    const measured = panel.getBoundingClientRect?.();
    const width = measured && Number(measured.width) > 0
      ? Math.min(Number(measured.width), innerWidth - margin * 2)
      : Math.min(540, Math.max(0, innerWidth - margin * 2));
    const height = measured && Number(measured.height) > 0 ? Number(measured.height) : 0;

    // 水平方向：优先放指针右侧，右侧放不下就翻到左侧；
    // 两侧都放不下宽面板时夹紧在视口内，left 固定后宽度不受内容影响。
    const left = Math.max(margin, Math.min(anchorX + gap, innerWidth - margin - width));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.right = 'auto';

    // 垂直方向用 top/bottom 单向锚定：放下方就钉顶边，翻到上方就钉底边。
    // 内容继续生长只会朝远离指针的方向扩张，配合 maxHeight 永远不会顶出视口。
    // 面板刚打开时高度还是 0，此时不信任实测值，按可用空间大小选方向。
    const viewportHeight = Math.max(0, innerHeight - margin * 2);
    const below = innerHeight - margin - (anchorY + gap);
    const above = anchorY - gap - margin;
    const fitsBelow = height > 0 && height <= below;
    const useBelow = fitsBelow || below >= above;
    const room = Math.max(0, Math.min(useBelow ? below : above, viewportHeight));
    if (useBelow) {
      panel.style.bottom = 'auto';
      panel.style.top = `${Math.round(anchorY + gap)}px`;
    } else {
      panel.style.top = 'auto';
      panel.style.bottom = `${Math.round(innerHeight - anchorY + gap)}px`;
    }
    panel.style.maxHeight = `${Math.round(room)}px`;
  }

  function button(text, callback, primary = false) {
    const node = element('button', primary ? 'action primary' : 'action', text);
    node.type = 'button';
    node.addEventListener('click', callback);
    return node;
  }

  function beginPanel(title, anchor = 'pointer') {
    hideMenu();
    if (anchor === 'pointer' && (pointerX === null || pointerY === null)) {
      const fallback = selectionAnchor();
      if (fallback) { pointerX = fallback.x; pointerY = fallback.y; }
    }
    panelAnchor = anchor === 'pointer' && pointerX !== null && pointerY !== null ? 'pointer' : 'corner';
    anchorX = panelAnchor === 'pointer' ? pointerX : null;
    anchorY = panelAnchor === 'pointer' ? pointerY : null;
    panel.replaceChildren();
    panel.hidden = false;
    placePanel();
    const header = element('div', 'header');
    const close = button('×', closePanel);
    close.className = 'close';
    close.setAttribute('aria-label', '关闭');
    header.append(element('div', 'title', title), close);
    panel.append(header);
  }

  function labeled(caption, input, note) {
    const label = element('label', 'label', caption);
    label.append(input);
    if (note) label.append(element('div', 'field-note', note));
    return label;
  }

  function makeSelect(entries, selected) {
    const select = element('select', 'field');
    optionList(select, entries, selected);
    return select;
  }

  function readSettings(fields) {
    return {
      provider: fields.provider.value, format: fields.format.value,
      baseUrl: fields.baseUrl.value.trim(), apiKey: fields.apiKey.value.trim(),
      model: fields.model.value.trim(), target: fields.target.value,
      effort: fields.effort.value, prompt: fields.prompt.value,
      appid: fields.appid.value.trim(), baiduSecret: fields.baiduSecret.value.trim(),
      baiduAuth: fields.baiduAuth.value, baiduApiKey: fields.baiduApiKey.value.trim(), baiduReference: fields.baiduReference.value,
      quickMenu: fields.quickMenu.checked,
    };
  }

  function showSettings(resumeText = '', resumeDocument = false) {
    cancelRequest();
    pendingText = resumeText;
    const config = getConfig();
    beginPanel(resumeDocument ? '百度文档翻译设置' : '油猴翻译设置', 'corner');
    const form = element('form');
    const feedback = element('div', 'status');
    feedback.setAttribute('role', 'status');

    const provider = makeSelect(Object.entries(PROVIDERS).map(([id, item]) => [id, item.name]), config.provider);
    const format = makeSelect(Object.entries(FORMATS), config.format);
    const baseUrl = element('input', 'field');
    baseUrl.type = 'url';
    baseUrl.autocomplete = 'url';
    baseUrl.placeholder = '例如 https://api.openai.com/v1';
    baseUrl.value = config.baseUrl || PROVIDERS[config.provider]?.baseUrl || PROVIDERS.openai.baseUrl;
    const apiKey = element('input', 'field');
    apiKey.type = 'password';
    apiKey.autocomplete = 'new-password';
    apiKey.placeholder = '输入后保存在油猴脚本隔离存储中';
    apiKey.value = config.apiKey;
    const model = element('input', 'field');
    model.type = 'text';
    model.autocomplete = 'off';
    model.placeholder = '获取模型列表后可下拉选择，也可手动输入';
    model.value = config.model;
    model.setAttribute('list', 'selection-translator-models');
    const datalist = element('datalist');
    datalist.id = 'selection-translator-models';
    const target = makeSelect(Object.entries(LANGUAGES), config.target);
    const effort = makeSelect([
      ['auto', '自动（模型默认）'], ['minimal', '最低'], ['low', '低'],
      ['medium', '中'], ['high', '高'],
    ], config.effort);
    const prompt = element('textarea', 'field prompt');
    prompt.value = config.prompt || DEFAULT_PROMPT;
    const appid = element('input', 'field');
    appid.type = 'text';
    appid.inputMode = 'numeric';
    appid.autocomplete = 'off';
    appid.placeholder = '百度翻译 APPID';
    appid.value = config.appid;
    const baiduSecret = element('input', 'field');
    baiduSecret.type = 'password';
    baiduSecret.autocomplete = 'new-password';
    baiduSecret.placeholder = '百度翻译密钥';
    baiduSecret.value = config.baiduSecret;
    const baiduAuth = makeSelect([['sign', 'APPID＋密钥签名'], ['apiKey', 'APPID＋API Key']], config.baiduAuth);
    const baiduApiKey = element('input', 'field');
    baiduApiKey.type = 'password';
    baiduApiKey.autocomplete = 'new-password';
    baiduApiKey.value = config.baiduApiKey;
    const baiduReference = element('textarea', 'field prompt');
    baiduReference.value = config.baiduReference;
    baiduReference.maxLength = 500;
    const quickMenu = element('input');
    quickMenu.type = 'checkbox';
    quickMenu.checked = config.quickMenu;
    const fields = { provider, format, baseUrl, apiKey, model, target, effort, prompt, appid, baiduSecret, baiduAuth, baiduApiKey, baiduReference, quickMenu };
    settingsFields = fields;

    const aiSection = element('div', 'section');
    aiSection.append(element('p', 'section-title', 'AI 翻译服务'));
    const endpointRow = element('div', 'row');
    endpointRow.append(labeled('API 请求格式', format));
    aiSection.append(endpointRow, labeled('API 基础地址', baseUrl, '填写服务根地址，不需要附加 /chat/completions、/messages 等路径。'));
    aiSection.append(labeled('API Key', apiKey, '本地模型可留空；不同服务的 Key 请按当前服务商填写。'));
    const modelRow = element('div', 'row');
    modelRow.append(labeled('模型', model, '模型列表由当前服务端返回；未列出的模型名也可手动输入。'));
    aiSection.append(modelRow, labeled('思考程度', effort), labeled('翻译提示词', prompt, '支持 {{target}} 占位符；默认识别源语言并译为所选目标语言。'), datalist);
    const fetchModels = button('获取模型列表', () => fetchAvailableModels(readSettings(fields), datalist, model, feedback));
    aiSection.append(fetchModels);

    const baiduSection = element('div', 'section');
    baiduSection.append(element('p', 'section-title', '百度翻译开放平台'));
    const authLabel = labeled('大模型接口鉴权方式', baiduAuth);
    const secretLabel = labeled('百度密钥', baiduSecret, '开发者信息中的平台密钥，与 APPID 配对。');
    const keyLabel = labeled('百度翻译 API Key', baiduApiKey, '在翻译开放平台的 API Key 管理中创建，区别于其他 AI 服务商的 Key。');
    const referenceLabel = labeled('大模型文本翻译指令', baiduReference, '可留空，最多 500 字符；支持 {{target}}。文档翻译的指令在文档面板中填写。');
    baiduSection.append(labeled('APPID', appid), authLabel, secretLabel, keyLabel, referenceLabel,
      element('p', 'hint', '请在百度翻译开放平台分别开通大模型文本／文档翻译服务。文档翻译从油猴菜单“百度大模型文档翻译”打开。'));
    const providerLabel = labeled('翻译引擎', provider);
    providerLabel.hidden = resumeDocument;

    function updateSections() {
      const common = provider.value === 'baidu' && !resumeDocument;
      aiSection.hidden = isBaiduProvider(provider.value) || resumeDocument;
      baiduSection.hidden = !isBaiduProvider(provider.value) && !resumeDocument;
      authLabel.hidden = common;
      secretLabel.hidden = !common && baiduAuth.value === 'apiKey';
      keyLabel.hidden = common || baiduAuth.value !== 'apiKey';
      referenceLabel.hidden = resumeDocument || provider.value !== 'baidu_llm';
    }
    baiduAuth.addEventListener('change', updateSections);

    let lastProvider = provider.value;
    provider.addEventListener('change', () => {
      const preset = PROVIDERS[provider.value];
      if (provider.value !== lastProvider) {
        apiKey.value = '';
        model.value = '';
        datalist.replaceChildren();
        lastProvider = provider.value;
      }
      if (!preset || provider.value === 'custom') { updateSections(); return; }
      format.value = preset.format;
      if (preset.baseUrl) baseUrl.value = preset.baseUrl;
      updateSections();
    });
    format.addEventListener('change', () => {
      if (isBaiduProvider(provider.value)) return;
      if (format.value === 'anthropic') baseUrl.value = 'https://api.anthropic.com/v1';
      if (format.value === 'gemini') baseUrl.value = 'https://generativelanguage.googleapis.com/v1beta';
    });

    const check = element('label', 'check');
    check.append(quickMenu, document.createTextNode('选中文字后右键显示翻译菜单'));
    const note = element('p', 'hint note', 'Key 保存在油猴脚本存储，不会写进脚本源码。只有点击翻译时，选中文字才会发送到所选服务。按住 Shift 再右键使用浏览器原菜单。');
    const actions = element('div', 'actions');
    const save = button(resumeDocument ? '保存并打开文档翻译' : resumeText ? '保存并翻译' : '保存设置', () => {}, true);
    save.type = 'submit';
    actions.append(save);
    form.append(providerLabel, labeled('翻译成', target), aiSection, baiduSection, check, note, feedback, actions);
    updateSections();

    form.addEventListener('submit', event => {
      event.preventDefault();
      const next = readSettings(fields);
      if (isBaiduProvider(next.provider) || resumeDocument) {
        const credentialError = baiduCredentialError(next, resumeDocument || next.provider === 'baidu_llm');
        if (credentialError) {
          feedback.className = 'status error';
          feedback.textContent = credentialError;
          return;
        }
        if (!resumeDocument && next.provider === 'baidu_llm' && Array.from(next.baiduReference.replaceAll('{{target}}', targetName(next.target))).length > 500) {
          feedback.className = 'status error';
          feedback.textContent = '百度大模型文本翻译指令最多 500 字符。';
          return;
        }
      } else {
        try { normalizeBaseUrl(next.baseUrl); }
        catch (error) {
          feedback.className = 'status error';
          feedback.textContent = error.message;
          return;
        }
        if (!next.model) {
          feedback.className = 'status error';
          feedback.textContent = '请先获取模型列表并选择模型，或手动填写模型名。';
          model.focus();
          return;
        }
      }
      GM_setValue(STORAGE_KEY, next);
      const text = pendingText;
      pendingText = '';
      if (resumeDocument) showDocumentTranslation();
      else if (text) translate(text);
      else {
        feedback.className = 'status';
        feedback.textContent = '设置已保存。选中文字后右键即可翻译。';
      }
    });
    panel.append(form);
  }

  function fetchAvailableModels(config, datalist, modelInput, feedback) {
    let request;
    try { request = buildModelRequest(config); }
    catch (error) {
      feedback.className = 'status error';
      feedback.textContent = error.message;
      return;
    }
    const version = requestVersion;
    feedback.className = 'status';
    feedback.textContent = '正在获取模型列表…';
    const done = (message, isError = false) => {
      if (version !== requestVersion) return;
      modelRequest = null;
      feedback.className = isError ? 'status error' : 'status';
      feedback.textContent = message;
    };
    try {
      modelRequest = GM_xmlhttpRequest({
        ...request,
        onload(response) {
          if (version !== requestVersion) return;
          const payload = parseJson(response);
          if (response.status < 200 || response.status >= 300 || !payload) {
            done(payload ? apiError(payload, response) : `获取模型失败（HTTP ${response.status}），服务器未返回有效 JSON。`, true);
            return;
          }
          const models = parseModelList(payload, config.format);
          if (!models.length) {
            done('请求成功，但接口没有返回可用模型；可手动填写模型名后保存。', true);
            return;
          }
          datalist.replaceChildren();
          for (const id of models) {
            const option = element('option');
            option.value = id;
            datalist.append(option);
          }
          if (!modelInput.value.trim()) modelInput.value = models[0];
          done(`已加载 ${models.length} 个模型。点击“模型”输入框即可从下拉列表选择。`);
        },
        onerror: () => done('获取模型失败，请检查 API 地址、网络和油猴跨域权限。', true),
        ontimeout: () => done('获取模型列表超时，请稍后重试。', true),
      });
    } catch {
      done('获取模型请求未能发出，请检查油猴脚本权限。', true);
    }
  }

  async function callDocumentApi(config, route, body, version, onSuccess, onFailure) {
    try {
      const request = await buildBaiduDocumentRequest(config, route, body);
      if (version !== requestVersion) return;
      currentRequest = GM_xmlhttpRequest({
        ...request,
        onload(response) {
          if (version !== requestVersion) return;
          currentRequest = null;
          const payload = parseJson(response);
          if (response.status < 200 || response.status >= 300 || !payload) {
            onFailure(`文档接口响应异常（HTTP ${response.status}）。`, true);
            return;
          }
          if (payload.code !== 0 && payload.code !== '0') {
            const hints = {
              10004: '请求过于频繁。', 10005: '签名或 API Key 校验失败。', 10006: '请开通文档翻译服务。',
              20100: '报价已过期，请重新获取报价。', 20101: '翻译记录已过期。',
              20102: '文档或输出格式有误。', 20103: '文档大小超限。', 20105: '请先解除文档密码保护。',
            };
            onFailure(`百度文档翻译：${hints[payload.code] || String(payload.msg || '请求失败').slice(0, 300)}（${payload.code ?? '未知错误码'}）`, false);
            return;
          }
          if (!payload.data || typeof payload.data !== 'object') {
            onFailure('文档接口缺少任务数据，请到百度控制台核对任务。', true);
            return;
          }
          onSuccess(payload.data);
        },
        onerror: () => { if (version === requestVersion) { currentRequest = null; onFailure('文档接口网络请求失败。', true); } },
        ontimeout: () => { if (version === requestVersion) { currentRequest = null; onFailure('文档接口请求超时。', true); } },
      });
    } catch (error) {
      if (version === requestVersion) { currentRequest = null; onFailure(error.message || '文档接口请求未能发出。', false); }
    }
  }

  function documentTaskId(value) {
    const text = String(value ?? '').trim();
    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('请输入有效的文档翻译任务编号。');
    return Number(text);
  }

  function showDocumentTranslation() {
    cancelRequest();
    const config = getConfig();
    if (baiduCredentialError(config)) { showSettings('', true); return; }
    beginPanel('百度大模型文档翻译', 'corner');
    let quote = null;
    let task = GM_getValue(DOCUMENT_TASK_KEY, null);
    if (!task || typeof task !== 'object') task = null;
    const file = element('input', 'field');
    file.type = 'file';
    file.accept = Object.keys(DOCUMENT_FORMATS).map(format => `.${format}`).join(',');
    const from = makeSelect([['auto', '自动检测'], ...Object.entries(LANGUAGES)], 'auto');
    const to = makeSelect(Object.entries(LANGUAGES), config.target);
    const outputFormat = makeSelect([['', '默认格式']], '');
    const outputMode = makeSelect([['1', '单语译文'], ['2', '双语段落对照']], '1');
    const reference = element('textarea', 'field prompt');
    reference.maxLength = 999;
    reference.placeholder = '例如：使用学术风格翻译，保留专有名词。支持 {{target}}，少于 1000 字符。';
    const transImage = element('input');
    transImage.type = 'checkbox';
    const imageLabel = element('label', 'check');
    imageLabel.append(transImage, document.createTextNode('翻译文档中的图片（图片文字计入报价）'));
    const languages = element('div', 'row');
    languages.append(labeled('原文语言', from), labeled('翻译成', to));
    const outputs = element('div', 'row');
    outputs.append(labeled('输出格式', outputFormat), labeled('输出模式', outputMode));
    const status = element('div', 'status', '选择文件后先获取报价，再点击开始翻译。');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const quoteInfo = element('div', 'text');
    const resultInfo = element('div', 'text');
    const download = element('a', 'action primary', '下载译文');
    download.target = '_blank';
    download.rel = 'noopener noreferrer';
    download.referrerPolicy = 'no-referrer';
    download.hidden = true;
    const taskId = element('input', 'field');
    taskId.type = 'text';
    taskId.inputMode = 'numeric';
    taskId.autocomplete = 'off';
    taskId.value = task?.requestId ? String(task.requestId) : '';
    const fail = message => {
      status.className = 'status error';
      status.textContent = message;
      upload.disabled = false;
      stop.disabled = true;
    };
    const money = value => Number.isFinite(Number(value)) && value !== null && value !== undefined ? `¥${(Number(value) / 100).toFixed(2)}` : '未返回';
    const schedule = (callback, delay, version) => {
      documentPollTimer = setTimeout(() => {
        documentPollTimer = null;
        if (version === requestVersion) callback();
      }, delay);
    };
    const renderTranslation = (id, version, delay) => {
      callDocumentApi(config, 'query/trans', { requestId: id }, version, data => {
        const state = [0, 1, 2, '0', '1', '2'].includes(data.status) ? Number(data.status) : -1;
        if (state === 0) {
          status.textContent = `文档翻译中…任务 ${id}；每 ${delay / 1000} 秒查询一次。`;
          schedule(() => renderTranslation(id, version, delay), delay, version);
        } else if (state === 2) {
          fail(`文档翻译失败：${String(data.reason || '请到百度控制台查看原因。').slice(0, 300)}`);
        } else if (state === 1) {
          try { download.href = documentDownloadUrl(data.fileSrcUrl); }
          catch (error) { fail(error.message); return; }
          download.hidden = false;
          resultInfo.textContent = `${data.name || task?.filename || '译文文档'}\n字符数：${data.charCount ?? '未返回'}\n消费金额：${money(data.amount)}`;
          status.className = 'status result-label';
          status.textContent = '文档翻译完成';
          upload.disabled = false;
          stop.disabled = true;
        } else fail('百度返回了未知的文档翻译状态，请稍后按任务编号查询。');
      }, fail);
    };
    const upload = button('上传并获取报价', async () => {
      const chosen = file.files?.[0];
      let info;
      try { info = documentFileInfo(chosen); }
      catch (error) { fail(error.message); return; }
      cancelRequest();
      const version = requestVersion;
      const direction = { from: from.value, to: to.value };
      const image = transImage.checked ? 1 : 0;
      const delay = chosen.size > 1024 * 1024 ? 10000 : 1000;
      quote = null;
      start.disabled = true;
      upload.disabled = true;
      stop.disabled = false;
      download.hidden = true;
      quoteInfo.textContent = '';
      resultInfo.textContent = '';
      status.className = 'status';
      status.textContent = '正在读取并上传文档以获取报价…';
      let content;
      try { content = bytesToBase64(new Uint8Array(await chosen.arrayBuffer())); }
      catch { if (version === requestVersion) fail('读取文档失败，请重新选择文件。'); return; }
      if (version !== requestVersion) return;
      if (content.length > MAX_DOCUMENT_BASE64) { fail('文档 Base64 编码后超过 50 MB。'); return; }
      const pollQuote = fileId => callDocumentApi(config, 'query/quote', { fileId }, version, data => {
        const state = [0, 1, 2, '0', '1', '2'].includes(data.status) ? Number(data.status) : -1;
        if (state === 0) {
          status.textContent = `正在解析文档并计算报价…每 ${delay / 1000} 秒查询一次。`;
          schedule(() => pollQuote(fileId), delay, version);
        } else if (state === 2) fail('文档解析失败，请检查文件是否损坏、加密或仅包含图片。');
        else if (state === 1) {
          quote = { fileId, ...info, ...direction, transImage: image, size: chosen.size, createdAt: Date.now() };
          if (direction.from === 'auto' && typeof data.from === 'string' && data.from) quote.from = data.from;
          quoteInfo.textContent = `文件：${info.filename}\n字符数：${data.charCount ?? '未返回'}\n预扣费：${money(data.amount)}\n剩余免费字符：${data.lastFreeCharCount ?? '未返回'}`;
          status.textContent = '报价完成。点击“开始翻译”提交任务，将按百度账户规则计费。';
          start.disabled = false;
          upload.disabled = false;
          stop.disabled = true;
        } else fail('百度返回了未知的文档报价状态。');
      }, fail);
      callDocumentApi(config, 'createjob/quote', {
        ...direction, input: { content, ...info, transImage: image, modelType: 'llm' },
      }, version, data => {
        if (typeof data.fileId !== 'string' || !data.fileId.trim()) { fail('报价接口未返回文件编号。'); return; }
        pollQuote(data.fileId);
      }, fail);
    }, true);
    const start = button('开始翻译', () => {
      if (!quote || start.disabled) return;
      if (Date.now() - quote.createdAt >= 3 * 60 * 60 * 1000) {
        quote = null;
        start.disabled = true;
        fail('报价文件编号已超过 3 小时，请重新获取报价。');
        return;
      }
      const instruction = reference.value.trim().replaceAll('{{target}}', targetName(quote.to));
      if (Array.from(instruction).length >= 1000) { fail('文档翻译指令须少于 1000 字符。'); return; }
      cancelRequest();
      const version = requestVersion;
      const input = {
        fileId: quote.fileId, format: quote.format, filename: quote.filename,
        transImage: quote.transImage, modelType: 'llm',
      };
      if (instruction) input.reference = instruction;
      const body = { from: quote.from, to: quote.to, input, output: { format: outputFormat.value, mode: Number(outputMode.value) } };
      task = { appid: config.appid.trim(), filename: quote.filename, size: quote.size, submittedAt: Date.now(), state: 'submitting' };
      GM_setValue(DOCUMENT_TASK_KEY, task);
      taskId.value = '';
      quote = null;
      start.disabled = true;
      upload.disabled = true;
      stop.disabled = false;
      download.hidden = true;
      status.className = 'status';
      status.textContent = '正在提交文档翻译任务，请勿重复提交…';
      callDocumentApi(config, 'createjob/trans', body, version, data => {
        let id;
        try { id = documentTaskId(data.requestId); }
        catch { fail('提交结果缺少有效任务编号，请到百度控制台核对，避免重复计费。'); return; }
        task = { ...task, requestId: id, state: 'submitted' };
        GM_setValue(DOCUMENT_TASK_KEY, task);
        taskId.value = String(id);
        status.textContent = `任务 ${id} 已提交，正在查询翻译进度…`;
        renderTranslation(id, version, task.size > 1024 * 1024 ? 10000 : 1000);
      }, (message, uncertain) => {
        if (!uncertain) { task = null; GM_setValue(DOCUMENT_TASK_KEY, null); }
        fail(`${message}${uncertain ? ' 提交结果待确认，请到百度控制台核对任务，避免重复计费。' : ''}`);
      });
    }, true);
    start.disabled = true;
    const stop = button('停止查询', () => {
      cancelRequest();
      quote = null;
      start.disabled = true;
      upload.disabled = false;
      stop.disabled = true;
      status.className = 'status';
      status.textContent = '已停止本页请求与查询。已提交的云端翻译任务会继续执行，可按任务编号继续查询。';
    });
    stop.disabled = true;
    const query = button('查询任务', () => {
      let id;
      try { id = documentTaskId(taskId.value); }
      catch (error) { fail(error.message); return; }
      if (task?.requestId === id && task.appid !== config.appid.trim()) { fail('此任务属于另一个 APPID，请在设置中切换回该应用后查询。'); return; }
      cancelRequest();
      quote = null;
      start.disabled = true;
      upload.disabled = true;
      stop.disabled = false;
      download.hidden = true;
      status.className = 'status';
      status.textContent = `正在查询任务 ${id}…`;
      resultInfo.textContent = '';
      task = { appid: config.appid.trim(), filename: task?.filename || '', size: task?.size || 0, requestId: id, state: 'submitted' };
      GM_setValue(DOCUMENT_TASK_KEY, task);
      renderTranslation(id, requestVersion, task.size > 1024 * 1024 ? 10000 : 1000);
    });
    const resetQuote = () => {
      cancelRequest();
      quote = null;
      start.disabled = true;
      upload.disabled = false;
      stop.disabled = true;
      quoteInfo.textContent = '';
      resultInfo.textContent = '';
      download.hidden = true;
      download.href = '';
      status.className = 'status';
      status.textContent = '文件或翻译选项已变更，请重新获取报价。';
    };
    file.addEventListener('change', () => {
      const format = file.files?.[0]?.name.split('.').pop().toLowerCase();
      optionList(outputFormat, [['', '默认格式'], ...(Object.hasOwn(DOCUMENT_FORMATS, format) ? DOCUMENT_FORMATS[format].map(id => [id, id.toUpperCase()]) : [])], '');
      resetQuote();
    });
    for (const field of [from, to, transImage]) field.addEventListener('change', resetQuote);
    const actions = element('div', 'actions');
    actions.append(upload, start, stop);
    const taskActions = element('div', 'actions');
    const consoleLink = element('a', 'action', '百度任务控制台');
    consoleLink.href = 'https://fanyi-api.baidu.com/api/trans/product/desktop?req=doc';
    consoleLink.target = '_blank';
    consoleLink.rel = 'noopener noreferrer';
    taskActions.append(query, download, button('百度接口设置', () => showSettings('', true)), consoleLink);
    panel.append(element('p', 'hint', '文件仅在点击“上传并获取报价”后发送至百度。支持 Word、Excel、PPT、PDF、HTML、XML、TXT；按 Base64 后 50 MB 限制，原文件约 37.5 MB。'),
      labeled('待翻译文档', file), languages, outputs, imageLabel, labeled('文档翻译指令', reference),
      status, quoteInfo, actions, resultInfo, labeled('任务编号（自动保存最近一次，也可手动粘贴）', taskId), taskActions,
      element('p', 'hint', '关闭面板或停止查询只停止本页轮询，云端已提交的任务会继续处理。译文下载链接由百度返回。'));
    if (task?.state === 'submitting') {
      status.className = 'status error';
      status.textContent = '上次提交尚未确认结果，请先到百度任务控制台查看，再粘贴任务编号继续查询，避免重复计费。';
    }
  }

  function readSelection(event) {
    let active = event?.composedPath?.()[0] || document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      if (active instanceof HTMLInputElement && active.type === 'password') return '';
      if (typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number') {
        return active.value.slice(active.selectionStart, active.selectionEnd).trim();
      }
    }
    const root = active?.getRootNode?.();
    const selection = root && typeof root.getSelection === 'function' ? root.getSelection() : window.getSelection();
    return selection ? selection.toString().trim() : '';
  }

  function translate(text) {
    cancelRequest();
    const config = getConfig();
    if (!text) {
      beginPanel('划词翻译');
      panel.append(element('p', 'status', '请先选中要翻译的文字，再右键选择翻译。'));
      placePanel();
      return;
    }
    const normalizedText = normalizeSource(text);
    if (config.provider !== 'baidu_llm' && encoder.encode(normalizedText).length > MAX_TEXT_LENGTH) {
      beginPanel('划词翻译');
      panel.append(element('p', 'status error', `所选内容超过 ${MAX_TEXT_LENGTH} 个 UTF-8 字节，请分段选择。`));
      placePanel();
      return;
    }
    if (isBaiduProvider(config.provider) && baiduCredentialError(config, config.provider === 'baidu_llm')) {
      showSettings(text);
      return;
    }
    if (!isBaiduProvider(config.provider) && !config.model) {
      showSettings(text);
      return;
    }
    if (Date.now() - lastRequestAt < 900) {
      beginPanel('划词翻译');
      panel.append(element('p', 'status error', '请求间隔太短，请稍后重试。'));
      placePanel();
      return;
    }
    const version = requestVersion;
    beginPanel('划词翻译');
    const providerName = PROVIDERS[config.provider]?.name || config.provider;
    panel.append(element('div', 'hint', `${providerName} · ${targetName(config.target)}`));
    panel.append(element('div', 'result-label', '原文'), element('div', 'text original', text));
    const status = element('div', 'status', '正在翻译…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const result = element('div', 'text translation');
    const actions = element('div', 'actions');
    const copy = button('复制译文', () => {
      GM_setClipboard(result.textContent, 'text');
      status.textContent = '译文已复制。';
    });
    copy.disabled = true;
    actions.append(copy, button('重试', () => translate(text)), button('设置', () => showSettings(text)));
    panel.append(status, result, actions);
    const fail = message => {
      if (version !== requestVersion) return;
      currentRequest = null;
      status.className = 'status error';
      status.textContent = message;
      placePanel();
    };
    let request;
    try {
      request = config.provider === 'baidu' ? getBaiduRequest(config, normalizedText)
        : config.provider === 'baidu_llm' ? getBaiduLlmRequest(config, normalizedText) : buildAiRequest(config, normalizedText);
    } catch (error) {
      fail(error.message);
      return;
    }
    lastRequestAt = Date.now();
    try {
      currentRequest = GM_xmlhttpRequest({
        ...request,
        onload(response) {
          if (version !== requestVersion) return;
          currentRequest = null;
          const payload = parseJson(response);
          if (response.status < 200 || response.status >= 300) {
            fail(payload ? apiError(payload, response) : `请求失败（HTTP ${response.status}），请检查接口设置。`);
            return;
          }
          if (!payload) {
            fail('接口返回了无效 JSON。');
            return;
          }
          if (isBaiduProvider(config.provider) && payload.error_code && String(payload.error_code) !== '52000') {
            fail(getBaiduError(payload));
            return;
          }
          const translation = isBaiduProvider(config.provider)
            ? extractBaiduTranslation(payload) : parseAiTranslation(payload, config.format);
          if (!translation) {
            fail('接口请求成功，但没有返回译文；请检查模型名或响应格式。');
            return;
          }
          result.textContent = translation;
          status.className = 'status result-label';
          status.textContent = '翻译完成';
          copy.disabled = false;
          placePanel();
        },
        onerror: () => fail('网络请求失败，请检查网络、接口地址和油猴跨域权限。'),
        ontimeout: () => fail('翻译请求超时，请稍后重试。'),
      });
    } catch {
      fail('请求未能发出，请检查油猴脚本权限与网络设置。');
    }
  }

  menu.append(
    button('翻译选中文字', () => translate(selectedText)),
    button('复制选中文字', () => {
      if (selectedText) GM_setClipboard(selectedText, 'text');
      hideMenu();
    }),
    button('翻译设置', () => { hideMenu(); showSettings(); }),
    element('div', 'hint', 'Shift + 右键：浏览器原菜单'),
  );

  document.addEventListener('contextmenu', event => {
    if (event.composedPath().includes(host)) return;
    hideMenu();
    selectedText = readSelection(event);
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      pointerX = event.clientX;
      pointerY = event.clientY;
    }
    if (event.shiftKey || !selectedText || !getConfig().quickMenu) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    menu.hidden = false;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(6, Math.min(event.clientX, innerWidth - bounds.width - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(event.clientY, innerHeight - bounds.height - 6))}px`;
  }, true);

  document.addEventListener('pointerdown', event => {
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      pointerX = event.clientX;
      pointerY = event.clientY;
    }
    if (!event.composedPath().includes(host)) hideMenu();
  }, true);
  document.addEventListener('mousemove', event => {
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      pointerX = event.clientX;
      pointerY = event.clientY;
    }
  }, { capture: true, passive: true });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { hideMenu(); closePanel(); }
  }, true);
  window.addEventListener('blur', hideMenu);
  window.addEventListener('resize', () => { hideMenu(); if (!panel.hidden) placePanel(); });
  window.addEventListener('scroll', () => { hideMenu(); if (!panel.hidden) placePanel(); }, true);

  GM_registerMenuCommand('翻译选中文字', () => translate(readSelection() || selectedText), { id: 'selection-translator-translate', clickedFrame: true });
  GM_registerMenuCommand('划词翻译设置', () => showSettings(), { id: 'selection-translator-settings', clickedFrame: true });
  GM_registerMenuCommand('百度大模型文档翻译', showDocumentTranslation, { id: 'selection-translator-document', clickedFrame: true });

  if (typeof globalThis !== 'undefined' && globalThis.__SELECTION_TRANSLATOR_TEST__) {
    globalThis.__SELECTION_TRANSLATOR_TEST__.exports = {
      md5, getConfig, readSelection, translate, showSettings, fetchAvailableModels,
      buildAiRequest, buildModelRequest, parseModelList, parseAiTranslation, normalizeSource,
      normalizeBaseUrl, translationPrompt, menu, panel, host, style, STORAGE_KEY,
      getBaiduLlmRequest, buildBaiduDocumentRequest, sha256, hmacSha256, bytesToBase64,
      documentFileInfo, documentDownloadUrl, documentTaskId, showDocumentTranslation, DOCUMENT_TASK_KEY,
      get settingsFields() { return settingsFields; },
    };
  }
})();
