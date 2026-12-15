const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
const request = (id, folderId = null) => ({ id, name: id, folderId, method: 'POST', url: 'https://example.test/' + id, headers: [], params: [], body: '{}', bodyType: 'raw', rawFormat: 'JSON' });
const fixture = () => ({ collections: [
  { id: 'c', name: 'Requests', folders: [{ id: 'f', name: 'Folder', parentId: null }], items: [request('a'), request('nested-a', 'f'), request('b'), request('nested-b', 'f'), request('c')] },
  { id: 'other', name: 'Other collection', folders: [], items: [request('other-a'), request('other-b')] },
], environments: [], history: [] });

async function harness(workspace = fixture()) {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  let saved;
  w.testInvoke = async (command, args) => {
    if (command === 'load_workspace') return structuredClone(workspace);
    if (command === 'save_workspace') { saved = structuredClone(args.workspace); return; }
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '') + '\nwindow.resetDragClick=()=>requestTreeSuppressClickUntil=0;');
  await tick();
  const $ = selector => w.document.querySelector(selector);
  const rows = () => [...w.document.querySelectorAll('#collectionsTree .tree-row')];
  const row = id => $(`.tree-row[data-entity-kind="request"][data-entity-id="${id}"]`);
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id === 'collectionsTree') return { left: 0, right: 240, top: 0, bottom: 600, width: 240, height: 600 };
    const index = rows().indexOf(this), top = 20 + index * 28 - ($('#collectionsTree')?.scrollTop || 0);
    return { left: 0, right: 240, top, bottom: top + 28, width: 240, height: 28 };
  };
  const pointer = (target, type, x, y, extra = {}) => { const event = new w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, ...extra }); Object.defineProperty(event, 'pointerId', { value: 1 }); Object.defineProperty(event, 'isPrimary', { value: true }); target.dispatchEvent(event); return event; };
  const start = id => { const el = row(id), rect = el.getBoundingClientRect(); pointer(el.querySelector('[data-open-request]'), 'pointerdown', 100, rect.top + 14); return rect; };
  const over = (id, after = false) => { const el = row(id), rect = el.getBoundingClientRect(); pointer(w.document, 'pointermove', 100, rect.top + (after ? 24 : 4)); return rect.top + (after ? 24 : 4); };
  const drag = (id, target, after = false) => { start(id); const y = over(target, after); pointer(w.document, 'pointerup', 100, y); };
  const snapshot = () => structuredClone(saved ?? workspace);
  return { w, $, row, start, over, pointer, drag, snapshot,
    order(folderId = null, collectionId = 'c') { return snapshot().collections.find(c => c.id === collectionId).items.filter(r => (r.folderId || null) === folderId).map(r => r.id); },
    async close() { await tick(); assert.deepEqual(errors, []); w.close(); },
  };
}

test('Dragging requests before and after siblings persists their order and survives reload', async () => {
  const h = await harness(); let saved;
  try {
    h.drag('c', 'a'); assert.deepEqual(h.order(), ['c', 'a', 'b']);
    h.drag('c', 'b', true); assert.deepEqual(h.order(), ['a', 'b', 'c']);
    h.start('c'); h.over('a'); assert.ok(h.row('a').classList.contains('tree-drop-before'));
    h.pointer(h.w.document, 'pointerup', 100, h.row('a').getBoundingClientRect().top + 4);
    assert.deepEqual(h.order(), ['c', 'a', 'b']);
    assert.equal(h.$('.tree-drop-before,.tree-drag-preview,.is-request-dragging'), null);
    h.w.resetDragClick();h.$('[data-open-request="b"]').click();assert.equal(h.$('#requestName').value,'b','Reordered rows still open their requests');
    h.$('[data-toggle-collection="c"]').click();assert.equal(h.row('a'),null,'Collection collapse remains bound after sidebar refresh');
    saved = h.snapshot();
  } finally { await h.close(); }
  const reopened = await harness(saved);
  try { assert.deepEqual([...reopened.w.document.querySelectorAll('.tree-row[data-collection-id="c"][data-entity-kind="request"]')].map(row => row.dataset.entityId), ['c', 'a', 'b']); }
  finally { await reopened.close(); }
});

test('Folder request sorting stays within its collection and folder', async () => {
  const h = await harness();
  try {
    h.$('[data-toggle-folder="f"]').click();
    h.drag('nested-b', 'nested-a'); assert.deepEqual(h.order('f'), ['nested-b', 'nested-a']); assert.deepEqual(h.order(), ['a', 'b', 'c']);
    h.drag('nested-b', 'a'); assert.deepEqual(h.order('f'), ['nested-b', 'nested-a']); assert.equal(h.snapshot().collections[0].items.find(r => r.id === 'nested-b').folderId, 'f');
    h.drag('a', 'other-a'); assert.deepEqual(h.order(), ['a', 'b', 'c']); assert.deepEqual(h.order(null, 'other'), ['other-a', 'other-b']);
  } finally { await h.close(); }
});

