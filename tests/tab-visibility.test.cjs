const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function harness() {
  const errors = [], frames = [], observers = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  let width = 620;
  const items = Array.from({ length: 20 }, (_, i) => ({ id: 'r' + i, name: 'Request ' + i, method: 'GET', url: 'https://example.test/' + i, headers: [], params: [], body: '' }));
  const fixture = { collections: [{ id: 'c', name: 'Requests', folders: [], items }], environments: [], history: [], editorSession: { openRequestTabs: items.map(r => r.id), selectedRequestTab: 'r19' } };
  w.testInvoke = async command => {
    if (command === 'load_workspace') return structuredClone(fixture);
    if (command === 'save_workspace') return;
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    throw Error('Unexpected invoke: ' + command);
  };
  // Model browser layout: the strip has a parent-relative offset, while each
  // tab's offsetLeft belongs to the positioned strip's coordinate system.
  Object.defineProperties(w.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return this.id === 'requestTabStrip' ? width : 0; } },
    scrollWidth: { configurable: true, get() { return this.id === 'requestTabStrip' ? this.children.length * 190 : 0; } },
    offsetWidth: { configurable: true, get() { return this.matches('.request-tab') ? 190 : this.clientWidth; } },
    offsetLeft: { configurable: true, get() { return this.id === 'requestTabStrip' ? 241 : this.matches('.request-tab') ? [...this.parentElement.children].indexOf(this) * 190 : 0; } },
  });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id === 'requestTabStrip') return { left: 241, right: 241 + width, width, top: 36, bottom: 75, height: 39 };
    if (this.matches('.request-tab')) { const left = 241 + this.offsetLeft - this.parentElement.scrollLeft; return { left, right: left + 190, width: 190, top: 36, bottom: 75, height: 39 }; }
    return { left: 0, right: 0, width: 0, top: 0, bottom: 0, height: 0 };
  };
  w.requestAnimationFrame = callback => frames.push(callback);
  w.ResizeObserver = class { constructor(callback) { this.callback = callback; observers.push(this); } observe(node) { this.node = node; } disconnect() { this.node = null; } };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, ''));
  const flush = async () => { for (let i = 0; i < 5; i++) { await tick(); while (frames.length) frames.shift()(); } };
  await flush();
  const $ = selector => w.document.querySelector(selector);
  const visible = () => {
    const strip = $('#requestTabStrip'), active = strip.querySelector('[aria-selected="true"]');
    const bounds = strip.getBoundingClientRect(), selected = active.getBoundingClientRect();
    assert.ok(selected.left >= bounds.left && selected.right <= bounds.right, 'The entire active tab must remain in the visible strip');
    return active;
  };
  return { w, $, flush, visible,
    resize(nextWidth) { width = nextWidth; for (const observer of observers) if (observer.node?.isConnected) observer.callback(); },
    async close() { await flush(); assert.deepEqual(errors, []); w.close(); } };
}

test('Restoring many open tabs reveals the selected rightmost tab despite different offset parents', async () => {
  const h = await harness();
  try {
    assert.equal(h.visible().dataset.selectTab, 'r19');
    assert.equal(h.$('#requestTabStrip').scrollLeft, 20 * 190 - 620);
    h.$('[data-builder="Body"]').click(); await h.flush();
    assert.equal(h.visible().dataset.selectTab, 'r19', 'Editor rerenders keep the same selected tab visible');
  } finally { await h.close(); }
});

test('Switching tabs, keyboard shortcuts and adding a tab reveal the actual selection', async () => {
  const h = await harness();
  try {
    h.$('[data-select-tab="r0"]').click(); await h.flush();
    assert.equal(h.visible().dataset.selectTab, 'r0'); assert.equal(h.$('#requestTabStrip').scrollLeft, 0);
    h.$('[data-select-tab="r12"]').click(); await h.flush(); assert.equal(h.visible().dataset.selectTab, 'r12');
    h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: '9', metaKey: true, bubbles: true, cancelable: true }));
    await h.flush(); assert.equal(h.visible().dataset.selectTab, 'r19');
    h.$('#newTab').click(); await h.flush();
    assert.equal(h.visible().querySelector('.tab-title').textContent, 'Untitled Request');
  } finally { await h.close(); }
});

test('A narrower tab strip keeps its active tab visible and old resize observers are disconnected', async () => {
  const h = await harness();
  try {
    h.resize(290); assert.equal(h.visible().dataset.selectTab, 'r19');
    assert.equal(h.$('#requestTabStrip').scrollLeft, 20 * 190 - 290);
    h.$('[data-select-tab="r0"]').click(); await h.flush();
    h.resize(230); assert.equal(h.visible().dataset.selectTab, 'r0');
    assert.equal(h.$('#requestTabStrip').scrollLeft, 0);
  } finally { await h.close(); }
});
