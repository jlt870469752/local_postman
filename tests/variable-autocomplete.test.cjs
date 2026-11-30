const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const fixture = () => ({
  collections: [{ id: 'c', name: 'APIs', variables: [{ key: 'collectionHost', value: 'https://collection.test' }], folders: [{ id: 'f', name: 'Folder', parentId: null, variables: [{ key: 'folderHost', value: 'https://folder.test' }] }], items: [{ id: 'r', name: 'Request', method: 'POST', url: '', folderId: 'f', headers: [], params: [], bodyType: 'raw', body: '{}', variables: [{ key: 'requestHost', value: 'https://request.test' }] }] }],
  activeEnvironmentId: 'env', environments: [{ id: 'env', name: 'Local', values: { baseUrl: 'https://api.test', token: 'example-token' }, currentValues: { baseUrl: 'https://current.test' } }, { id: 'other', name: 'Other', values: { inactiveVariable: 'not available' } }], history: [],
});
async function harness() {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async command => { if (command === 'load_workspace') return structuredClone(fixture()); if (command === 'save_workspace') return; if (command === 'git_status') return 'main'; if (command === 'mock_status' || command === 'service_status') return []; throw Error(command); };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '') + '\nwindow.testPreferences=enabled=>{appSettings.general.variableAutocomplete=enabled;applyAppPreferences()};');
  await flush();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { assert.ok($(selector), selector); $(selector).click(); };
  const fill = (selector, value, caret = value.length) => { const input = $(selector); input.value = value; input.setSelectionRange(caret, caret); input.dispatchEvent(new w.Event('input', { bubbles: true })); return input; };
  const key = (input, key) => { const event = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); input.dispatchEvent(event); return event; };
  const names = () => [...w.document.querySelectorAll('[data-variable-suggestion]')].map(button => button.dataset.variableSuggestion);
  const dispose = async () => { await flush(); assert.deepEqual(errors, []); w.close(); };
  return { w, $, click, fill, key, names, dispose };
}

test('An unfinished variable stays editable and opens suggestions from available variable scopes', async () => {
  const h = await harness();
  try {
    const input = h.fill('#url', '{{');
    assert.deepEqual(h.names(), ['collectionHost', 'folderHost', 'baseUrl', 'token', 'requestHost']);
    assert.equal(input.hasAttribute('list'), false, 'A native datalist must not replace the complete URL');
    assert.equal(input.classList.contains('has-variables'), false, 'Incomplete braces remain normal editable text');
    assert.equal(h.$('.url-variable .variable-token'), null, 'No interactive highlight spans cover unfinished input');
    assert.equal(h.key(input, 'Backspace').defaultPrevented, false);
    h.fill('#url', '{');
    assert.equal(h.$('#url'), input, 'Backspacing keeps the input node and focus target');
    assert.equal(input.selectionStart, 1);
    assert.equal(h.$('.variable-suggestions'), null);
    assert.equal(h.key(input, 'Delete').defaultPrevented, false);
    h.fill('#url', '');
    assert.equal(input.value, '');
    h.fill('#url', '{{/api/common/course/update_owner_info');
    assert.equal(h.$('.url-variable .variable-token'), null, 'A malformed URL prefix does not become one large blocking token');
    assert.equal(input.classList.contains('has-variables'), false);
  } finally { await h.dispose(); }
});

test('Variable completion replaces only the current token and preserves URL prefix, suffix and caret', async () => {
  const h = await harness();
  try {
    const before = 'https://proxy.test/{{ba/users?mode=1';
    const caret = before.indexOf('/users');
    const input = h.fill('#url', before, caret);
    assert.deepEqual(h.names(), ['baseUrl']);
    assert.equal(h.key(input, 'Enter').defaultPrevented, true);
    assert.equal(input.value, 'https://proxy.test/{{baseUrl}}/users?mode=1');
    assert.equal(input.selectionStart, 'https://proxy.test/{{baseUrl}}'.length);
    assert.equal(input.selectionEnd, input.selectionStart);
    assert.equal(h.$('.variable-suggestions'), null);
    assert.ok(h.$('.url-variable .variable-token.resolved'));
    h.fill('#url', '{{baseUrl}}/users', 4);
    h.key(input, 'Enter');
    assert.equal(input.value, '{{baseUrl}}/users', 'Editing within an existing token does not duplicate its trailing braces');
  } finally { await h.dispose(); }
});

test('Variable suggestions support keyboard navigation, Escape and mouse selection without consuming editing keys', async () => {
  const h = await harness();
  try {
    const input = h.fill('#url', '{{');
    h.key(input, 'ArrowDown');
    assert.equal(h.$('.variable-suggestions [aria-selected=true]').dataset.variableSuggestion, 'folderHost');
    h.key(input, 'ArrowUp');
    assert.equal(h.$('.variable-suggestions [aria-selected=true]').dataset.variableSuggestion, 'collectionHost');
    h.key(input, 'Escape');
    assert.equal(input.value, '{{');
    assert.equal(h.$('.variable-suggestions'), null);
    h.fill('#url', '{{to');
    const candidate = h.$('[data-variable-suggestion="token"]');
    candidate.dispatchEvent(new h.w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    assert.equal(input.value, '{{token}}');
    h.fill('#url', '{{token}}');
    input.setSelectionRange(0, 2);
    assert.equal(h.key(input, 'Backspace').defaultPrevented, false);
    input.setRangeText('', 0, 2, 'end'); input.dispatchEvent(new h.w.Event('input', { bubbles: true }));
    assert.equal(input.value, 'token}}');
    assert.equal(h.$('#url'), input);
  } finally { await h.dispose(); }
});

test('URL parameter editor rebinding keeps one variable key handler and preserves middle-caret deletion', async () => {
  const h = await harness();
  try {
    h.fill('#url', 'https://example.test/one?x=1');
    h.fill('#url', 'https://example.test/two?x=2');
    const input = h.fill('#url', '{{');
    h.key(input, 'ArrowDown');
    assert.equal(h.$('.variable-suggestions [aria-selected=true]').dataset.variableSuggestion, 'folderHost', 'One key press advances exactly once after repeated bind calls');
    const value = '{{baseUrl}}/users';
    h.fill('#url', value);
    input.setSelectionRange(0, 2);
    input.setRangeText('', 0, 2, 'end');
    input.dispatchEvent(new h.w.Event('input', { bubbles: true }));
    assert.equal(h.$('#url'), input);
    assert.equal(input.value, 'baseUrl}}/users');
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, 0);
  } finally { await h.dispose(); }
});

test('Header values use variable completion while header keys retain their own name suggestions', async () => {
  const h = await harness();
  try {
    h.click('[data-builder="Headers"]');
    const header = h.fill('[data-header-key="0"]', 'Content'); header.dispatchEvent(new h.w.FocusEvent('focus'));
    assert.ok(h.$('.header-suggestions [data-header-suggestion="Content-Type"]'));
    assert.equal(h.$('.variable-suggestions'), null);
    const value = h.fill('[data-header-value="0"]', 'Bearer {{to');
    assert.deepEqual(h.names(), ['token']);
    h.key(value, 'Enter');
    assert.equal(value.value, 'Bearer {{token}}');
    assert.equal(h.$('.header-suggestions'), null);
    h.w.testPreferences(false); h.fill('[data-header-value="0"]', '{{');
    assert.equal(h.$('.variable-suggestions'), null);
    assert.equal(value.hasAttribute('list'), false);
    h.w.testPreferences(true); h.fill('[data-header-value="0"]', '{{ba');
    assert.deepEqual(h.names(), ['baseUrl']);
  } finally { await h.dispose(); }
});
