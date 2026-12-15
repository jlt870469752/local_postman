const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

async function harness({ sendResponse, language = 'en' } = {}) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  const items = ['one', 'two'].map((name, i) => ({ id: 'r' + (i + 1), name, method: 'GET', url: 'https://example.test/' + name, headers: [], params: [], body: '' }));
  w.testInvoke = async (command, args = {}) => {
    if (command === 'load_workspace') return {
      collections: [{ id: 'c', name: 'APIs', folders: [], items }], environments: [], history: [],
      editorSession: { openRequestTabs: ['r1', 'r2'], selectedRequestTab: 'r1' },
    };
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'save_workspace') return;
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'send_request') return sendResponse(args.request);
    throw Error('Unexpected invoke: ' + command);
  };
  const languageModule = fs.readFileSync(path.join(root, 'src/i18n.js'), 'utf8').replace(/^export /gm, '');
  w.eval('(()=>{' + languageModule + '\nObject.assign(window,{setLanguage,translateUi,observeUi});})();');
  w.setLanguage(language);
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  const source = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + source);
  await settle();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { const target = $(selector); assert.ok(target, 'Missing ' + selector); target.click(); };
  const fill = (selector, value) => { $(selector).value = value; $(selector).dispatchEvent(new w.Event('input', { bubbles: true })); };
  const rows = () => [...w.document.querySelectorAll('.response-cookies tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
  return { w, $, click, fill, rows, async send() { click('#send'); await settle(); },
    async close() { await settle(); assert.deepEqual(errors, [], 'Response controls must not throw'); w.close(); } };
}

test('Cookies precedes Headers and preserves duplicate names, Expires commas and values containing equals', async () => {
  const h = await harness({ sendResponse: () => ({
    ok: true, status: 201, time_ms: 125, size: 32, body: '{"ok":true}', headers: { 'content-type': 'application/json' },
    set_cookie_headers: [
      'session=first=token; Domain=example.test; Path=/; Expires=Wed, 21 Oct 2037 07:28:00 GMT; HttpOnly; Secure; SameSite=Lax',
      'session=second; Domain=example.test; Path=/admin; SameSite=Strict',
    ],
  }) });
  try {
    await h.send();
    const tabs = [...h.w.document.querySelectorAll('[data-response-view]')].map(tab => tab.dataset.responseView);
    assert.ok(tabs.includes('Cookies'));
    assert.equal(tabs.indexOf('Cookies') + 1, tabs.indexOf('Headers'));
    const summary = h.$('.response-toolbar .response-summary');
    assert.ok(summary, 'Response metadata belongs to the right-hand summary');
    assert.match(summary.textContent, /201/);
    assert.match(summary.textContent, /125\s*ms/);
    assert.match(summary.textContent, /32\s*B/);
    assert.doesNotMatch(h.$('.response-tabs').textContent, /32\s*B/);
    h.click('[data-response-view="Cookies"]');
    const rows = h.rows();
    assert.equal(rows.length, 2, 'Distinct Set-Cookie fields must not be collapsed by name');
    assert.deepEqual(rows[0].slice(0, 5), ['session', 'first=token', 'example.test', '/', 'Wed, 21 Oct 2037 07:28:00 GMT']);
    assert.deepEqual(rows[1].slice(0, 4), ['session', 'second', 'example.test', '/admin']);
    assert.match(rows[0].join(' '), /Lax/);
    assert.match(rows[1].join(' '), /Strict/);
    assert.ok(h.$('[data-response-view="Cookies"]').classList.contains('active'));
  } finally { await h.close(); }
});

test('Cookie defaults use the actual response URL even when the request address changes after sending', async () => {
  const h = await harness({ sendResponse: () => ({ ok: true, status: 200, body: 'ok', headers: {}, response_url: 'https://redirected.test/api/users/profile', set_cookie_headers: ['token=value'] }) });
  try {
    await h.send(); h.fill('#url', 'https://edited.test/somewhere/else'); h.click('[data-response-view="Cookies"]');
    assert.equal(h.rows()[0][2], 'redirected.test');
    assert.equal(h.rows()[0][3], '/api/users');
  } finally { await h.close(); }
});

test('Cookie tab shows a useful empty state when the response has no Set-Cookie fields', async () => {
  const h = await harness({ sendResponse: () => ({ ok: true, status: 204, time_ms: 0, size: 0, body: '', headers: {}, set_cookie_headers: [] }) });
  try {
    await h.send(); h.click('[data-response-view="Cookies"]');
    assert.equal(h.rows().length, 0);
    assert.match(h.$('.response-cookies-empty').textContent, /cookie/i);
    assert.match(h.$('.response-toolbar .response-summary').textContent, /204/);
    assert.match(h.$('.response-toolbar .response-summary').textContent, /0\s*ms/);
    assert.match(h.$('.response-toolbar .response-summary').textContent, /0\s*B/);
  } finally { await h.close(); }
});

test('Older response headers can carry several cookies without splitting the Expires date', async () => {
  const h = await harness({ sendResponse: () => ({
    ok: true, status: 200, time_ms: 1, body: 'ok', headers: {
      'Set-Cookie': 'first=one; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/, second=two; Path=/admin',
    },
  }) });
  try {
    await h.send(); h.click('[data-response-view="Cookies"]');
    const rows = h.rows(); assert.equal(rows.length, 2);
    assert.equal(rows[0][0], 'first'); assert.equal(rows[0][4], 'Wed, 21 Oct 2037 07:28:00 GMT');
    assert.equal(rows[1][0], 'second'); assert.equal(rows[1][3], '/admin');
  } finally { await h.close(); }
});

test('Cookie data and response sizes remain attached to the request when switching tabs', async () => {
  const h = await harness({ sendResponse: request => request.url.endsWith('/one')
    ? { ok: true, status: 200, time_ms: 3, size: 0, body: 'body with explicit zero size', headers: {}, set_cookie_headers: ['one=first; Path=/'] }
    : { ok: true, status: 202, time_ms: 9, body: '汉字', headers: {}, set_cookie_headers: ['two=second; Path=/'] } });
  try {
    await h.send(); h.click('[data-response-view="Cookies"]');
    assert.equal(h.rows()[0][0], 'one');
    assert.match(h.$('.response-summary').textContent, /0\s*B/);
    h.click('[data-select-tab="r2"]');
    assert.equal(h.$('.response-cookies'), null, 'A request without a response must not borrow another tab’s cookies');
    await h.send();
    assert.equal(h.rows()[0][0], 'two');
    assert.match(h.$('.response-summary').textContent, /6\s*B/, 'Missing native size falls back to UTF-8 body bytes');
    h.click('[data-select-tab="r1"]');
    assert.equal(h.rows()[0][0], 'one');
    assert.match(h.$('.response-summary').textContent, /0\s*B/, 'A valid zero body size is preserved');
    assert.match(h.$('.response-summary').textContent, /3\s*ms/);
  } finally { await h.close(); }
});

test('Chinese interface leaves cookie names, values, domains and attributes verbatim and escapes markup', async () => {
  const h = await harness({ language: 'zh-CN', sendResponse: () => ({
    ok: true, status: 200, time_ms: 1, body: '', headers: {}, set_cookie_headers: [
      'Settings=Send; Domain=History; Path=/Save; SameSite=Strict',
      'markup=<img src=x onerror=alert(1)>; Path=/',
    ],
  }) });
  try {
    await h.send(); h.click('[data-response-view="Cookies"]'); await settle();
    const rows = h.rows();
    assert.deepEqual(rows[0].slice(0, 4), ['Settings', 'Send', 'History', '/Save']);
    assert.match(rows[0].join(' '), /Strict/);
    assert.equal(rows[1][1], '<img src=x onerror=alert(1)>');
    assert.equal(h.$('.response-cookies img'), null);
    h.w.setLanguage('en'); h.w.setLanguage('zh-CN'); await settle();
    assert.deepEqual(h.rows(), rows, 'Language changes cannot translate HTTP cookie data');
  } finally { await h.close(); }
});
