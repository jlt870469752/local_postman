const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const request = (id, extra = {}) => ({ id, name: id, method: 'GET', url: 'https://example.test/' + id, headers: [], params: [], body: '', ...extra });
const fixture = () => ({ collections: [{ id: 'c', name: 'Saved APIs', folders: [{ id: 'f', name: 'Saved folder', parentId: null }], items: [request('saved')] }], environments: [], history: [request('old', { name: 'History request', at: 1 })] });

async function harness(workspace = fixture()) {
  const errors = [], calls = [], saves = [], vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  let saved = clone(workspace), fail = false, release = null, gate = null, releaseResponse = null, responseGate = null;
  w.testInvoke = async (command, args = {}) => {
    calls.push({ command, args: clone(args) });
    if (command === 'load_workspace') return clone(workspace);
    if (command === 'save_workspace') { const snapshot = clone(args.workspace); if (gate) await gate; if (fail) throw Error('Disk is full'); saves.push(snapshot); saved = snapshot; return; }
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'send_request') { if (responseGate) await responseGate; return { ok: true, status: 200, time_ms: 1, body: '{"ok":true}', headers: {}, size: 11 }; }
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, '')
    + '\nwindow.draftTest={snapshot:workspaceSnapshot,run:serviceRequests,git:gitWorkspaceFingerprint};');
  await settle();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { assert.ok($(selector), selector); $(selector).click(); };
  const fill = (selector, value) => { assert.ok($(selector), selector); $(selector).value = value; $(selector).dispatchEvent(new w.Event('input', { bubbles: true })); };
  const id = () => $('.request-tab[aria-selected="true"]')?.dataset.selectTab;
  const snapshot = () => clone(w.draftTest.snapshot());
  const drafts = () => snapshot().editorSession?.draftRequests || [];
  return { w, $, click, fill, id, snapshot, drafts, calls, saves,
    persisted: () => clone(saved), fail: value => { fail = value; },
    hold: () => { gate = new Promise(resolve => release = resolve); },
    release: () => { gate = null; release?.(); release = null; },
    holdResponse: () => { responseGate = new Promise(resolve => releaseResponse = resolve); },
    releaseResponse: () => { responseGate = null; releaseResponse?.(); releaseResponse = null; },
    async close() { gate = null; release?.(); responseGate = null; releaseResponse?.(); fail = false; await settle(); assert.deepEqual(errors, []); w.close(); },
  };
}

test('New request tabs are independent drafts and sending or opening Save does not add them to Collections', async () => {
  const h = await harness();
  try {
    h.click('#newTab'); const id = h.id(); h.fill('#url', 'https://example.test/draft');
    h.click('#send'); await settle();
    assert.deepEqual(h.snapshot().collections[0].items.map(r => r.id), ['saved']);
    assert.equal(h.$(`[data-open-request="${id}"]`), null);
    assert.equal(h.drafts().find(r => r.id === id)?.url, 'https://example.test/draft');
    assert.equal(h.$(`[data-select-tab="${id}"]`).classList.contains('is-dirty'), true);
    assert.equal(h.snapshot().history[0].url, 'https://example.test/draft');
    h.click('#save'); h.click('[data-save-folder="c:f"]'); h.fill('#saveRequestName', 'Not confirmed'); h.click('#cancelSave');
    assert.equal(h.snapshot().collections[0].items.some(r => r.id === id), false);
    assert.equal(h.drafts().find(r => r.id === id)?.name, 'Untitled Request');
    assert.equal(h.$('#url').value, 'https://example.test/draft');
    const runner = clone(h.w.draftTest.run({ collectionId: 'c', environmentId: '', timeout: 1000, followRedirects: true, verifySsl: true }));
    assert.deepEqual(runner.map(r => r.url), ['https://example.test/saved']);
    assert.equal(JSON.stringify(JSON.parse(h.w.draftTest.git())).includes('https://example.test/draft'), false);
  } finally { await h.close(); }
});

test('An empty workspace can open and edit request tabs without creating a collection', async () => {
  const h = await harness({ collections: [], environments: [], history: [] });
  try {
    h.click('#newTab'); const id = h.id(); h.fill('#url', 'https://example.test/only-draft');
    h.click('#save'); assert.equal(h.$('#confirmSave').disabled, true); h.click('#cancelSave');
    assert.deepEqual(h.snapshot().collections, []); assert.equal(h.drafts()[0].id, id);
    assert.equal(h.$('#requestName').value, 'Untitled Request');
  } finally { await h.close(); }
});

