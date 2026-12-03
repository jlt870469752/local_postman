const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

async function harness({ exportResponse = () => null } = {}) {
  const vc = new VirtualConsole(), errors = [];
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async (command, args) => {
    if (command === 'load_workspace') return { collections: [{ id: 'c', name: 'APIs', folders: [], items: [{ id: 'r', name: 'Request', method: 'GET', url: 'https://example.test', headers: [], params: [], body: '', bodyType: 'none' }] }], environments: [], history: [] };
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'save_workspace') return;
    if (command === 'send_request') return { ok: true, status: 200, time_ms: 1, body: '{"name":"LocalPostman","items":[1,true]}', headers: { 'content-type': 'application/json' }, size: 43 };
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
    h.click('#saveResponse'); h.click('#saveResponse');
    assert.equal(calls.length, 1, 'Only one system save dialog opens');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { body: '{"name":"LocalPostman","items":[1,true]}', contentType: 'application/json' });
    assert.equal(h.w.document.querySelector('#saveResponse').disabled, true);
    resolveSave('/chosen/响应.json'); await flush();
    assert.equal(h.w.document.querySelector('.notice').textContent, '/chosen/响应.json');
    assert.equal(h.w.document.querySelector('#saveResponse').disabled, false);
    assert.deepEqual(h.errors, []);
  } finally { resolveSave?.(null); await flush(); h.close(); }
});

test('Canceling response save is silent and a write failure leaves the response available for retry', async () => {
  let fail = false;
  const h = await harness({ exportResponse: () => { if (fail) throw Error('Disk is read-only'); return null; } });
  try {
    h.click('#send'); await flush(); h.click('#saveResponse'); await flush();
    assert.equal(h.w.document.querySelector('.notice'), null);
    assert.equal(h.w.document.querySelector('#saveResponse').disabled, false);
    fail = true; h.click('#saveResponse'); await flush();
    assert.match(h.w.document.querySelector('.notice').textContent, /Disk is read-only/);
    assert.equal(h.w.document.querySelector('#saveResponse').disabled, false);
    assert.match(h.w.document.querySelector('.response-code').textContent, /LocalPostman/);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
