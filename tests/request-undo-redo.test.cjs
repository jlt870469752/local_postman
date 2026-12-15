const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const row = (key, value, extra = {}) => ({ key, value, enabled: true, description: '', ...extra });
const request = id => ({
  id, name: id, method: 'POST', url: `https://example.test/${id}?q=one`,
  params: [row('q', 'one', { description: 'query description', imported: 'retained' }), row('hidden', 'keep', { enabled: false, description: 'disabled description' })],
  headers: [row('X-Test', 'original', { description: 'header description', imported: 'retained' })],
  body: '{}', bodyType: 'raw', rawFormat: 'JSON',
});

async function harness() {
  const errors = [], saves = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async (command, args = {}) => {
    if (command === 'load_workspace') return {
      collections: [{ id: 'c', name: 'APIs', folders: [], items: [request('A'), request('B')] }],
      activeEnvironmentId: 'e', environments: [{ id: 'e', name: 'Local', values: { baseUrl: 'https://api.test', token: 'example-token' } }], history: [],
      editorSession: { openRequestTabs: ['A', 'B'], selectedRequestTab: 'A' },
    };
    if (command === 'save_workspace') { saves.push(JSON.parse(JSON.stringify(args.workspace))); return; }
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '')
    + '\nwindow.undoTest={snapshot:()=>JSON.parse(JSON.stringify(state)),setShortcuts:enabled=>{appSettings.shortcuts.enabled=enabled},rebind:bind};');
  await flush();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { assert.ok($(selector), 'Missing ' + selector); $(selector).click(); };
  const key = (node, key = 'z', options = {}) => {
    assert.ok(node, 'Missing keyboard target'); node.focus();
    const event = new w.KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true, ...options });
    node.dispatchEvent(event); return event;
  };
  const edit = (selector, value, options = {}) => {
    const node = $(selector); assert.ok(node, 'Missing ' + selector); node.focus();
    if (options.selection) node.setSelectionRange(...options.selection);
    node.dispatchEvent(new w.InputEvent('beforeinput', { inputType: 'insertFromPaste', data: value, bubbles: true, cancelable: true }));
    node.value = value; node.setSelectionRange(value.length, value.length);
    node.dispatchEvent(new w.InputEvent('input', { inputType: 'insertFromPaste', data: value, bubbles: true }));
    return node;
  };
  const undo = (selector = '#url', options = {}) => { const event = key($(selector), 'z', options); assert.equal(event.defaultPrevented, true, 'Request undo must be handled'); };
  const redo = (selector = '#url', options = {}) => undo(selector, { shiftKey: true, ...options });
  const stored = (id = 'A') => w.undoTest.snapshot().collections[0].items.find(item => item.id === id);
  return { w, $, click, key, edit, undo, redo, stored, saves,
    async close() { await flush(); assert.deepEqual(errors, [], 'Undo/redo must not throw UI errors'); w.close(); } };
}

test('URL undo and redo survive change rerenders and restore query metadata, disabled rows and selection', async () => {
  const h = await harness();
  try {
    const original = h.$('#url').value;
    h.edit('#url', 'https://next.test/path?q=two&tag=three', { selection: [8, 20] });
    h.$('#url').dispatchEvent(new h.w.Event('change', { bubbles: true }));
    assert.equal(h.$('[data-param-value="0"]').value, 'two');
    h.undo();
    assert.equal(h.$('#url').value, original);
    assert.equal(h.$('[data-param-value="0"]').value, 'one');
    assert.equal(h.$('[data-param-enabled="1"]').checked, false);
    assert.equal(h.stored().params[0].imported, 'retained');
    assert.equal(h.stored().params[1].description, 'disabled description');
    assert.equal(h.$('#url').selectionStart, 8);
    assert.equal(h.$('#url').selectionEnd, 20);
    h.redo();
    assert.equal(h.$('#url').value, 'https://next.test/path?q=two&tag=three');
    assert.equal(h.$('[data-param-key="1"]').value, 'tag');
    assert.equal(h.stored().params.find(param => param.key === 'hidden').enabled, false);
  } finally { await h.close(); }
});

test('Parameter value, description, checkbox and row deletion undo together with their URL changes', async () => {
  const h = await harness();
  try {
    h.edit('[data-param-value="0"]', 'two');
    assert.match(h.$('#url').value, /q=two/);
    h.edit('[data-param-description="0"]', 'changed description');
    h.undo('[data-param-description="0"]');
    assert.equal(h.$('[data-param-description="0"]').value, 'query description');
    assert.equal(h.$('[data-param-value="0"]').value, 'two');
    h.undo('[data-param-value="0"]');
    assert.match(h.$('#url').value, /q=one/);
    h.redo('[data-param-value="0"]');
    assert.match(h.$('#url').value, /q=two/);
    h.click('[data-param-enabled="0"]');
    assert.doesNotMatch(h.$('#url').value, /[?&]q=/);
    h.undo('[data-param-value="0"]');
    assert.equal(h.$('[data-param-enabled="0"]').checked, true);
    assert.match(h.$('#url').value, /q=two/);
    h.click('[data-delete-param="0"]');
    assert.doesNotMatch(h.$('#url').value, /[?&]q=/);
    h.undo();
    assert.equal(h.$('[data-param-key="0"]').value, 'q');
    assert.equal(h.$('[data-param-value="0"]').value, 'two');
    assert.match(h.$('#url').value, /q=two/);
  } finally { await h.close(); }
});