test('Only a successful confirmed Save moves a draft into the chosen collection and folder', async () => {
  const h = await harness();
  try {
    h.click('#newTab'); const id = h.id(); h.fill('#url', 'https://example.test/confirmed');
    h.click('#save'); h.click('[data-save-folder="c:f"]'); h.fill('#saveRequestName', 'Confirmed request');
    await settle(); h.fail(true); h.click('#confirmSave'); await settle();
    assert.match(h.$('#saveError').textContent, /Disk is full/);
    assert.equal(h.snapshot().collections[0].items.some(r => r.id === id), false);
    assert.ok(h.drafts().some(r => r.id === id)); assert.equal(h.$('#saveRequestName').value, 'Confirmed request');
    h.fail(false); h.hold(); h.click('#confirmSave'); await settle();
    assert.equal(h.snapshot().collections[0].items.some(r => r.id === id), false, 'A pending write does not publish the draft into Collections');
    assert.ok(h.drafts().some(r => r.id === id));
    h.release(); await settle();
    const saved = h.snapshot().collections[0].items.find(r => r.id === id);
    assert.equal(saved.name, 'Confirmed request'); assert.equal(saved.folderId, 'f');
    assert.equal(h.drafts().some(r => r.id === id), false);
    assert.equal(h.snapshot().editorSession.requestBaselines[id], undefined);
    assert.ok(h.$(`[data-open-request="${id}"]`));
    assert.equal(h.$(`[data-select-tab="${id}"]`).classList.contains('is-dirty'), false);
    assert.deepEqual(h.persisted().editorSession.draftRequests, []);
  } finally { await h.close(); }
});

test('Drafts survive restart outside Collections and old unsaved collection entries migrate without loss', async () => {
  const legacy = fixture();
  legacy.collections[0].items.push(request('legacy-draft', { name: 'Legacy draft', body: '{"keep":true}', folderId: 'f' }));
  legacy.editorSession = { requestBaselines: { 'legacy-draft': null }, openRequestTabs: ['saved', 'legacy-draft'], selectedRequestTab: 'legacy-draft' };
  const h = await harness(legacy); let persisted;
  try {
    assert.equal(h.$('#requestName').value, 'Legacy draft');
    assert.deepEqual(h.snapshot().collections[0].items.map(r => r.id), ['saved']);
    assert.equal(h.$('[data-open-request="legacy-draft"]'), null);
    assert.equal(h.drafts()[0].body, '{"keep":true}');
    h.click('#save'); assert.ok(h.$('[data-save-folder="c:f"].selected')); h.click('#cancelSave');
    h.click('#newTab'); const fresh = h.id(); h.fill('#url', 'https://example.test/reloaded');
    h.click('[data-select-tab="legacy-draft"]'); await settle(); persisted = h.persisted();
    assert.ok(persisted.editorSession.draftRequests.some(r => r.id === fresh));
  } finally { await h.close(); }
  const reopened = await harness(persisted);
  try {
    assert.equal(reopened.$('#requestName').value, 'Legacy draft');
    assert.deepEqual(reopened.snapshot().collections[0].items.map(r => r.id), ['saved']);
    assert.equal(reopened.drafts().length, 2);
    reopened.click('[data-close-tab="legacy-draft"]'); assert.ok(reopened.$('.unsaved-modal')); reopened.click('#discardUnsaved');
    assert.equal(reopened.drafts().some(r => r.id === 'legacy-draft'), false);
    assert.deepEqual(reopened.snapshot().collections[0].items.map(r => r.id), ['saved']);
  } finally { await reopened.close(); }
});

test('History reopen and cURL import create drafts while Collection JSON import adds saved collection items', async () => {
  const h = await harness();
  try {
    h.click('[data-view="history"]'); h.click('[data-history="old"]'); const historyDraft = h.id();
    assert.ok(h.drafts().some(r => r.id === historyDraft));
    assert.deepEqual(h.snapshot().collections[0].items.map(r => r.id), ['saved']);
    h.click('#importWorkspace'); h.fill('#importText', 'curl --request POST https://example.test/from-curl --data "payload"'); h.click('#confirmImport');
    const curlDraft = h.id(); assert.notEqual(curlDraft, historyDraft); assert.equal(h.$('#url').value, 'https://example.test/from-curl');
    assert.equal(h.drafts().find(r => r.id === curlDraft)?.body, 'payload');
    assert.deepEqual(h.snapshot().collections[0].items.map(r => r.id), ['saved']);
    h.click('#importWorkspace'); h.fill('#importText', JSON.stringify({ info: { name: 'Imported collection' }, item: [{ name: 'Imported request', request: { method: 'GET', url: 'https://example.test/imported' } }] })); h.click('#confirmImport');
    assert.equal(h.snapshot().collections[1].items[0].name, 'Imported request');
    assert.ok(h.drafts().some(r => r.id === historyDraft)); assert.ok(h.drafts().some(r => r.id === curlDraft));
  } finally { await h.close(); }
});

