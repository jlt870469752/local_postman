const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

async function harness() {
  const errors = [], copied = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async text => copied.push(text) } });
  w.testInvoke = async command => {
    if (command === 'load_workspace') return { collections: [{ id: 'c', name: 'APIs', folders: [], items: [{ id: 'r', name: 'Code request', method: 'POST', url: 'https://example.test/items', headers: [], params: [], body: '{"message":"你好"}', bodyType: 'raw' }] }], environments: [], history: [] };
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'save_workspace') return;
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  const source = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + source);
  await settle();
  const $ = selector => w.document.querySelector(selector);
  const key = (node, options = {}) => {
    const event = new w.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true, ...options });
    node.dispatchEvent(event); return event;
  };
  return { w, $, key, copied, async close() { await settle(); assert.deepEqual(errors, []); w.close(); } };
}

test('Opening code snippets focuses a read-only selectable source and Cmd/Ctrl+A selects only its code', async () => {
  const h = await harness();
  try {
    h.$('#codeSnippet').click();
    const source = h.$('.snippet-source');
    assert.equal(h.w.document.activeElement, source);
    assert.equal(source.getAttribute('aria-readonly'), 'true');
    assert.equal(source.tabIndex, 0);
    assert.equal(source.hasAttribute('contenteditable'), false);
    assert.match(source.textContent, /curl --request 'POST'/);
    for (const modifier of ['metaKey', 'ctrlKey']) {
      h.w.getSelection().selectAllChildren(h.w.document.body);
      const event = h.key(source.querySelector('code'), { metaKey: false, [modifier]: true });
      assert.equal(event.defaultPrevented, true);
      const selection = h.w.getSelection();
      assert.equal(selection.toString(), source.textContent);
      assert.ok(source.contains(selection.anchorNode));
      assert.ok(source.contains(selection.focusNode));
      assert.doesNotMatch(selection.toString(), /My Workspace|Copy|Code request/);
    }
    h.$('#copySnippet').click(); await settle();
    assert.deepEqual(h.copied, [source.textContent], 'The existing Copy control retains the same code payload');
  } finally { await h.close(); }
});

test('Select all also stays in the code panel when the language control has focus and after switching languages', async () => {
  const h = await harness();
  try {
    h.$('#codeSnippet').click(); h.$('#snippetLanguage').focus();
    assert.equal(h.key(h.$('#snippetLanguage')).defaultPrevented, true);
    assert.equal(h.w.getSelection().toString(), h.$('.snippet-source').textContent);
    const language = h.$('#snippetLanguage'); language.value = 'python-requests';
    language.dispatchEvent(new h.w.Event('change', { bubbles: true }));
    const source = h.$('.snippet-source');
    assert.equal(h.w.document.activeElement, source);
    assert.match(source.textContent, /^import requests/);
    h.key(source, { metaKey: false, ctrlKey: true });
    assert.equal(h.w.getSelection().toString(), source.textContent);
    h.$('#closeSnippet').click(); h.$('#codeSnippet').click();
    h.key(h.$('.snippet-source'));
    assert.equal(h.w.getSelection().toString(), h.$('.snippet-source').textContent);
    assert.match(h.w.getSelection().toString(), /^import requests/);
  } finally { await h.close(); }
});

test('Code panel select-all handling does not intercept selection or ordinary keys outside the source', async () => {
  const h = await harness();
  try {
    h.$('#codeSnippet').click();
    const url = h.$('#url'); url.focus();
    assert.equal(h.key(url).defaultPrevented, false, 'Request URL keeps its own native select-all');
    h.$('[data-builder="Body"]').click();
    const body = h.$('#body'); body.focus();
    assert.equal(h.key(body).defaultPrevented, false, 'Request body keeps its own native select-all');
    const source = h.$('.snippet-source'); source.focus();
    assert.equal(h.key(source, { key: 'ArrowRight', metaKey: false }).defaultPrevented, false);
    assert.equal(h.key(source, { altKey: true }).defaultPrevented, false);
    assert.equal(h.key(source, { key: 'c' }).defaultPrevented, false, 'Copy remains a native selection action');
    h.key(source, { key: 'Backspace', metaKey: false });
    assert.equal(h.$('.entity-modal'), null, 'Read-only code focus cannot delete the selected collection request');
  } finally { await h.close(); }
});

test('Switching request tabs refreshes selectable code without including the previous request', async () => {
  const h = await harness();
  try {
    h.$('#codeSnippet').click();
    h.$('#newTab').click();
    const url = h.$('#url'); url.value = 'https://example.test/next';
    url.dispatchEvent(new h.w.Event('input', { bubbles: true }));
    h.$('[data-builder="Body"]').click();
    let source = h.$('.snippet-source');
    source.dispatchEvent(new h.w.MouseEvent('mousedown', { button: 0, bubbles: true }));
    assert.equal(h.w.document.activeElement, source, 'Clicking code returns focus from the URL editor');
    h.key(source);
    assert.equal(h.w.getSelection().toString(), source.textContent);
    assert.match(h.w.getSelection().toString(), /example\.test\/next/);
    assert.doesNotMatch(h.w.getSelection().toString(), /message/);
    h.$('[data-select-tab="r"]').click();
    source = h.$('.snippet-source'); source.focus(); h.key(source);
    assert.equal(h.w.getSelection().toString(), source.textContent);
    assert.match(h.w.getSelection().toString(), /message/);
    assert.doesNotMatch(h.w.getSelection().toString(), /example\.test\/next/);
  } finally { await h.close(); }
});