test('Workspace undo restores parameter checkbox changes and closes a newly created request tab', async () => {
  const h = await harness();
  try {
    h.click('[data-param-enabled="0"]');
    await flush();
    h.key(h.w.document.body);
    assert.equal(h.$('[data-param-enabled="0"]').checked, true);
    assert.match(h.$('#url').value, /q=one/);
    h.click('#newTab');
    await flush();
    assert.equal(h.$('#requestTabStrip').querySelectorAll('[data-select-tab]').length, 3);
    h.key(h.$('#requestCanvas'));
    assert.equal(h.$('#requestTabStrip').querySelectorAll('[data-select-tab]').length, 2);
  } finally { await h.close(); }
});

test('Header name completion and header value edits remain reversible after editor rebinding', async () => {
  const h = await harness();
  try {
    h.click('[data-builder="Headers"]');
    h.edit('[data-header-key="0"]', 'Auth');
    assert.ok(h.$('[data-header-suggestion="Authorization"]'));
    const suggestion = h.$('[data-header-suggestion="Authorization"]');
    suggestion.dispatchEvent(new h.w.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    assert.equal(h.$('[data-header-key="0"]').value, 'Authorization');
    h.undo('[data-header-key="0"]');
    assert.equal(h.$('[data-header-key="0"]').value, 'Auth');
    h.redo('[data-header-key="0"]');
    assert.equal(h.$('[data-header-key="0"]').value, 'Authorization');
    h.edit('[data-header-value="0"]', 'Bearer example');
    h.w.undoTest.rebind(); h.w.undoTest.rebind();
    h.undo('[data-header-value="0"]', { metaKey: false, ctrlKey: true });
    assert.equal(h.$('[data-header-value="0"]').value, 'original');
    assert.equal(h.$('[data-header-key="0"]').value, 'Authorization');
    assert.equal(h.stored().headers[0].imported, 'retained');
    h.redo('[data-header-value="0"]', { metaKey: false, ctrlKey: true });
    assert.equal(h.$('[data-header-value="0"]').value, 'Bearer example');
  } finally { await h.close(); }
});

test('Completing an environment variable can undo back to the unfinished braces and redo the completion', async () => {
  const h = await harness();
  try {
    h.edit('#url', '{{ba');
    assert.ok(h.$('[data-variable-suggestion="baseUrl"]'));
    h.key(h.$('#url'), 'Enter', { metaKey: false });
    assert.equal(h.$('#url').value, '{{baseUrl}}');
    h.undo();
    assert.equal(h.$('#url').value, '{{ba');
    h.redo();
    assert.equal(h.$('#url').value, '{{baseUrl}}');
    assert.ok(h.$('.url-variable .variable-token.resolved'));
  } finally { await h.close(); }
});

test('Request tabs own independent history and a new edit after undo clears only that request redo branch', async () => {
  const h = await harness();
  try {
    h.edit('#url', 'https://example.test/A-edited');
    h.click('[data-select-tab="B"]');
    h.edit('#url', 'https://example.test/B-edited'); h.undo();
    assert.equal(h.$('#url').value, 'https://example.test/B?q=one');
    assert.equal(h.stored('A').url, 'https://example.test/A-edited');
    h.click('[data-select-tab="A"]'); h.undo();
    assert.equal(h.$('#url').value, 'https://example.test/A?q=one');
    h.edit('#url', 'https://example.test/A-branch'); h.redo();
    assert.equal(h.$('#url').value, 'https://example.test/A-branch');
    h.click('[data-select-tab="B"]'); h.redo();
    assert.equal(h.$('#url').value, 'https://example.test/B-edited');
  } finally { await h.close(); }
});

test('Bulk parameter and header edits retain undo history when returning to the key-value editor', async () => {
  const h = await harness();
  try {
    h.click('[data-bulk="param"]');
    h.edit('[data-bulk-input="param"]', 'q:bulk\n//hidden:keep');
    h.click('[data-bulk="param"]');
    assert.equal(h.$('[data-param-value="0"]').value, 'bulk');
    h.undo('[data-param-value="0"]');
    assert.equal(h.stored().params[0].value, 'one');
    assert.equal(h.stored().params[0].description, 'query description');
    h.click('[data-builder="Headers"]'); h.click('[data-bulk="header"]');
    h.edit('[data-bulk-input="header"]', 'X-Test:bulk-header');
    h.click('[data-bulk="header"]');
    h.undo('[data-header-value="0"]');
    assert.equal(h.stored().headers[0].value, 'original');
    assert.equal(h.stored().headers[0].description, 'header description');
  } finally { await h.close(); }
});

test('Undo remains an editing shortcut when app shortcuts are off and respects IME and unrelated inputs', async () => {
  const h = await harness();
  try {
    h.edit('#url', 'https://edited.test');
    assert.equal(h.key(h.$('#url'), 'z', { isComposing: true }).defaultPrevented, false);
    assert.equal(h.$('#url').value, 'https://edited.test');
    h.w.undoTest.setShortcuts(false); h.undo();
    assert.equal(h.$('#url').value, 'https://example.test/A?q=one');
    h.redo(); assert.equal(h.$('#url').value, 'https://edited.test');
    assert.equal(h.key(h.$('#sidebarFilter')).defaultPrevented, false, 'Sidebar search retains its native input undo');
    assert.equal(h.key(h.$('#url'), 'z', { altKey: true }).defaultPrevented, false);
  } finally { await h.close(); }
});
