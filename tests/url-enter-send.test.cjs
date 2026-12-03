const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const fixture = () => ({
  collections: [{ id: 'c', name: 'APIs', folders: [], items: [{ id: 'r', name: 'Request', method: 'POST', url: 'https://example.test/original', headers: [{ key: 'X-Test', value: 'original', enabled: true }], params: [], bodyType: 'raw', rawFormat: 'JSON', body: '{}' }] }],
  activeEnvironmentId: 'e', environments: [{ id: 'e', name: 'Local', values: { baseUrl: 'https://api.test' } }], history: [],
});
async function harness() {
  const errors = [], requests = [], pending = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async (command, args) => {
    if (command === 'load_workspace') return structuredClone(fixture());
    if (command === 'save_workspace') return;
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'send_request') { requests.push(structuredClone(args.request)); return new Promise(resolve => pending.push(resolve)); }
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '') + '\nwindow.testRebind=bind;');
  await flush();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { assert.ok($(selector), selector); $(selector).click(); };
  const fill = (selector, value, caret = value.length) => { const input = $(selector); assert.ok(input, selector); input.value = value; input.setSelectionRange(caret, caret); input.dispatchEvent(new w.Event('input', { bubbles: true })); return input; };
  const key = (input, options = {}) => { const event = new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }); input.dispatchEvent(event); return event; };
  const complete = async index => { pending[index]({ ok: true, status: 200, time_ms: 1, body: '{}', headers: {}, size: 2 }); await flush(); };
  const dispose = async () => { for (const resolve of pending) resolve({ ok: true, status: 200, time_ms: 1, body: '{}', headers: {}, size: 2 }); await flush(); assert.deepEqual(errors, [], 'UI handlers must not throw'); w.close(); };
  return { w, $, click, fill, key, requests, complete, dispose };
}

test('Enter in the URL field sends the current URL, query, headers and body', async () => {
  const h = await harness();
  try {
    h.click('[data-builder="Headers"]'); h.fill('[data-header-value="0"]', 'latest-header');
    h.click('[data-builder="Body"]'); h.fill('#body', '{"latest":true}');
    const input = h.fill('#url', 'https://example.test/latest?tag=one&tag=two'); input.focus();
    assert.equal(h.key(input).defaultPrevented, true);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].url, 'https://example.test/latest?tag=one&tag=two');
    assert.equal(h.requests[0].body, '{"latest":true}');
    assert.ok(h.requests[0].headers.some(([name, value]) => name === 'X-Test' && value === 'latest-header'));
  } finally { await h.dispose(); }
});

test('Pending requests and held Enter do not send duplicates', async () => {
  const h = await harness();
  try {
    const input = h.$('#url'); input.focus(); h.key(input); h.key(input); h.key(input, { repeat: true });
    assert.equal(h.requests.length, 1); assert.equal(h.$('#send').disabled, false); assert.equal(h.$('#send').textContent, 'Cancel');
    await h.complete(0); h.key(h.$('#url'), { repeat: true }); assert.equal(h.requests.length, 1);
    h.key(h.$('#url')); assert.equal(h.requests.length, 2);
  } finally { await h.dispose(); }
});

test('IME confirmation, blank URLs and modified plain Enter do not trigger URL sending', async () => {
  const h = await harness();
  try {
    const input = h.$('#url'); input.focus();
    assert.equal(h.key(input, { isComposing: true }).defaultPrevented, false);
    assert.equal(h.key(input, { keyCode: 229 }).defaultPrevented, false);
    assert.equal(h.key(input, { shiftKey: true }).defaultPrevented, false);
    assert.equal(h.key(input, { altKey: true }).defaultPrevented, false);
    h.fill('#url', '   '); h.key(input);
    assert.equal(h.requests.length, 0);
  } finally { await h.dispose(); }
});

test('Enter confirms an active variable suggestion before a subsequent Enter sends', async () => {
  const h = await harness();
  try {
    const input = h.fill('#url', '{{ba'); input.focus();
    assert.ok(h.$('.variable-suggestions')); assert.equal(h.key(input).defaultPrevented, true);
    assert.equal(input.value, '{{baseUrl}}'); assert.equal(h.requests.length, 0);
    assert.equal(h.$('.variable-suggestions'), null);
    h.key(input); assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, 'https://api.test');
  } finally { await h.dispose(); }
});

test('Plain Enter in other request fields does not send and existing Cmd/Ctrl+Enter still sends', async () => {
  const h = await harness();
  try {
    h.click('[data-builder="Headers"]'); h.key(h.$('[data-header-value="0"]'));
    h.click('[data-builder="Body"]'); h.key(h.$('#body')); h.key(h.$('#requestName'));
    assert.equal(h.requests.length, 0);
    h.key(h.$('#url'), { metaKey: true }); assert.equal(h.requests.length, 1);
    await h.complete(0); h.key(h.$('#url'), { ctrlKey: true }); assert.equal(h.requests.length, 2);
  } finally { await h.dispose(); }
});

test('Repeated request-editor bindings keep one URL Enter handler', async () => {
  const h = await harness();
  try {
    h.w.testRebind(); h.w.testRebind();
    const input = h.fill('#url', 'https://example.test/rebound?query=latest'); input.focus(); h.key(input);
    assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, 'https://example.test/rebound?query=latest');
  } finally { await h.dispose(); }
});
