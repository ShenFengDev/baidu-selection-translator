'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createHash, createHmac, webcrypto } = require('node:crypto');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'baidu-selection-translator.user.js'), 'utf8');

class EventTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  fire(type, props = {}) {
    const event = {
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; },
      composedPath() { return props.path || []; },
      ...props,
    };
    for (const callback of this.listeners.get(type) || []) callback(event);
    return event;
  }
}

function runtime(saved = {}, legacy = {}, options = {}) {
  let document;
  // 模拟真实面板：高度由已插入内容决定，空面板只有内边距和头部。
  function panelHeight(panel) {
    let height = 78;
    const walk = node => {
      for (const child of node.children || []) {
        if (!child || !child.children) continue;
        const text = typeof child.textContent === 'string' ? child.textContent : '';
        if (child.className === 'text') height += Math.min(259, 30 + Math.ceil(text.length / 40) * 28);
        else if (child.className === 'status' || child.className === 'hint') height += 24;
        else if (child.className === 'actions') height += 44;
        else if (child.className === 'result-label') height += 22;
        walk(child);
      }
    };
    walk(panel);
    return height;
  }
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.style = {};
      this._text = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.files = [];
      this.clickCount = 0;
    }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this._text = ''; this.children = children; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    attachShadow() { this._shadow = new Element('shadow'); return this._shadow; }
    focus() { document.activeElement = this; }
    click() {
      if (this.disabled) return;
      this.clickCount++;
      return this.fire('click', { target: this });
    }
    getRootNode() { return document; }
    getBoundingClientRect() {
      if (this.className === 'panel') return { width: 540, height: panelHeight(this) };
      return { width: 220, height: 150 };
    }
    cloneNode() { const clone = new Element(this.tagName.toLowerCase()); clone.value = this.value; return clone; }
  }
  class Input extends Element { constructor() { super('input'); } }
  class Textarea extends Element { constructor() { super('textarea'); } }
  class Select extends Element {
    constructor() { super('select'); }
    set value(value) {
      this._value = String(value);
      for (const child of this.children) child.selected = child.value === this._value;
    }
    get value() { return this._value ?? this.children.find(child => child.selected)?.value ?? ''; }
    append(...children) {
      super.append(...children);
      if (this._value === undefined && children.length && this.children.length === 1) this._value = children[0].value;
      for (const child of children) child.selected = child.value === this._value;
    }
    replaceChildren(...children) { super.replaceChildren(...children); this._value = undefined; if (children.length) this.value = children[0].value; }
  }
  document = new EventTarget();
  document.createElement = tag => tag === 'input' ? new Input() : tag === 'textarea' ? new Textarea() : tag === 'select' ? new Select() : new Element(tag);
  document.createTextNode = text => ({ textContent: text });
  document.body = new Element('body');
  document.documentElement = new Element('html');
  document.activeElement = document.body;
  let selection = '';
  const window = new EventTarget();
  window.getSelection = () => ({
    toString: () => selection,
    rangeCount: selection ? 1 : 0,
    getRangeAt: () => ({ getBoundingClientRect: () => ({ right: 500, bottom: 400, width: 80, height: 20 }) }),
  });
  const requests = [];
  const commands = [];
  const storage = new Map([
    ['selection-translator.config.v2', saved],
    ['baidu-selection-translator.config.v1', legacy],
  ]);
  let clipboard = '';
  let now = options.now ?? 2000000000000;
  let nextTimerId = 1;
  const timers = new Map();
  const setTimeout = (callback, delay = 0, ...args) => {
    const id = nextTimerId++;
    timers.set(id, { callback, args, due: now + Math.max(0, Number(delay) || 0) });
    return id;
  };
  const clearTimeout = id => timers.delete(id);
  const runNextTimer = () => {
    const next = [...timers.entries()].sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
    assert.ok(next, 'Expected a scheduled timer');
    const [id, timer] = next;
    timers.delete(id);
    now = Math.max(now, timer.due);
    return timer.callback(...timer.args);
  };
  class Clock extends Date { static now() { return now; } }
  const testBridge = {};
  const context = vm.createContext({
    document, window, HTMLInputElement: Input, HTMLTextAreaElement: Textarea,
    TextEncoder, Uint8Array, Uint32Array, DataView, URL, URLSearchParams, btoa,
    crypto: Object.hasOwn(options, 'crypto') ? options.crypto : webcrypto,
    setTimeout, clearTimeout, innerWidth: 1280, innerHeight: 720, Date: Clock,
    __SELECTION_TRANSLATOR_TEST__: testBridge,
    GM_getValue: (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: (key, value) => storage.set(key, value),
    GM_registerMenuCommand: (name, callback, options) => commands.push({ name, callback, options }),
    GM_setClipboard: value => { clipboard = value; },
    GM_xmlhttpRequest: options => {
      const request = { options, aborted: false, abort() { this.aborted = true; } };
      requests.push(request);
      return request;
    },
  });
  new vm.Script(source, { filename: 'baidu-selection-translator.user.js' }).runInContext(context);
  return {
    api: testBridge.exports, document, window, requests, commands, storage, Input, Textarea,
    select: text => { selection = text; }, tick: ms => { now += ms; },
    timers, runNextTimer,
    get now() { return now; },
    get clipboard() { return clipboard; },
  };
}

const tests = [];
function test(name, callback) { tests.push({ name, callback }); }
function descendants(node) {
  return [node, ...(node.children || []).flatMap(child => child.children ? descendants(child) : [])];
}
function buttons(node) { return descendants(node).filter(child => child.tagName === 'BUTTON'); }
function findButton(rt, text) { return buttons(rt.api.panel).find(button => button.textContent === text); }
function menuEvent(rt, extra = {}) {
  return rt.document.fire('contextmenu', {
    path: [rt.document.body], clientX: 1278, clientY: 718, shiftKey: false, ...extra,
  });
}
function respond(request, payload, status = 200) {
  request.options.onload({ status, responseText: JSON.stringify(payload) });
}

const DEFAULT_CONFIG = {
  provider: 'openai', format: 'chat', baseUrl: 'https://api.openai.com/v1', apiKey: 'test-key',
  model: 'test-model', target: 'zh', effort: 'auto', prompt: '识别语言并翻译为{{target}}。',
};

test('MD5 matches Node for ASCII, Unicode, emoji and block boundaries', () => {
  const rt = runtime();
  for (const value of ['', 'a', 'abc', 'message digest', 'hello', '中文翻译😀', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), '汉'.repeat(2048)]) {
    assert.equal(rt.api.md5(value), createHash('md5').update(value).digest('hex'));
  }
});