test('Collection-based Mock creation excludes unconfirmed request tabs', async () => {
  const h = await harness();
  try {
    h.click('#newTab'); const draftId = h.id(); h.fill('#url', 'https://example.test/not-a-mock-route');
    h.click('[data-view="services"]'); h.click('#createMockEmpty');
    h.$('#deployMockSelect').value = 'c'; h.$('#deployMockSelect').dispatchEvent(new h.w.Event('change', { bubbles: true }));
    h.click('#confirmMockDeploy');
    const mock = h.snapshot().mockServers[0];
    assert.deepEqual(mock.routes.map(route => route.sourceRequestId), ['saved']);
    assert.equal(mock.routes.some(route => route.path === '/not-a-mock-route'), false);
    assert.ok(h.drafts().some(r => r.id === draftId));
    assert.ok(h.$(`[data-select-tab="${draftId}"]`), 'Mock creation keeps the independent draft tab');
  } finally { await h.close(); }
});

test('A response completing during Save cannot overwrite the confirmed collection with an older draft snapshot', async () => {
  const h = await harness();
  try {
    h.click('#newTab'); const id = h.id(); h.fill('#url', 'https://example.test/save-while-sending');
    h.holdResponse(); h.click('#send');
    h.click('#save'); h.click('[data-save-folder="c:f"]'); h.fill('#saveRequestName', 'Saved during response');
    h.hold(); h.click('#confirmSave'); await settle();
    h.releaseResponse(); await settle();
    assert.equal(h.snapshot().collections[0].items.some(r => r.id === id), false);
    assert.ok(h.drafts().some(r => r.id === id));
    h.release(); await settle();
    const persisted = h.persisted();
    assert.equal(persisted.collections[0].items.find(r => r.id === id)?.name, 'Saved during response');
    assert.equal(persisted.editorSession.draftRequests.some(r => r.id === id), false);
    assert.equal(persisted.history[0].url, 'https://example.test/save-while-sending');
    assert.equal(h.$('.save-modal'), null);
    assert.match(h.$('.response-code').textContent, /"ok": true/);
  } finally { await h.close(); }
});

test('Deleting a collection keeps independent draft tabs and clears only their suggested save location', async () => {
  const h = await harness();
  try {
    h.click('#newTab'); const id = h.id(); h.fill('#url', 'https://example.test/keep-independent');
    h.click('[data-entity-kind="collection"][data-entity-id="c"] [data-tree-menu]'); h.click('[data-tree-action="delete"]'); h.click('#entityConfirm');
    assert.deepEqual(h.snapshot().collections, []);
    assert.ok(h.drafts().some(r => r.id === id));
    assert.equal(h.$('#url').value, 'https://example.test/keep-independent');
    h.click('#save'); assert.equal(h.$('#confirmSave').disabled, true); h.click('#cancelSave');
  } finally { await h.close(); }
});

test('Workspace imports keep legacy and independent drafts out of imported collections', async () => {
  const h = await harness();
  try {
    const imported = {
      collections: [{ id: 'incoming', name: 'Imported workspace', folders: [{ id: 'folder', name: 'Folder' }], items: [request('saved-import'), request('legacy-import', { body: 'legacy', folderId: 'folder' })] }],
      environments: [], editorSession: { requestBaselines: { 'legacy-import': null }, draftRequests: [request('new-import', { body: 'independent' })], draftDestinations: { 'new-import': { collectionId: 'incoming', folderId: 'folder' } } },
    };
    h.click('#importWorkspace'); h.fill('#importText', JSON.stringify(imported)); h.click('#confirmImport');
    assert.equal(h.snapshot().collections[1].items.length, 1);
    assert.equal(h.snapshot().collections[1].items[0].name, 'saved-import');
    assert.deepEqual(h.drafts().map(r => r.body).sort(), ['independent', 'legacy']);
    for (const draft of h.drafts()) {
      assert.equal(h.$(`[data-open-request="${draft.id}"]`), null);
      assert.ok(h.$(`[data-select-tab="${draft.id}"]`));
      h.click(`[data-select-tab="${draft.id}"]`); h.click('#save');
      const destination = h.$('.save-folder.selected');
      assert.ok(destination, 'Imported draft keeps its remapped suggested folder');
      h.click('#cancelSave');
    }
  } finally { await h.close(); }
});
