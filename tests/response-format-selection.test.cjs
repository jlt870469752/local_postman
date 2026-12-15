const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

async function harness({ exportResponse = () => null, sendResponse = () => ({ ok: true, status: 200, time_ms: 1, body: '{"name":"LocalPostman","items":[1,true]}', headers: { 'content-type': 'application/json' }, size: 43 }) } = {}) {
  const vc = new VirtualConsole(), errors = [];
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async (command, args) => {
    if (command === 'load_workspace') return { collections: [{ id: 'c', name: 'APIs', folders: [], items: [{ id: 'r', name: 'Request', method: 'GET', url: 'https://example.test', headers: [], params: [], body: '', bodyType: 'none' }] }], environments: [], history: [] };
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'save_workspace') return;
    if (command === 'send_request') return sendResponse(args);
    if (command === 'export_response') return exportResponse(args);
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  const source = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + source);
  await flush();
  return { w, errors, click: selector => w.document.querySelector(selector).click(), close: () => w.close() };
}

test('Pretty responses format JSON and Cmd/Ctrl+A selects only the response body', async () => {
  const h = await harness();
  try {
    h.click('#send'); await flush();
    const code = h.w.document.querySelector('[data-response-code]');
    assert.ok(code);
    assert.match(code.textContent, /\n  "name": "LocalPostman",/);
    assert.ok(code.querySelector('.json-key'));
    code.focus();
    for (const modifier of ['metaKey', 'ctrlKey']) {
      const event = new h.w.KeyboardEvent('keydown', { key: 'a', [modifier]: true, bubbles: true, cancelable: true });
      code.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      assert.equal(h.w.getSelection().toString(), code.textContent);
    }
    h.click('[data-response-view="Raw"]');
    const raw = h.w.document.querySelector('[data-response-code]');
    assert.equal(raw.textContent, '{"name":"LocalPostman","items":[1,true]}');
    assert.equal(raw.querySelector('.json-key'), null);
    await flush();
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('Saving a response preserves the original body and waits for the selected destination', async () => {
  const calls = [];
  let resolveSave;
  const h = await harness({ exportResponse: args => { calls.push(args); return new Promise(resolve => resolveSave = resolve); } });
  try {
    h.click('#send'); await flush();
    h.click('#sendMenuButton'); h.click('#downloadResponse'); h.click('#downloadResponse');
    assert.equal(calls.length, 1, 'Only one system save dialog opens');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { body: '{"name":"LocalPostman","items":[1,true]}', contentType: 'application/json' });
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, true);
    resolveSave('/chosen/响应.json'); await flush();
    assert.equal(h.w.document.querySelector('.notice').textContent, '/chosen/响应.json');
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, false);
    assert.deepEqual(h.errors, []);
  } finally { resolveSave?.(null); await flush(); h.close(); }
});

test('Canceling response save is silent and a write failure leaves the response available for retry', async () => {
  let fail = false;
  const h = await harness({ exportResponse: () => { if (fail) throw Error('Disk is read-only'); return null; } });
  try {
    h.click('#send'); await flush(); h.click('#sendMenuButton'); h.click('#downloadResponse'); await flush();
    assert.equal(h.w.document.querySelector('.notice'), null);
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, false);
    fail = true; h.click('#sendMenuButton'); h.click('#downloadResponse'); await flush();
    assert.match(h.w.document.querySelector('.notice').textContent, /Disk is read-only/);
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, false);
    assert.match(h.w.document.querySelector('.response-code').textContent, /LocalPostman/);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test('Send options exposes download without sending and closes with Escape or outside click', async () => {
  let sendCalls = 0;
  const h = await harness({ sendResponse: () => { sendCalls++; return { ok: true, status: 200, body: 'done', headers: {} }; } });
  try {
    assert.equal(h.w.document.querySelector('#saveResponse'), null);
    const toggle = h.w.document.querySelector('#sendMenuButton');
    assert.equal(h.w.document.querySelector('#sendOptionsMenu').hidden, true);
    h.click('#sendMenuButton');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, true);
    assert.equal(sendCalls, 0);
    toggle.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(h.w.document.querySelector('#sendOptionsMenu').hidden, true);
    assert.equal(h.w.document.activeElement, toggle);
    h.click('#sendMenuButton'); h.click('.response-pane');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    h.click('#send'); await flush();
    h.w.document.querySelector('#sendMenuButton').dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    assert.equal(h.w.document.activeElement.id, 'downloadResponse');
    assert.equal(sendCalls, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('Sending disables and closes Send options, then restores the download action', async () => {
  let resolveSend;
  const h = await harness({ sendResponse: () => new Promise(resolve => resolveSend = resolve) });
  try {
    h.click('#sendMenuButton'); h.click('#send'); await flush();
    assert.equal(h.w.document.querySelector('#sendMenuButton').disabled, true);
    assert.equal(h.w.document.querySelector('#sendOptionsMenu').hidden, true);
    assert.equal(h.w.document.querySelector('#send').textContent, 'Cancel');
    resolveSend({ ok: true, status: 200, body: 'done', headers: {} }); await flush();
    assert.equal(h.w.document.querySelector('#sendMenuButton').disabled, false);
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, false);
    assert.deepEqual(h.errors, []);
  } finally { resolveSend?.({ body: '' }); await flush(); h.close(); }
});

test('An open response save keeps its response and cannot open another dialog after tab changes', async () => {
  const calls = []; let resolveSave, sendCount = 0;
  const h = await harness({
    sendResponse: () => ({ ok: true, status: 200, body: ++sendCount === 1 ? 'first raw response' : 'second raw response', headers: { 'Content-Type': 'text/plain' } }),
    exportResponse: args => { calls.push(args); return new Promise(resolve => resolveSave = resolve); }
  });
  try {
    h.click('#send'); await flush(); h.click('#sendMenuButton'); h.click('#downloadResponse');
    h.click('#newTab');
    const input = h.w.document.querySelector('#url'); input.value = 'https://example.test/second';
    input.dispatchEvent(new h.w.Event('input', { bubbles: true }));
    h.click('#send'); await flush(); h.click('#sendMenuButton'); h.click('#downloadResponse');
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { body: 'first raw response', contentType: 'text/plain' });
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, true);
    resolveSave(null); await flush();
    assert.equal(h.w.document.querySelector('#downloadResponse').disabled, false);
    h.click('#downloadResponse');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body, 'second raw response');
    assert.deepEqual(h.errors, []);
  } finally { resolveSave?.(null); await flush(); h.close(); }
});