test('Theme styles follow the browser color scheme and cover form controls', () => {
  const rt = runtime();
  const css = rt.api.style.textContent;
  assert.match(css, /prefers-color-scheme:\s*dark/);
  assert.match(css, /--st-bg:#1e293b/);
  assert.match(css, /--st-field-bg:#0f172a/);
  assert.match(css, /color-scheme:dark/);
  assert.match(css, /color-scheme:inherit/);
  assert.match(css, /--st-bg:#fff/);
  assert.match(css, /--st-result-label:#1e40af/);
  assert.match(css, /--st-result-label:#93c5fd/);
  assert.match(css, /--st-result-text:#111827/);
  assert.match(css, /--st-result-text:#f8fafc/);
  assert.match(css, /\.result-label \{ color:var\(--st-result-label\); font-size:14px; font-weight:700/);
  assert.match(css, /\.text \{[^}]*color:var\(--st-result-text\); font-size:16px; font-weight:500/);
});

test('Legacy credentials are not copied into the new AI settings', () => {
  const rt = runtime({}, {
    appid: '123456', secret: 'old-secret', baiduSecret: 'old-secret', apiKey: 'old-ai-key',
    baiduApiKey: 'old-baidu-key', baiduAuth: 'apiKey', baiduReference: 'old-reference', quickMenu: false,
  });
  const config = rt.api.getConfig();
  assert.equal(config.appid, '123456');
  assert.equal(config.baiduSecret, '');
  assert.equal(config.apiKey, '');
  assert.equal(config.baiduApiKey, '');
  assert.equal(config.baiduAuth, 'sign');
  assert.equal(config.baiduReference, '');
  assert.equal(config.quickMenu, false);
  assert.equal(rt.commands.length, 3);
  assert.ok(rt.commands.every(command => command.options.clickedFrame));
});

test('Right-click opens the selection menu, while Shift or disabled menu preserves browser menu', () => {
  const rt = runtime();
  rt.select('hello');
  const event = menuEvent(rt);
  assert.equal(event.defaultPrevented, true);
  assert.equal(rt.api.menu.hidden, false);
  assert.equal(rt.api.menu.style.left, '1054px');
  assert.equal(rt.api.menu.style.top, '564px');
  assert.equal(rt.requests.length, 0);
  assert.equal(menuEvent(rt, { shiftKey: true }).defaultPrevented, undefined);
  const disabled = runtime({ quickMenu: false });
  disabled.select('hello');
  assert.equal(menuEvent(disabled).defaultPrevented, undefined);
});

test('Menu copy item puts the frozen selection on the clipboard and hides the menu', () => {
  const rt = runtime();
  rt.select('hello');
  menuEvent(rt);
  const copyItem = buttons(rt.api.menu).find(node => node.textContent === '复制选中文字');
  assert.ok(copyItem, '菜单里应有“复制选中文字”');
  copyItem.click();
  assert.equal(rt.clipboard, 'hello');
  assert.equal(rt.api.menu.hidden, true);
  assert.equal(rt.requests.length, 0);
});

test('Input and textarea text selections work; password selection is excluded', () => {
  const rt = runtime();
  const input = new rt.Input();
  input.value = 'hello world'; input.selectionStart = 0; input.selectionEnd = 5;
  assert.equal(rt.api.readSelection({ composedPath: () => [input] }), 'hello');
  input.type = 'password';
  assert.equal(rt.api.readSelection({ composedPath: () => [input] }), '');
  const textarea = new rt.Textarea();
  textarea.value = 'hello world'; textarea.selectionStart = 6; textarea.selectionEnd = 11;
  assert.equal(rt.api.readSelection({ composedPath: () => [textarea] }), 'world');
});

test('OpenAI Chat Completions request uses a system instruction and reasoning effort', () => {
  const rt = runtime();
  const request = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, effort: 'high' }, 'hello');
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(request.data);
  assert.equal(body.messages[0].content, '识别语言并翻译为简体中文。');
  assert.equal(body.messages[1].content, 'hello');
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.stream, false);
});

test('OpenAI Responses request maps thinking level to reasoning.effort', () => {
  const rt = runtime();
  const request = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'responses', effort: 'medium', target: 'en' }, '你好');
  const body = JSON.parse(request.data);
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(body.instructions, '识别语言并翻译为英语。');
  assert.equal(body.input, '你好');
  assert.deepEqual(JSON.parse(JSON.stringify(body.reasoning)), { effort: 'medium' });
});

test('Anthropic Messages uses adaptive effort for newer models and budgets for legacy models', () => {
  const rt = runtime();
  const newRequest = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6', effort: 'high' }, 'hello');
  assert.equal(newRequest.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(newRequest.headers['x-api-key'], 'test-key');
  assert.equal(newRequest.headers['anthropic-version'], '2023-06-01');
  const newBody = JSON.parse(newRequest.data);
  assert.equal(newBody.thinking.type, 'adaptive');
  assert.equal(newBody.output_config.effort, 'high');
  const oldRequest = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'anthropic', model: 'claude-sonnet-4-5', effort: 'medium' }, 'hello');
  const oldBody = JSON.parse(oldRequest.data);
  assert.deepEqual(JSON.parse(JSON.stringify(oldBody.thinking)), { type: 'enabled', budget_tokens: 4096 });
  assert.ok(oldBody.max_tokens > oldBody.thinking.budget_tokens);
  const autoBody = JSON.parse(rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'anthropic', model: 'claude-sonnet-4-6' }, 'hello').data);
  assert.equal(autoBody.thinking, undefined);
});

test('Gemini uses generateContent and modern thinking levels', () => {
  const rt = runtime();
  const request = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'models/gemini-3.5-flash', effort: 'high' }, 'hello');
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  assert.equal(request.headers['x-goog-api-key'], 'test-key');
  const body = JSON.parse(request.data);
  assert.equal(body.systemInstruction.parts[0].text, '识别语言并翻译为简体中文。');
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
});

test('Gemini 2.5 maps effort to thinkingBudget', () => {
  const rt = runtime();
  const request = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', effort: 'medium' }, 'hello');
  const body = JSON.parse(request.data);
  assert.equal(body.generationConfig.thinkingConfig.thinkingBudget, 8192);
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, undefined);
});