test('Dragging preserves active editor drafts, selection, tabs, hidden results and unsaved state', async () => {
  const h = await harness();
  try {
    h.$('[data-builder="Body"]').click(); const body = h.$('#body'); body.value = '{"draft":true}'; body.focus(); body.setSelectionRange(3, 8);
    const tabs = h.$('#requestTabStrip');
    h.drag('c', 'a');
    assert.equal(h.$('#body'), body); assert.equal(body.value, '{"draft":true}'); assert.equal(body.selectionStart, 3); assert.equal(body.selectionEnd, 8); assert.equal(h.$('#requestTabStrip'), tabs);
    assert.equal(h.snapshot().collections[0].items.find(r => r.id === 'a').body, '{"draft":true}');
    assert.ok(h.snapshot().editorSession.requestBaselines.a); assert.equal(h.snapshot().editorSession.requestBaselines.c, undefined, 'Sorting alone does not dirty the dragged request');
    assert.equal(h.$('[data-select-tab="a"]').classList.contains('is-dirty'), true);
    h.$('#sidebarFilter').value = 'b'; h.$('#sidebarFilter').dispatchEvent(new h.w.Event('input', { bubbles: true }));
    assert.equal(h.row('a'), null); h.drag('b', 'b'); assert.deepEqual(h.order(), ['c', 'a', 'b']);
  } finally { await h.close(); }
});

test('Sorting filtered requests preserves hidden requests, metadata and other folders', async () => {
  const workspace = fixture();
  workspace.collections[0].items.find(r => r.id === 'a').name = 'Visible Alpha';
  workspace.collections[0].items.find(r => r.id === 'c').name = 'Visible Charlie';
  workspace.collections[0].items.find(r => r.id === 'b').examples = [{ code: 201, body: '{"hidden":true}' }];
  const h = await harness(workspace);
  try {
    h.$('#sidebarFilter').value = 'Visible'; h.$('#sidebarFilter').dispatchEvent(new h.w.Event('input', { bubbles: true }));
    assert.equal(h.row('b'), null);
    h.drag('c', 'a'); assert.deepEqual(h.order(), ['c', 'a', 'b']);
    assert.equal(h.$('#sidebarFilter').value, 'Visible');
    assert.deepEqual(h.order('f'), ['nested-a', 'nested-b']);
    assert.deepEqual(h.snapshot().collections[0].items.find(r => r.id === 'b').examples, [{ code: 201, body: '{"hidden":true}' }]);
    h.$('#sidebarFilter').value = ''; h.$('#sidebarFilter').dispatchEvent(new h.w.Event('input', { bubbles: true }));
    assert.deepEqual([...h.w.document.querySelectorAll('[data-collection-id="c"][data-entity-kind="request"]')].map(row => row.dataset.entityId), ['c', 'a', 'b']);
  } finally { await h.close(); }
});

test('Reordered requests and collection headers keep their click handlers', async () => {
  const h = await harness();
  try {
    h.drag('c', 'a'); h.w.resetDragClick();
    h.row('c').querySelector('[data-open-request]').click();
    assert.equal(h.$('#requestName').value, 'c');
    h.$('[data-toggle-collection="c"]').click();
    assert.equal(h.$('[data-toggle-collection="c"]').getAttribute('aria-expanded'), 'false');
    assert.equal(h.row('c'), null);
    h.$('[data-toggle-collection="c"]').click(); assert.ok(h.row('c'));
    h.row('a').dispatchEvent(new h.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
    assert.ok(h.$('.tree-context-menu'));
  } finally { await h.close(); }
});

test('Long lists auto-scroll during a drag and keep their scroll position after dropping', async () => {
  const workspace = fixture(); workspace.collections[0].items = Array.from({ length: 60 }, (_, i) => request('r' + i));
  const h = await harness(workspace);
  try {
    const frames = new Map(); let frameId = 0;
    h.w.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
    h.w.cancelAnimationFrame = id => frames.delete(id);
    const frame = () => { const [id, callback] = frames.entries().next().value; frames.delete(id); callback(); };
    const tree = h.$('#collectionsTree');
    h.start('r0'); h.pointer(h.w.document, 'pointermove', 100, 590);
    assert.ok(frames.size > 0); frame(); assert.ok(tree.scrollTop > 0);
    frame(); assert.ok(tree.scrollTop > 12);
    const scroll = tree.scrollTop;
    const y = h.over('r10', true); h.pointer(h.w.document, 'pointerup', 100, y);
    assert.equal(h.order()[10], 'r0'); assert.equal(tree.scrollTop, scroll);
    assert.equal(frames.size, 0, 'Drop stops the auto-scroll loop');
    h.start('r10'); h.pointer(h.w.document, 'pointermove', 100, 10); frame();
    assert.ok(tree.scrollTop < scroll);
    h.pointer(h.w.document, 'pointercancel', 100, 10);
    assert.equal(frames.size, 0, 'Cancel stops auto-scroll too');
  } finally { await h.close(); }
});

test('Small movements and canceled drags leave order unchanged and more actions still work', async () => {
  const h = await harness();
  try {
    const rect = h.start('c'); h.pointer(h.w.document, 'pointermove', 102, rect.top + 15); h.pointer(h.w.document, 'pointerup', 102, rect.top + 15); assert.deepEqual(h.order(), ['a', 'b', 'c']); assert.equal(h.$('.tree-drag-preview'), null);
    h.start('c'); h.over('a'); h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); assert.deepEqual(h.order(), ['a', 'b', 'c']); assert.equal(h.$('.tree-drag-preview'), null);
    h.start('c'); h.over('a'); h.pointer(h.w.document, 'pointercancel', 100, 0); assert.deepEqual(h.order(), ['a', 'b', 'c']);
    const more = h.row('a').querySelector('[data-tree-menu]'); h.pointer(more, 'pointerdown', 220, h.row('a').getBoundingClientRect().top + 14); assert.equal(h.$('.tree-drag-preview'), null);
    // Time-based drag click suppression is scoped to the immediate post-drag click.
    h.w.resetDragClick(); h.row('a').querySelector('[data-tree-menu]').click(); assert.ok(h.$('.tree-context-menu'));
  } finally { await h.close(); }
});