test('Ollama defaults to loopback and its local API token is not user data', () => {
  const rt = runtime();
  const request = rt.api.buildAiRequest({ ...DEFAULT_CONFIG, provider: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '' }, 'hello');
  assert.equal(request.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer ollama');
});

test('API base URL validation rejects non-local plain HTTP and credentials', () => {
  const rt = runtime();
  assert.equal(rt.api.normalizeBaseUrl('https://example.test/v1/chat/completions/'), 'https://example.test/v1');
  assert.equal(rt.api.normalizeBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.throws(() => rt.api.normalizeBaseUrl('http://example.test/v1'), /HTTPS/);
  assert.throws(() => rt.api.normalizeBaseUrl('https://user:pass@example.test/v1'), /账号/);
});

test('Model-list requests use provider-specific routes and auth', () => {
  const rt = runtime();
  const chat = rt.api.buildModelRequest({ ...DEFAULT_CONFIG, format: 'chat' });
  assert.equal(chat.url, 'https://api.openai.com/v1/models?limit=100');
  assert.equal(chat.headers.Authorization, 'Bearer test-key');
  const claude = rt.api.buildModelRequest({ ...DEFAULT_CONFIG, format: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' });
  assert.equal(claude.url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal(claude.headers['x-api-key'], 'test-key');
  const gemini = rt.api.buildModelRequest({ ...DEFAULT_CONFIG, format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
  assert.equal(gemini.url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
  assert.equal(gemini.headers['x-goog-api-key'], 'test-key');
});

test('Model lists handle OpenAI, Anthropic, Ollama and Gemini formats', () => {
  const rt = runtime();
  assert.deepEqual(Array.from(rt.api.parseModelList({ data: [{ id: 'gpt-x' }, { id: 'embed-x' }] }, 'chat')), ['gpt-x', 'embed-x']);
  assert.deepEqual(Array.from(rt.api.parseModelList({ data: [{ id: 'claude-x' }] }, 'anthropic')), ['claude-x']);
  assert.deepEqual(Array.from(rt.api.parseModelList({ models: [{ name: 'llama3' }] }, 'chat')), ['llama3']);
  assert.deepEqual(Array.from(rt.api.parseModelList({ models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed-x', supportedGenerationMethods: ['embedContent'] }] }, 'gemini')), ['gemini-x']);
});

test('Translation response parsers support all four API formats', () => {
  const rt = runtime();
  assert.equal(rt.api.parseAiTranslation({ choices: [{ message: { content: '你好' } }] }, 'chat'), '你好');
  assert.equal(rt.api.parseAiTranslation({ output_text: '你好' }, 'responses'), '你好');
  assert.equal(rt.api.parseAiTranslation({ content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: '你好' }] }, 'anthropic'), '你好');
  assert.equal(rt.api.parseAiTranslation({ candidates: [{ content: { parts: [{ text: '你' }, { text: '好' }] } }] }, 'gemini'), '你\n好');
  assert.equal(rt.api.parseAiTranslation({ choices: [{ message: { content: [{ type: 'text', text: '你好' }] } }] }, 'chat'), '你好');
});

test('Settings save API key, model, prompt and target in GM storage', () => {
  const rt = runtime();
  rt.api.showSettings();
  const fields = rt.api.settingsFields;
  fields.provider.value = 'deepseek';
  fields.format.value = 'chat';
  fields.baseUrl.value = 'https://api.deepseek.com';
  fields.apiKey.value = 'private-test-value';
  fields.model.value = 'deepseek-chat';
  fields.target.value = 'en';
  fields.effort.value = 'low';
  fields.prompt.value = 'Translate to {{target}}';
  const form = descendants(rt.api.panel).find(node => node.tagName === 'FORM');
  form.fire('submit');
  const saved = rt.storage.get(rt.api.STORAGE_KEY);
  assert.equal(saved.apiKey, 'private-test-value');
  assert.equal(saved.model, 'deepseek-chat');
  assert.equal(saved.target, 'en');
  assert.equal(saved.prompt, 'Translate to {{target}}');
  assert.ok(rt.api.panel.textContent.includes('设置已保存'));
});

test('Fetch models populates the selectable model suggestions', () => {
  const rt = runtime();
  rt.api.showSettings();
  const fields = rt.api.settingsFields;
  fields.provider.value = 'openai';
  fields.format.value = 'chat';
  fields.baseUrl.value = 'https://api.openai.com/v1';
  fields.apiKey.value = 'test-key';
  const datalist = descendants(rt.api.panel).find(node => node.tagName === 'DATALIST');
  const modelInput = fields.model;
  const feedback = descendants(rt.api.panel).find(node => node.getAttribute?.('role') === 'status');
  rt.api.fetchAvailableModels({ ...DEFAULT_CONFIG }, datalist, modelInput, feedback);
  assert.equal(rt.requests.length, 1);
  respond(rt.requests[0], { data: [{ id: 'model-a' }, { id: 'model-b' }] });
  assert.deepEqual(datalist.children.map(option => option.value), ['model-a', 'model-b']);
  assert.equal(modelInput.value, 'model-a');
  assert.ok(feedback.textContent.includes('2 个模型'));
});

test('Compatibility Unicode text is normalized for AI and Baidu while the original remains visible', () => {
  const stylized = '𝙨𝙚𝙣𝙨';
  assert.equal(rtNormalize(stylized), 'sens');
  const ai = runtime(DEFAULT_CONFIG);
  ai.api.translate(stylized);
  const aiBody = JSON.parse(ai.requests[0].options.data);
  assert.equal(aiBody.messages[1].content, 'sens');
  assert.ok(ai.api.panel.textContent.includes(stylized));

  const baidu = runtime({ provider: 'baidu', appid: '12345678901234567', baiduSecret: 'test-secret', target: 'zh' });
  baidu.api.translate(stylized);
  assert.equal(new URLSearchParams(baidu.requests[0].options.data).get('q'), 'sens');
  assert.ok(baidu.api.panel.textContent.includes(stylized));
});

function rtNormalize(text) { return runtime().api.normalizeSource(text); }

test('Translation request and copy action work; response is inserted as text', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.api.translate('hello');
  assert.equal(rt.requests.length, 1);
  assert.equal(rt.requests[0].options.url, 'https://api.openai.com/v1/chat/completions');
  const translated = '<img src=x onerror=alert(1)>你好';
  respond(rt.requests[0], { choices: [{ message: { content: translated } }] });
  assert.ok(rt.api.panel.textContent.includes(translated));
  const originalLabel = descendants(rt.api.panel).find(node => node.textContent === '原文');
  const completedLabel = descendants(rt.api.panel).find(node => node.textContent === '翻译完成');
  const originalText = descendants(rt.api.panel).find(node => node.textContent === 'hello');
  const translationText = descendants(rt.api.panel).find(node => node.className === 'text translation');
  assert.equal(originalLabel.className, 'result-label');
  assert.equal(completedLabel.className, 'status result-label');
  assert.equal(originalText.className, 'text original');
  assert.equal(translationText.textContent, translated);
  assert.equal(translationText.className, 'text translation');
  assert.ok(!descendants(rt.api.panel).some(node => node.tagName === 'IMG'));
  const copy = findButton(rt, '复制译文');
  assert.equal(copy.disabled, false);
  copy.fire('click');
  assert.equal(rt.clipboard, translated);
});

test('Baidu translation uses auto source and the target-language code', () => {
  const config = { provider: 'baidu', appid: '12345678901234567', baiduSecret: 'test-secret', target: 'en' };
  const rt = runtime(config);
  rt.api.translate('你好');
  const request = rt.requests[0].options;
  const body = new URLSearchParams(request.data);
  assert.equal(request.url, 'https://api.fanyi.baidu.com/api/trans/vip/translate');
  assert.equal(body.get('from'), 'auto');
  assert.equal(body.get('to'), 'en');
  assert.equal(body.get('sign'), createHash('md5').update(config.appid + '你好' + body.get('salt') + config.baiduSecret).digest('hex'));
});

test('Stale translation callbacks cannot replace a newer result', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.api.translate('first');
  rt.tick(1200);
  rt.api.translate('second');
  assert.equal(rt.requests[0].aborted, true);
  respond(rt.requests[1], { output_text: '新译文' });
  respond(rt.requests[0], { output_text: '旧译文' });
  assert.ok(rt.api.panel.textContent.includes('新译文'));
  assert.equal(rt.api.panel.textContent.includes('旧译文'), false);
});

test('HTTP errors, malformed JSON and missing translations show feedback', () => {
  for (const response of [
    { status: 401, responseText: JSON.stringify({ error: { message: 'invalid key' } }) },
    { status: 200, responseText: '<html>' },
    { status: 200, responseText: JSON.stringify({ choices: [] }) },
  ]) {
    const rt = runtime(DEFAULT_CONFIG);
    rt.api.translate('hello');
    rt.requests[0].options.onload(response);
    assert.ok(descendants(rt.api.panel).some(node => node.className === 'status error'));
  }
});

test('Text size is capped before sending and Escape cancels active work', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.api.translate('汉'.repeat(7000));
  assert.equal(rt.requests.length, 0);
  assert.ok(rt.api.panel.textContent.includes('20000'));
  rt.api.translate('hello');
  rt.document.fire('keydown', { key: 'Escape' });
  assert.equal(rt.api.panel.hidden, true);
  assert.equal(rt.requests[0].aborted, true);
});

const BAIDU_LLM_CONFIG = {
  provider: 'baidu_llm', appid: '12345678901234567', baiduAuth: 'sign',
  baiduSecret: 'document-secret', baiduApiKey: '', baiduReference: '', target: 'zh',
};

function withoutSubtle() {
  return { getRandomValues: values => webcrypto.getRandomValues(values) };
}

function binary(length) {
  return Uint8Array.from({ length }, (_, index) => (index * 131 + 255) & 255);
}

function assertNoDocumentSignature(request) {
  assert.equal(Object.hasOwn(request.headers, 'X-Timestamp'), false);
  assert.equal(Object.hasOwn(request.headers, 'X-Sign'), false);
  const body = JSON.parse(request.data);
  assert.equal(Object.hasOwn(body, 'salt'), false);
  assert.equal(Object.hasOwn(body, 'sign'), false);
}

test('SHA-256 matches Node for UTF-8, binary values and padding boundaries', () => {
  const rt = runtime();
  const inputs = [
    new Uint8Array(), new TextEncoder().encode('abc'), new TextEncoder().encode('中文摘要😀\n第二行'),
    ...[1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 129, 8193].map(binary),
  ];
  for (const input of inputs) {
    const actual = rt.api.sha256(input);
    assert.equal(actual.length, 32);
    assert.equal(Buffer.from(actual).toString('hex'), createHash('sha256').update(input).digest('hex'));
  }
});

test('Native WebCrypto HMAC-SHA256 matches Node for Unicode and long keys', async () => {
  let imports = 0;
  let signatures = 0;
  const rt = runtime({}, {}, { crypto: {
    getRandomValues: values => webcrypto.getRandomValues(values),
    subtle: {
      importKey(...args) { imports++; return webcrypto.subtle.importKey(...args); },
      sign(...args) { signatures++; return webcrypto.subtle.sign(...args); },
    },
  } });
  const vectors = [
    ['key', 'The quick brown fox jumps over the lazy dog'],
    ['密钥🔑', '中文请求正文😀'],
    ['k'.repeat(64), 'a'.repeat(56)],
    ['长密钥😀'.repeat(40), '带换行\n和引号"的正文'],
  ];
  for (const [key, text] of vectors) {
    const actual = await rt.api.hmacSha256(key, text);
    assert.equal(Buffer.from(actual).toString('hex'), createHmac('sha256', key).update(text).digest('hex'));
  }
  assert.equal(imports, vectors.length);
  assert.equal(signatures, vectors.length);
});

test('HTTP fallback HMAC-SHA256 works without crypto.subtle and matches Node', async () => {
  const rt = runtime({}, {}, { crypto: withoutSubtle() });
  for (const [key, text] of [
    ['', ''], ['key', ''], ['密钥🔑', '中文请求正文😀'],
    ['k'.repeat(63), 'a'.repeat(55)], ['k'.repeat(64), 'a'.repeat(56)],
    ['k'.repeat(65), 'a'.repeat(64)], ['长密钥😀'.repeat(40), '文档'.repeat(400)],
  ]) {
    const actual = await rt.api.hmacSha256(key, text);
    assert.equal(Buffer.from(actual).toString('hex'), createHmac('sha256', key).update(text).digest('hex'));
  }
});

test('Base64 preserves arbitrary binary data across chunk and padding boundaries', () => {
  const rt = runtime();
  for (const length of [0, 1, 2, 3, 255, 256, 24575, 24576, 24577, 49151, 49152, 49153, 100001]) {
    const input = binary(length);
    const actual = rt.api.bytesToBase64(input);
    assert.equal(actual, Buffer.from(input).toString('base64'), `Base64 length ${length}`);
    assert.deepEqual(Buffer.from(actual, 'base64'), Buffer.from(input));
  }
});

test('Baidu LLM signs the JSON text request using its independent MD5 protocol', () => {
  const rt = runtime();
  const config = { ...BAIDU_LLM_CONFIG, appid: ' 12345678901234567 ', baiduSecret: ' 文本密钥 ', target: 'en', baiduReference: '请译为{{target}}，保留中文名与😀。' };
  const text = '你好，世界😀\n"quoted"';
  const request = rt.api.getBaiduLlmRequest(config, text);
  const body = JSON.parse(request.data);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate');
  assert.equal(request.headers['Content-Type'], 'application/json');
  assert.equal(request.headers.Authorization, undefined);
  assert.equal(body.appid, '12345678901234567');
  assert.equal(body.q, text);
  assert.equal(body.from, 'auto');
  assert.equal(body.to, 'en');
  assert.equal(body.model_type, 'llm');
  assert.equal(body.reference, '请译为英语，保留中文名与😀。');
  assert.ok(typeof body.salt === 'string' && body.salt.length > 0);
  assert.equal(body.sign, createHash('md5').update(body.appid + text + body.salt + '文本密钥').digest('hex'));
  assert.equal(request.anonymous, true);
  assert.equal(request.data.includes('文本密钥'), false);
});

test('Baidu LLM API Key uses Bearer auth and omits salt, sign and an empty reference', () => {
  const rt = runtime();
  const request = rt.api.getBaiduLlmRequest({
    ...BAIDU_LLM_CONFIG, baiduAuth: 'apiKey', baiduApiKey: ' api-only-key ', baiduSecret: '',
  }, 'hello');
  const body = JSON.parse(request.data);
  assert.equal(request.headers.Authorization, 'Bearer api-only-key');
  assert.equal(body.q, 'hello');
  assert.equal(body.model_type, 'llm');
  assert.equal(Object.hasOwn(body, 'salt'), false);
  assert.equal(Object.hasOwn(body, 'sign'), false);
  assert.equal(Object.hasOwn(body, 'reference'), false);
  assert.equal(request.data.includes('api-only-key'), false);
});

test('Baidu LLM text and reference limits count Unicode code points', () => {
  const rt = runtime();
  const text = '😀'.repeat(6000);
  const reference = '😀'.repeat(500);
  assert.equal(JSON.parse(rt.api.getBaiduLlmRequest({ ...BAIDU_LLM_CONFIG, baiduReference: reference }, text).data).q, text);
  assert.throws(() => rt.api.getBaiduLlmRequest(BAIDU_LLM_CONFIG, 'a'.repeat(6001)), /6000/);
  assert.throws(() => rt.api.getBaiduLlmRequest(BAIDU_LLM_CONFIG, '😀'.repeat(6001)), /6000/);
  assert.throws(() => rt.api.getBaiduLlmRequest({ ...BAIDU_LLM_CONFIG, baiduReference: '😀'.repeat(501) }, 'hello'), /500/);
  const exactReference = 'a'.repeat(496) + '{{target}}';
  assert.equal(Array.from(JSON.parse(rt.api.getBaiduLlmRequest({ ...BAIDU_LLM_CONFIG, baiduReference: exactReference }, 'hello').data).reference).length, 500);
  assert.throws(() => rt.api.getBaiduLlmRequest({ ...BAIDU_LLM_CONFIG, baiduReference: 'a'.repeat(497) + '{{target}}' }, 'hello'), /500/);
});

test('Modern Baidu helpers validate 17-digit APPID and the selected credential', async () => {
  const rt = runtime();
  for (const appid of ['', '1234567890123456', '123456789012345678', '1234567890123456x']) {
    const config = { ...BAIDU_LLM_CONFIG, appid };
    assert.throws(() => rt.api.getBaiduLlmRequest(config, 'hello'), /APPID/);
    await assert.rejects(() => rt.api.buildBaiduDocumentRequest(config, 'query/trans', { requestId: 'job' }), /APPID/);
  }
  for (const config of [
    { ...BAIDU_LLM_CONFIG, baiduSecret: ' ' },
    { ...BAIDU_LLM_CONFIG, baiduAuth: 'apiKey', baiduApiKey: ' ' },
  ]) {
    assert.throws(() => rt.api.getBaiduLlmRequest(config, 'hello'), /密钥|API Key/);
    await assert.rejects(() => rt.api.buildBaiduDocumentRequest(config, 'query/trans', { requestId: 'job' }), /密钥|API Key/);
  }
});

test('Document requests sign exact UTF-8 JSON with HMAC-SHA256 for all four routes', async () => {
  const rt = runtime();
  const config = { ...BAIDU_LLM_CONFIG, appid: ' 12345678901234567 ', baiduSecret: ' 文档密钥🔑 ' };
  const body = { from: 'auto', to: 'en', filename: '中文项目😀.txt', file: 'YWJj', metadata: { note: '保留"引号"\n与换行', order: [2, 1] } };
  const serialized = JSON.stringify(body);
  for (const route of ['createjob/quote', 'createjob/trans', 'query/quote', 'query/trans']) {
    const request = await rt.api.buildBaiduDocumentRequest(config, route, body);
    assert.equal(request.method, 'POST');
    assert.equal(request.url, `https://fanyi-api.baidu.com/transapi/doctrans/${route}`);
    assert.equal(request.headers['Content-Type'], 'application/json');
    assert.equal(request.headers['X-Appid'], '12345678901234567');
    assert.equal(request.headers['X-Timestamp'], String(Math.floor(rt.now / 1000)));
    assert.equal(request.headers.Authorization, undefined);
    assert.equal(request.data, serialized);
    const signed = request.headers['X-Appid'] + request.headers['X-Timestamp'] + request.data;
    assert.equal(request.headers['X-Sign'], createHmac('sha256', '文档密钥🔑').update(signed).digest('base64'));
    assert.equal(Buffer.from(request.headers['X-Sign'], 'base64').length, 32);
    assert.notEqual(request.headers['X-Sign'], createHash('md5').update(signed).digest('hex'));
    assert.equal(request.anonymous, true);
    assert.equal(Object.hasOwn(JSON.parse(request.data), 'sign'), false);
    assert.equal(Object.hasOwn(JSON.parse(request.data), 'salt'), false);
    assert.equal(request.data.includes('文档密钥'), false);
  }
  assert.equal(JSON.stringify(body), serialized);
});

test('Document HTTP fallback signs its actual JSON without WebCrypto subtle', async () => {
  const rt = runtime({}, {}, { crypto: withoutSubtle(), now: 2000000000999 });
  const body = { requestId: '文档任务😀', to: 'zh', note: '中文 JSON 必须按 UTF-8 签名' };
  const request = await rt.api.buildBaiduDocumentRequest(BAIDU_LLM_CONFIG, 'query/trans', body);
  assert.equal(request.headers['X-Timestamp'], '2000000000');
  const signed = BAIDU_LLM_CONFIG.appid + request.headers['X-Timestamp'] + request.data;
  assert.equal(request.headers['X-Sign'], createHmac('sha256', BAIDU_LLM_CONFIG.baiduSecret).update(signed).digest('base64'));
});

test('Document API Key auth omits HMAC and MD5 credentials for every route', async () => {
  const rt = runtime({}, {}, { crypto: {} });
  for (const route of ['createjob/quote', 'createjob/trans', 'query/quote', 'query/trans']) {
    const request = await rt.api.buildBaiduDocumentRequest({
      ...BAIDU_LLM_CONFIG, baiduAuth: 'apiKey', baiduApiKey: ' document-api-key ', baiduSecret: '',
    }, route, { requestId: 'job-1' });
    assert.equal(request.headers['X-Appid'], BAIDU_LLM_CONFIG.appid);
    assert.equal(request.headers.Authorization, 'Bearer document-api-key');
    assertNoDocumentSignature(request);
    assert.equal(request.data.includes('document-api-key'), false);
  }
});

test('Document requests reject unrecognized and path-traversal routes', async () => {
  const rt = runtime();
  for (const route of ['', 'createjob', 'query/delete', '../query/trans', 'query/trans?extra=1', 'https://example.test/query/trans']) {
    await assert.rejects(() => rt.api.buildBaiduDocumentRequest(BAIDU_LLM_CONFIG, route, {}), /路径/);
  }
});

test('Document file metadata accepts supported formats and preserves the original filename', () => {
  const rt = runtime();
  for (const format of ['doc', 'docx', 'pdf', 'xls', 'xlsx', 'ppt', 'pptx', 'html', 'htm', 'txt', 'xml']) {
    const filename = `中文 report.${format.toUpperCase()}`;
    const info = rt.api.documentFileInfo({ name: filename, size: 1 });
    assert.equal(info.format, format);
    assert.equal(info.filename, filename);
  }
});

test('Document size validation uses Base64 expansion at the exact 50,000,000-byte boundary', () => {
  const rt = runtime();
  assert.equal(rt.api.documentFileInfo({ name: 'limit.pdf', size: 37500000 }).format, 'pdf');
  assert.throws(() => rt.api.documentFileInfo({ name: 'too-large.pdf', size: 37500001 }), /50 MB|37\.5 MB/);
  assert.throws(() => rt.api.documentFileInfo({ name: 'too-large.pdf', size: 50000000 }), /50 MB|37\.5 MB/);
  for (const size of [0, -1, NaN, Infinity, undefined, '12']) {
    assert.throws(() => rt.api.documentFileInfo({ name: 'empty.pdf', size }), /内容/);
  }
});

test('Document file validation rejects missing files and unsupported extensions', () => {
  const rt = runtime();
  assert.throws(() => rt.api.documentFileInfo(), /选择/);
  for (const name of ['', 'notes.md', 'archive.zip', 'script.exe', 'file.pdf.exe', 'no-extension', '__proto__']) {
    assert.throws(() => rt.api.documentFileInfo({ name, size: 20 }), /文档/);
  }
});

test('Document download URLs allow HTTP(S) and reject credentials or executable schemes', () => {
  const rt = runtime();
  assert.equal(rt.api.documentDownloadUrl('https://download.example.test/译文.pdf?token=abc'), new URL('https://download.example.test/译文.pdf?token=abc').href);
  assert.equal(rt.api.documentDownloadUrl('http://download.example.test/report.pdf'), 'http://download.example.test/report.pdf');
  for (const url of [
    '', 'not a url', '/relative.pdf', '//download.example.test/report.pdf',
    'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///tmp/report.pdf',
    'ftp://download.example.test/report.pdf', 'https://user:pass@download.example.test/report.pdf',
    'https://user@download.example.test/report.pdf', 'https://:pass@download.example.test/report.pdf',
  ]) {
    assert.throws(() => rt.api.documentDownloadUrl(url), /下载地址/);
  }
});

test('Baidu LLM translate sends JSON without an AI model and shows a copyable result', async () => {
  for (const auth of ['sign', 'apiKey']) {
    const rt = runtime({ ...BAIDU_LLM_CONFIG, baiduAuth: auth, baiduApiKey: 'llm-key' });
    await rt.api.translate('Hello\nworld');
    assert.equal(rt.requests.length, 1);
    const request = rt.requests[0];
    assert.equal(request.options.url, 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate');
    const body = JSON.parse(request.options.data);
    assert.equal(body.q, 'Hello\nworld');
    assert.equal(body.from, 'auto');
    assert.equal(body.to, 'zh');
    if (auth === 'sign') assert.equal(body.sign, createHash('md5').update(body.appid + body.q + body.salt + BAIDU_LLM_CONFIG.baiduSecret).digest('hex'));
    else {
      assert.equal(request.options.headers.Authorization, 'Bearer llm-key');
      assert.equal(Object.hasOwn(body, 'salt'), false);
      assert.equal(Object.hasOwn(body, 'sign'), false);
    }
    respond(request, { error_code: '52000', trans_result: [{ src: 'Hello', dst: '你好' }, { src: 'world', dst: '世界' }] });
    assert.ok(rt.api.panel.textContent.includes('翻译完成'));
    assert.ok(rt.api.panel.textContent.includes('Hello\nworld'));
    assert.equal(descendants(rt.api.panel).find(node => node.className === 'text translation').textContent, '你好\n世界');
    const copy = findButton(rt, '复制译文');
    assert.equal(copy.disabled, false);
    copy.click();
    assert.equal(rt.clipboard, '你好\n世界');
  }
});

test('Baidu LLM translate surfaces service, HTTP, JSON and empty-result errors', async () => {
  const cases = [
    { status: 200, responseText: JSON.stringify({ error_code: '54001', error_msg: 'Invalid Sign' }), expected: /54001/ },
    { status: 401, responseText: JSON.stringify({ error: { message: 'invalid API key' } }), expected: /401/ },
    { status: 200, responseText: '<html>gateway failure</html>', expected: /JSON/ },
    { status: 200, responseText: JSON.stringify({ trans_result: [] }), expected: /译文/ },
  ];
  for (const response of cases) {
    const rt = runtime(BAIDU_LLM_CONFIG);
    await rt.api.translate('hello');
    assert.equal(rt.requests.length, 1);
    rt.requests[0].options.onload(response);
    const feedback = descendants(rt.api.panel).find(node => node.className === 'status error');
    assert.ok(feedback, 'Expected a visible translation error');
    assert.match(feedback.textContent, response.expected);
    assert.equal(findButton(rt, '复制译文').disabled, true);
  }
});

test('Baidu LLM translate accepts 6000 code points and blocks 6001 before any request', async () => {
  const accepted = runtime(BAIDU_LLM_CONFIG);
  await accepted.api.translate('汉'.repeat(6000));
  assert.equal(accepted.requests.length, 1);
  assert.equal(JSON.parse(accepted.requests[0].options.data).q.length, 6000);
  const rejected = runtime(BAIDU_LLM_CONFIG);
  await rejected.api.translate('a'.repeat(6001));
  assert.equal(rejected.requests.length, 0);
  const feedback = descendants(rejected.api.panel).find(node => node.className === 'status error');
  assert.ok(feedback);
  assert.match(feedback.textContent, /6000/);
});

test('Baidu LLM translates normalized text while preserving the visible original', async () => {
  const rt = runtime(BAIDU_LLM_CONFIG);
  const stylized = '𝙨𝙚𝙣𝙨';
  await rt.api.translate(stylized);
  assert.equal(rt.requests.length, 1);
  assert.equal(JSON.parse(rt.requests[0].options.data).q, 'sens');
  assert.ok(rt.api.panel.textContent.includes(stylized));
});

const DOCUMENT_CONFIG = {
  ...DEFAULT_CONFIG, ...BAIDU_LLM_CONFIG, provider: 'openai',
  baiduAuth: 'apiKey', baiduApiKey: 'document-api-key',
};

function labeledField(rt, caption) {
  const label = descendants(rt.api.panel).find(node => node.tagName === 'LABEL' && node.textContent.startsWith(caption));
  assert.ok(label, `Expected the ${caption} label`);
  const field = label.children.find(node => ['INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName));
  assert.ok(field, `Expected the ${caption} field`);
  return field;
}

function documentFields(rt) {
  return {
    file: labeledField(rt, '待翻译文档'), from: labeledField(rt, '原文语言'), to: labeledField(rt, '翻译成'),
    outputFormat: labeledField(rt, '输出格式'), outputMode: labeledField(rt, '输出模式'),
    reference: labeledField(rt, '文档翻译指令'), taskId: labeledField(rt, '任务编号'),
    transImage: labeledField(rt, '翻译文档中的图片'),
  };
}

function documentRuntime(saved = {}, options = {}) {
  const rt = runtime({ ...DOCUMENT_CONFIG, ...saved }, {}, options);
  rt.api.showDocumentTranslation();
  return rt;
}

function sampleDocument(name = '中文说明😀.txt', contents = Buffer.from('中文文档😀\nsecond line')) {
  return { name, size: contents.length, async arrayBuffer() { return Uint8Array.from(contents).buffer; } };
}

function chooseDocument(rt, file) {
  const input = documentFields(rt).file;
  input.files = [file];
  input.fire('change');
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function settle() { await new Promise(resolve => setImmediate(resolve)); }

function assertDocumentRoute(request, route) {
  assert.ok(request, `Expected a ${route} request`);
  assert.equal(request.options.url, `https://fanyi-api.baidu.com/transapi/doctrans/${route}`);
}

async function answerDocument(request, data) {
  respond(request, { code: 0, data });
  await settle();
}

async function uploadDocument(rt, file = sampleDocument()) {
  chooseDocument(rt, file);
  const previous = rt.requests.length;
  findButton(rt, '上传并获取报价').click();
  await settle();
  assert.equal(rt.requests.length, previous + 1);
  const request = rt.requests.at(-1);
  assertDocumentRoute(request, 'createjob/quote');
  return request;
}

async function readyDocumentQuote(rt, file = sampleDocument()) {
  const upload = await uploadDocument(rt, file);
  await answerDocument(upload, { fileId: 'file-quote-1' });
  assertDocumentRoute(rt.requests.at(-1), 'query/quote');
  await answerDocument(rt.requests.at(-1), { status: 1, from: 'en', charCount: 23, amount: 123, lastFreeCharCount: 1000 });
  assert.equal(findButton(rt, '开始翻译').disabled, false);
}

test('Document menu opens credential setup and saves Baidu credentials without changing the AI provider', () => {
  const rt = runtime(DEFAULT_CONFIG);
  const menu = rt.commands.find(command => command.name === '百度大模型文档翻译');
  assert.ok(menu);
  menu.callback();
  assert.ok(rt.api.panel.textContent.includes('百度文档翻译设置'));
  assert.ok(findButton(rt, '保存并打开文档翻译'));
  const fields = rt.api.settingsFields;
  assert.equal(fields.provider.value, 'openai');
  fields.appid.value = BAIDU_LLM_CONFIG.appid;
  fields.baiduAuth.value = 'apiKey';
  fields.baiduAuth.fire('change');
  fields.baiduApiKey.value = 'new-document-key';
  descendants(rt.api.panel).find(node => node.tagName === 'FORM').fire('submit');
  const saved = rt.storage.get(rt.api.STORAGE_KEY);
  assert.equal(saved.provider, 'openai');
  assert.equal(saved.apiKey, DEFAULT_CONFIG.apiKey);
  assert.equal(saved.model, DEFAULT_CONFIG.model);
  assert.equal(saved.baiduApiKey, 'new-document-key');
  assert.ok(rt.api.panel.textContent.includes('百度大模型文档翻译'));
  assert.equal(documentFields(rt).file.type, 'file');
  assert.equal(rt.requests.length, 0);
});

test('Document file selection exposes all supported types and only compatible output formats', () => {
  const rt = documentRuntime();
  const fields = documentFields(rt);
  const outputs = {
    doc: ['docx', 'pdf'], docx: ['docx', 'pdf'], pdf: ['docx', 'pdf'],
    xls: ['xlsx'], xlsx: ['xlsx'], ppt: ['pptx'], pptx: ['pptx'],
    html: ['html'], htm: ['html'], txt: ['txt'], xml: ['xml'],
  };
  assert.deepEqual(fields.file.accept.split(',').sort(), Object.keys(outputs).map(format => `.${format}`).sort());
  for (const [format, supported] of Object.entries(outputs)) {
    chooseDocument(rt, sampleDocument(`report.${format.toUpperCase()}`));
    assert.deepEqual(fields.outputFormat.children.map(option => option.value), ['', ...supported]);
    assert.equal(fields.outputFormat.value, '');
    assert.equal(findButton(rt, '开始翻译').disabled, true);
  }
  assert.equal(rt.requests.length, 0);
});

test('Document quote uploads Base64 content, polls and displays price without submitting a paid task', async () => {
  const rt = documentRuntime({ target: 'en' });
  const fields = documentFields(rt);
  const contents = Buffer.from('中文内容😀\n文档第二行');
  chooseDocument(rt, sampleDocument('项目说明.TXT', contents));
  fields.transImage.checked = true;
  fields.transImage.fire('change');
  findButton(rt, '上传并获取报价').click();
  await settle();
  assert.equal(rt.requests.length, 1);
  assertDocumentRoute(rt.requests[0], 'createjob/quote');
  const body = JSON.parse(rt.requests[0].options.data);
  assert.equal(body.from, 'auto');
  assert.equal(body.to, 'en');
  assert.equal(body.input.content, contents.toString('base64'));
  assert.equal(body.input.format, 'txt');
  assert.equal(body.input.filename, '项目说明.TXT');
  assert.equal(body.input.transImage, 1);
  assert.equal(body.input.modelType, 'llm');
  assert.equal(rt.requests[0].options.headers.Authorization, 'Bearer document-api-key');
  assert.equal(rt.storage.has(rt.api.DOCUMENT_TASK_KEY), false);
  await answerDocument(rt.requests[0], { fileId: 'file-only-quote' });
  assertDocumentRoute(rt.requests[1], 'query/quote');
  assert.deepEqual(JSON.parse(rt.requests[1].options.data), { fileId: 'file-only-quote' });
  await answerDocument(rt.requests[1], { status: 0 });
  assert.equal(rt.requests.length, 2);
  assert.equal(rt.timers.size, 1);
  assert.equal([...rt.timers.values()][0].due - rt.now, 1000);
  rt.runNextTimer();
  await settle();
  assertDocumentRoute(rt.requests[2], 'query/quote');
  await answerDocument(rt.requests[2], { status: 1, from: 'zh', charCount: 345, amount: 12345, lastFreeCharCount: 6789 });
  assert.ok(rt.api.panel.textContent.includes('¥123.45'));
  assert.ok(rt.api.panel.textContent.includes('345'));
  assert.ok(rt.api.panel.textContent.includes('6789'));
  assert.equal(findButton(rt, '开始翻译').disabled, false);
  assert.equal(rt.requests.some(request => request.options.url.endsWith('/createjob/trans')), false);
  assert.equal(rt.storage.has(rt.api.DOCUMENT_TASK_KEY), false);
  assert.equal(rt.timers.size, 0);
});

test('Document translation submits once after explicit confirmation and renders a download with final consumption', async () => {
  const rt = documentRuntime();
  await readyDocumentQuote(rt);
  const start = findButton(rt, '开始翻译');
  start.click();
  start.fire('click');
  await settle();
  assert.equal(rt.requests.filter(request => request.options.url.endsWith('/createjob/trans')).length, 1);
  const submit = rt.requests.at(-1);
  assertDocumentRoute(submit, 'createjob/trans');
  const body = JSON.parse(submit.options.data);
  assert.equal(body.from, 'en');
  assert.equal(body.to, 'zh');
  assert.equal(body.input.fileId, 'file-quote-1');
  assert.equal(body.input.format, 'txt');
  assert.equal(body.input.filename, '中文说明😀.txt');
  assert.equal(body.input.transImage, 0);
  assert.equal(body.input.modelType, 'llm');
  assert.equal(Object.hasOwn(body.input, 'content'), false);
  assert.deepEqual(body.output, { format: '', mode: 1 });
  assert.equal(rt.storage.get(rt.api.DOCUMENT_TASK_KEY).state, 'submitting');
  await answerDocument(submit, { requestId: '123456' });
  const task = rt.storage.get(rt.api.DOCUMENT_TASK_KEY);
  assert.equal(task.requestId, 123456);
  assert.equal(task.appid, BAIDU_LLM_CONFIG.appid);
  assert.equal(task.filename, '中文说明😀.txt');
  assert.equal(task.state, 'submitted');
  assert.ok(task.size > 0);
  assert.doesNotMatch(JSON.stringify(task), /document-secret|document-api-key|test-key/);
  assert.equal(documentFields(rt).taskId.value, '123456');
  assertDocumentRoute(rt.requests.at(-1), 'query/trans');
  assert.deepEqual(JSON.parse(rt.requests.at(-1).options.data), { requestId: 123456 });
  await answerDocument(rt.requests.at(-1), { status: 0 });
  assert.equal(rt.timers.size, 1);
  rt.runNextTimer();
  await settle();
  const downloadUrl = 'https://download.example.test/translated.txt?ticket=download';
  await answerDocument(rt.requests.at(-1), { status: 1, name: '中文译文.txt', fileSrcUrl: downloadUrl, charCount: 23, amount: 456 });
  const download = descendants(rt.api.panel).find(node => node.tagName === 'A' && node.textContent === '下载译文');
  assert.equal(download.hidden, false);
  assert.equal(download.href, downloadUrl);
  assert.equal(download.target, '_blank');
  assert.match(download.rel, /noopener/);
  assert.equal(download.referrerPolicy, 'no-referrer');
  assert.ok(rt.api.panel.textContent.includes('文档翻译完成'));
  assert.ok(rt.api.panel.textContent.includes('消费金额：¥4.56'));
  assert.equal(rt.timers.size, 0);
});

test('Document task recovery queries the persisted task without resubmitting or storing credentials', async () => {
  const rt = documentRuntime();
  await readyDocumentQuote(rt);
  findButton(rt, '开始翻译').click();
  await settle();
  await answerDocument(rt.requests.at(-1), { requestId: 234567 });
  const pending = rt.requests.at(-1);
  await answerDocument(pending, { status: 0 });
  const saved = rt.storage.get(rt.api.DOCUMENT_TASK_KEY);
  assert.equal(rt.timers.size, 1);
  findButton(rt, '停止查询').click();
  assert.equal(rt.timers.size, 0);
  assert.equal(rt.storage.get(rt.api.DOCUMENT_TASK_KEY), saved);
  const before = rt.requests.length;
  rt.api.showDocumentTranslation();
  assert.equal(documentFields(rt).taskId.value, '234567');
  assert.equal(rt.requests.length, before);
  assert.equal(findButton(rt, '开始翻译').disabled, true);
  findButton(rt, '查询任务').click();
  await settle();
  assert.equal(rt.requests.length, before + 1);
  assertDocumentRoute(rt.requests.at(-1), 'query/trans');
  assert.deepEqual(JSON.parse(rt.requests.at(-1).options.data), { requestId: 234567 });
  assert.equal(rt.requests.filter(request => request.options.url.endsWith('/createjob/trans')).length, 1);
  assert.doesNotMatch(JSON.stringify(rt.storage.get(rt.api.DOCUMENT_TASK_KEY)), /document-secret|document-api-key|test-key/);
});

test('Document quote failures show feedback and keep paid submission disabled', async () => {
  for (const response of [
    { status: 200, responseText: JSON.stringify({ code: 10005, msg: 'bad credentials' }) },
    { status: 503, responseText: JSON.stringify({ message: 'service unavailable' }) },
    { status: 200, responseText: '<html>gateway</html>' },
    { status: 200, responseText: JSON.stringify({ code: 0, data: {} }) },
  ]) {
    const rt = documentRuntime();
    const request = await uploadDocument(rt);
    request.options.onload(response);
    await settle();
    assert.ok(descendants(rt.api.panel).some(node => node.className === 'status error'));
    assert.equal(findButton(rt, '开始翻译').disabled, true);
    assert.equal(rt.requests.length, 1);
    assert.equal(rt.timers.size, 0);
  }
  const rt = documentRuntime();
  await answerDocument(await uploadDocument(rt), { fileId: 'bad-document' });
  await answerDocument(rt.requests.at(-1), { status: 2 });
  assert.ok(rt.api.panel.textContent.includes('解析失败'));
  assert.equal(findButton(rt, '开始翻译').disabled, true);
});

test('Changing a file, language or image option aborts active quotes and ignores stale responses', async () => {
  for (const fieldName of ['file', 'from', 'to', 'transImage']) {
    const rt = documentRuntime();
    const pending = await uploadDocument(rt);
    const field = documentFields(rt)[fieldName];
    if (fieldName === 'file') field.files = [sampleDocument('replacement.pdf')];
    else if (fieldName === 'transImage') field.checked = true;
    else field.value = 'en';
    field.fire('change');
    assert.equal(pending.aborted, true);
    await answerDocument(pending, { fileId: 'stale-file' });
    assert.equal(rt.requests.length, 1);
    assert.equal(rt.timers.size, 0);
    assert.equal(findButton(rt, '开始翻译').disabled, true);
    assert.ok(rt.api.panel.textContent.includes('重新获取报价'));
  }
});

test('Changing quote inputs clears polling timers and invalidates a completed quote', async () => {
  for (const fieldName of ['file', 'from', 'to', 'transImage']) {
    const polling = documentRuntime();
    await answerDocument(await uploadDocument(polling), { fileId: 'polling-file' });
    await answerDocument(polling.requests.at(-1), { status: 0 });
    assert.equal(polling.timers.size, 1);
    documentFields(polling)[fieldName].fire('change');
    assert.equal(polling.timers.size, 0);
    const quoted = documentRuntime();
    await readyDocumentQuote(quoted);
    documentFields(quoted)[fieldName].fire('change');
    assert.equal(findButton(quoted, '开始翻译').disabled, true);
    const before = quoted.requests.length;
    findButton(quoted, '开始翻译').fire('click');
    await settle();
    assert.equal(quoted.requests.length, before);
  }
});

test('Document polling uses one second through 1 MiB and ten seconds for larger files', async () => {
  for (const [size, delay] of [[1024 * 1024, 1000], [1024 * 1024 + 1, 10000]]) {
    const rt = documentRuntime();
    await answerDocument(await uploadDocument(rt, sampleDocument('large.pdf', binary(size))), { fileId: 'large-file' });
    await answerDocument(rt.requests.at(-1), { status: 0 });
    assert.equal([...rt.timers.values()][0].due - rt.now, delay);
    rt.runNextTimer();
    await settle();
    await answerDocument(rt.requests.at(-1), { status: 1, from: 'en', amount: 200 });
    findButton(rt, '开始翻译').click();
    await settle();
    await answerDocument(rt.requests.at(-1), { requestId: 345678 });
    await answerDocument(rt.requests.at(-1), { status: 0 });
    assert.equal([...rt.timers.values()][0].due - rt.now, delay);
    findButton(rt, '停止查询').click();
    assert.equal(rt.timers.size, 0);
  }
});

test('Escape aborts document task queries while keeping the persisted task for recovery', async () => {
  const rt = documentRuntime();
  documentFields(rt).taskId.value = '456789';
  findButton(rt, '查询任务').click();
  await settle();
  const pending = rt.requests.at(-1);
  rt.document.fire('keydown', { key: 'Escape' });
  assert.equal(pending.aborted, true);
  assert.equal(rt.api.panel.hidden, true);
  assert.equal(rt.storage.get(rt.api.DOCUMENT_TASK_KEY).requestId, 456789);
  await answerDocument(pending, { status: 1, fileSrcUrl: 'https://download.example.test/stale.pdf' });
  assert.equal(rt.api.panel.hidden, true);
  assert.equal(rt.timers.size, 0);
  rt.api.showDocumentTranslation();
  assert.equal(documentFields(rt).taskId.value, '456789');
  assert.equal(descendants(rt.api.panel).find(node => node.tagName === 'A' && node.textContent === '下载译文').hidden, true);
});

test('Closing or stopping during asynchronous file reading prevents document upload', async () => {
  for (const action of ['Escape', '停止查询']) {
    const gate = deferred();
    const rt = documentRuntime();
    chooseDocument(rt, { name: 'pending.txt', size: 3, arrayBuffer: () => gate.promise });
    findButton(rt, '上传并获取报价').click();
    if (action === 'Escape') rt.document.fire('keydown', { key: 'Escape' });
    else findButton(rt, action).click();
    gate.resolve(Uint8Array.from([97, 98, 99]).buffer);
    await settle();
    assert.equal(rt.requests.length, 0);
    assert.equal(rt.timers.size, 0);
    assert.equal(findButton(rt, '开始翻译').disabled, true);
  }
});

test('Closing during asynchronous HMAC signing prevents a late document request', async () => {
  const gate = deferred();
  let signing = false;
  const rt = documentRuntime({ baiduAuth: 'sign' }, { crypto: {
    subtle: {
      async importKey() { return {}; },
      sign() { signing = true; return gate.promise; },
    },
  } });
  chooseDocument(rt, sampleDocument());
  findButton(rt, '上传并获取报价').click();
  await settle();
  assert.equal(signing, true);
  assert.equal(rt.requests.length, 0);
  rt.document.fire('keydown', { key: 'Escape' });
  gate.resolve(new Uint8Array(32).buffer);
  await settle();
  assert.equal(rt.requests.length, 0);
  assert.equal(rt.api.panel.hidden, true);
});

test('Uncertain paid submission errors persist a warning and never retry automatically', async () => {
  for (const callback of ['onerror', 'ontimeout']) {
    const rt = documentRuntime();
    await readyDocumentQuote(rt);
    findButton(rt, '开始翻译').click();
    await settle();
    const submitted = rt.requests.at(-1);
    assertDocumentRoute(submitted, 'createjob/trans');
    submitted.options[callback]();
    await settle();
    const count = rt.requests.length;
    assert.equal(rt.storage.get(rt.api.DOCUMENT_TASK_KEY).state, 'submitting');
    assert.ok(rt.api.panel.textContent.includes('控制台核对'));
    assert.equal(findButton(rt, '开始翻译').disabled, true);
    assert.equal(rt.timers.size, 0);
    rt.api.showDocumentTranslation();
    assert.equal(rt.requests.length, count);
    assert.ok(rt.api.panel.textContent.includes('上次提交尚未确认'));
    assert.equal(findButton(rt, '开始翻译').disabled, true);
  }
});

test('Document instructions enforce the expanded 1000-codepoint limit and preserve output choices', async () => {
  const rt = documentRuntime();
  await readyDocumentQuote(rt, sampleDocument('instructions.pdf'));
  const fields = documentFields(rt);
  fields.outputFormat.value = 'pdf';
  fields.outputMode.value = '2';
  fields.reference.value = '😀'.repeat(996) + '{{target}}';
  const before = rt.requests.length;
  findButton(rt, '开始翻译').click();
  await settle();
  assert.equal(rt.requests.length, before);
  assert.ok(rt.api.panel.textContent.includes('少于 1000'));
  fields.reference.value = '😀'.repeat(995) + '{{target}}';
  findButton(rt, '开始翻译').click();
  await settle();
  assertDocumentRoute(rt.requests.at(-1), 'createjob/trans');
  const body = JSON.parse(rt.requests.at(-1).options.data);
  assert.equal(Array.from(body.input.reference).length, 999);
  assert.ok(body.input.reference.endsWith('简体中文'));
  assert.deepEqual(body.output, { format: 'pdf', mode: 2 });
});

test('Document quotes expire exactly after three hours and cannot submit a paid request', async () => {
  for (const [age, expires] of [[3 * 60 * 60 * 1000 - 1, false], [3 * 60 * 60 * 1000, true]]) {
    const rt = documentRuntime();
    await readyDocumentQuote(rt);
    rt.tick(age);
    const before = rt.requests.length;
    findButton(rt, '开始翻译').click();
    await settle();
    assert.equal(rt.requests.length, before + (expires ? 0 : 1));
    if (expires) {
      assert.ok(rt.api.panel.textContent.includes('3 小时'));
      assert.equal(findButton(rt, '开始翻译').disabled, true);
    } else assertDocumentRoute(rt.requests.at(-1), 'createjob/trans');
  }
});

test('Document task queries validate IDs and reject download links containing credentials or scripts', async () => {
  const rt = documentRuntime();
  for (const id of ['', '0', '-1', '1e3', '12.5', '9007199254740992']) {
    documentFields(rt).taskId.value = id;
    findButton(rt, '查询任务').click();
    await settle();
    assert.equal(rt.requests.length, 0);
    assert.ok(rt.api.panel.textContent.includes('有效的文档翻译任务编号'));
  }
  for (const url of ['javascript:alert(1)', 'https://user:pass@download.example.test/report.pdf']) {
    const rt = documentRuntime();
    documentFields(rt).taskId.value = '567890';
    findButton(rt, '查询任务').click();
    await settle();
    await answerDocument(rt.requests.at(-1), { status: 1, fileSrcUrl: url });
    assert.ok(descendants(rt.api.panel).some(node => node.className === 'status error'));
    assert.equal(descendants(rt.api.panel).find(node => node.tagName === 'A' && node.textContent === '下载译文').hidden, true);
  }
});

test('Document upload reports unreadable files before any API request', async () => {
  const rt = documentRuntime();
  chooseDocument(rt, { name: 'unreadable.txt', size: 10, async arrayBuffer() { throw new Error('read failed'); } });
  findButton(rt, '上传并获取报价').click();
  await settle();
  assert.equal(rt.requests.length, 0);
  assert.ok(rt.api.panel.textContent.includes('读取文档失败'));
  assert.equal(findButton(rt, '开始翻译').disabled, true);
});

test('Document quote and translation queries reject missing or null status without polling', async () => {
  for (const route of ['query/quote', 'query/trans']) {
    for (const data of [{}, { status: null }]) {
      const rt = documentRuntime();
      if (route === 'query/quote') await answerDocument(await uploadDocument(rt), { fileId: 'missing-status-file' });
      else {
        documentFields(rt).taskId.value = '678901';
        findButton(rt, '查询任务').click();
        await settle();
      }
      const request = rt.requests.at(-1);
      assertDocumentRoute(request, route);
      const count = rt.requests.length;
      await answerDocument(request, data);
      const feedback = descendants(rt.api.panel).find(node => node.className === 'status error');
      assert.ok(feedback);
      assert.match(feedback.textContent, /未知/);
      assert.equal(rt.timers.size, 0);
      assert.equal(rt.requests.length, count);
    }
  }
});

test('Every translate early return cancels active document requests and scheduled polling', async () => {
  for (const reason of ['empty', 'oversized', 'rate-limit']) {
    for (const stage of ['request', 'timer']) {
      const rt = runtime(DOCUMENT_CONFIG);
      if (reason === 'rate-limit') {
        rt.api.translate('prime the rate limit');
        respond(rt.requests.at(-1), { choices: [{ message: { content: '已翻译' } }] });
      }
      rt.api.showDocumentTranslation();
      documentFields(rt).taskId.value = '789012';
      findButton(rt, '查询任务').click();
      await settle();
      const pending = rt.requests.at(-1);
      assertDocumentRoute(pending, 'query/trans');
      let staleTimer;
      if (stage === 'timer') {
        await answerDocument(pending, { status: 0 });
        assert.equal(rt.timers.size, 1);
        staleTimer = [...rt.timers.values()][0];
      }
      const count = rt.requests.length;
      rt.api.translate(reason === 'empty' ? '' : reason === 'oversized' ? '汉'.repeat(7000) : 'too soon');
      if (stage === 'request') {
        assert.equal(pending.aborted, true);
        await answerDocument(pending, { status: 0 });
      } else {
        assert.equal(rt.timers.size, 0);
        staleTimer.callback(...staleTimer.args);
        await settle();
      }
      assert.equal(rt.timers.size, 0);
      assert.equal(rt.requests.length, count);
      assert.match(rt.api.panel.textContent, reason === 'empty' ? /请先选中/ : reason === 'oversized' ? /20000/ : /请求间隔太短/);
    }
  }
});

test('Changing document inputs or querying another task clears the previous download and result', async () => {
  for (const changed of ['file', 'from', 'to', 'transImage', 'task']) {
    const rt = documentRuntime();
    const fields = documentFields(rt);
    fields.taskId.value = '890123';
    findButton(rt, '查询任务').click();
    await settle();
    const completed = rt.requests.at(-1);
    const result = { status: 1, name: '旧译文唯一标记.txt', fileSrcUrl: 'https://download.example.test/previous.txt', charCount: 123, amount: 765 };
    await answerDocument(completed, result);
    const download = descendants(rt.api.panel).find(node => node.tagName === 'A' && node.textContent === '下载译文');
    assert.equal(download.hidden, false);
    assert.ok(rt.api.panel.textContent.includes(result.name));
    assert.ok(rt.api.panel.textContent.includes('消费金额：¥7.65'));
    if (changed === 'task') {
      fields.taskId.value = '890124';
      findButton(rt, '查询任务').click();
      await settle();
      assertDocumentRoute(rt.requests.at(-1), 'query/trans');
      assert.deepEqual(JSON.parse(rt.requests.at(-1).options.data), { requestId: 890124 });
    } else {
      if (changed === 'file') fields.file.files = [sampleDocument('replacement.pdf')];
      else if (changed === 'transImage') fields.transImage.checked = true;
      else fields[changed].value = 'en';
      fields[changed].fire('change');
      assert.equal(download.href, '');
    }
    assert.equal(download.hidden, true);
    assert.equal(rt.api.panel.textContent.includes(result.name), false);
    assert.equal(rt.api.panel.textContent.includes('消费金额：¥7.65'), false);
    await answerDocument(completed, result);
    assert.equal(download.hidden, true);
    assert.equal(rt.api.panel.textContent.includes(result.name), false);
  }
});

// 把面板的行内样式换算成视口内的实际矩形，用于断言不溢出。
function panelBox(rt, viewportWidth = 1280, viewportHeight = 720) {
  const style = rt.api.panel.style;
  const height = Math.min(rt.api.panel.getBoundingClientRect().height, Number.parseInt(style.maxHeight, 10) || Infinity);
  const width = rt.api.panel.getBoundingClientRect().width;
  const top = style.top && style.top !== 'auto' ? Number.parseInt(style.top, 10) : viewportHeight - Number.parseInt(style.bottom, 10) - height;
  const left = Number.parseInt(style.left, 10);
  return { top, left, width, height, bottom: top + height, right: left + width };
}
function assertInsideViewport(rt, label) {
  const box = panelBox(rt);
  assert.ok(box.top >= 0, `${label}: top ${box.top} must not be negative`);
  assert.ok(box.bottom <= 720, `${label}: bottom ${box.bottom} must stay inside 720`);
  assert.ok(box.left >= 0, `${label}: left ${box.left} must not be negative`);
  assert.ok(box.right <= 1280, `${label}: right ${box.right} must stay inside 1280`);
  return box;
}

test('Translation panel opens beside the pointer and stays inside the viewport', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 300, clientY: 200, shiftKey: false });
  rt.api.translate('hello');
  assert.equal(rt.api.panel.getAttribute('data-anchor'), 'pointer');
  assert.equal(rt.api.panel.style.left, '314px');
  assert.equal(rt.api.panel.style.top, '214px');
  assert.equal(rt.api.panel.style.right, 'auto');
  assert.equal(rt.api.panel.style.bottom, 'auto');

  rt.tick(1200);
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 1270, clientY: 710, shiftKey: false });
  rt.api.translate('hello');
  assertInsideViewport(rt, 'pointer near the bottom-right corner');
});

test('Settings and document panels stay anchored in the corner', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 300, clientY: 200, shiftKey: false });
  rt.api.showSettings();
  assert.equal(rt.api.panel.getAttribute('data-anchor'), null);
  for (const property of ['left', 'top', 'right', 'bottom', 'maxHeight']) {
    assert.equal(rt.api.panel.style[property], '', `${property} must be cleared so the corner CSS rule applies`);
  }
});

test('Panel falls back to the selection rect when no pointer position is known', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.api.translate('hello');
  assert.equal(rt.api.panel.getAttribute('data-anchor'), 'pointer');
  assert.equal(rt.api.panel.style.left, '514px');
  assert.equal(rt.api.panel.style.top, '414px');
});

test('Panel keeps its anchor while the pointer moves or the page scrolls', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 300, clientY: 200, shiftKey: false });
  rt.api.translate('hello');
  rt.document.fire('mousemove', { clientX: 900, clientY: 600 });
  rt.document.fire('scroll');
  respond(rt.requests[0], { choices: [{ message: { content: '你好' } }] });
  assert.equal(rt.api.panel.style.left, '314px');
  assert.equal(rt.api.panel.style.top, '214px');
});

test('Selection near the bottom anchors the panel bottom and cannot overflow as content grows', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 400, clientY: 700, shiftKey: false });
  rt.api.translate('hello');
  // 指针在 700，下方只剩 6px，必须翻到指针上方并用 bottom 钉住底边。
  assert.equal(rt.api.panel.style.bottom, '34px');
  assert.equal(rt.api.panel.style.top, 'auto');
  assertInsideViewport(rt, 'pointer near the bottom before the result');

  respond(rt.requests[0], { choices: [{ message: { content: '长译文\n'.repeat(40) } }] });
  // 内容变高后底边仍是同一条线，只向上扩张。
  assert.equal(rt.api.panel.style.bottom, '34px');
  const box = assertInsideViewport(rt, 'pointer near the bottom after the result');
  assert.equal(box.bottom, 686);
});

test('A panel taller than the viewport stays scrollable inside it', () => {
  const rt = runtime(DEFAULT_CONFIG);
  rt.select('hello');
  rt.document.fire('contextmenu', { path: [rt.document.body], clientX: 100, clientY: 360, shiftKey: false });
  rt.api.translate('hello');
  respond(rt.requests[0], { choices: [{ message: { content: '超长译文。'.repeat(400) } }] });
  const capped = Number.parseInt(rt.api.panel.style.maxHeight, 10);
  assert.ok(capped > 0 && capped <= 720, `maxHeight ${capped} must be a positive value inside the viewport`);
  assertInsideViewport(rt, 'panel taller than the viewport');
});

async function run() {
  const passed = [];
  const failures = [];
  for (const { name, callback } of tests) {
    try {
      await callback();
      passed.push(name);
    } catch (error) {
      failures.push({ name, error: error.stack || String(error) });
    }
  }
  console.log(JSON.stringify({ passed: passed.length, failed: failures.length, tests: passed, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
