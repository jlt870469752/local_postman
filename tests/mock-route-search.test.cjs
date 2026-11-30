const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const routes = () => Array.from({ length: 60 }, (_, index) => ({
  id: 'route-' + index, name: index === 59 ? 'Needle export' : 'Route ' + index,
  method: index % 2 ? 'POST' : 'GET', path: '/api/users/' + index, status: 200,
  body: JSON.stringify({ route: index }), headers: { 'Content-Type': 'application/json' }, delay_ms: 0,
}));
const fixture = () => ({ collections: [], environments: [], history: [], mockServers: [
  { id: 'first', name: 'First mock', port: 0, routes: routes() },
  { id: 'second', name: 'Second mock', port: 0, routes: [
    { id: 'health', name: 'Health route', method: 'GET', path: '/health', status: 200, body: 'healthy', headers: {}, delay_ms: 0 },
  ] },
] });

async function harness() {
  const workspace = fixture(), saves = [], errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  w.testInvoke = async (command, args) => {
    if (command === 'load_workspace') return clone(workspace);
    if (command === 'save_workspace') { saves.push(clone(args.workspace)); return; }
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js', 'src/import-request.js', 'src/import-collection.js', 'src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, '')).join('\n');
  w.eval('const invoke=window.testInvoke;\n' + modules + '\n' + fs.readFileSync(path.join(root, 'src/app.js'), 'utf8').replace(/^import .*;\s*$/gm, ''));
  await flush();
  const $ = selector => w.document.querySelector(selector);
  const all = selector => [...w.document.querySelectorAll(selector)];
  const click = selector => { assert.ok($(selector), 'Missing control: ' + selector); $(selector).click(); };
  const fill = (selector, value) => { assert.ok($(selector), 'Missing field: ' + selector); $(selector).value = value; $(selector).dispatchEvent(new w.Event('input', { bubbles: true })); };
  const visible = () => all('[data-mock-route]').filter(button => !button.hidden).map(button => Number(button.dataset.mockRoute));
  const count = () => { assert.ok($('#mockRouteFilterCount')); return $('#mockRouteFilterCount').textContent.replace(/\s/g, ''); };
  const open = id => click(`[data-mock-select="${id}"]`);
  click('[data-view="services"]'); open('first');
  return { w, $, all, click, fill, visible, count, open, saves, snapshot: () => clone(saves.at(-1) || workspace),
    dispose: async () => { await flush(); assert.deepEqual(errors, [], 'Mock filter handlers must not throw'); w.close(); } };
}

test('A large Mock route list filters names, paths and methods while retaining real route indexes', async () => {
  const h = await harness();
  try {
    assert.equal(h.visible().length, 60);
    assert.ok(h.$('.mock-route-items'), 'Routes have a dedicated scroll container');
    assert.equal(h.count(), '60');
    const writesBefore = h.saves.length;
    h.fill('#mockRouteFilter', '  NEEDLE  ');
    assert.deepEqual(h.visible(), [59]);
    assert.equal(h.count(), '1/60');
    h.fill('#mockRouteFilter', '/API/USERS/59');
    assert.deepEqual(h.visible(), [59]);
    h.fill('#mockRouteFilter', 'pOsT users');
    assert.deepEqual(h.visible(), Array.from({ length: 30 }, (_, index) => index * 2 + 1), 'Words match across method and path using AND');
    assert.equal(h.count(), '30/60');
    h.fill('#mockRouteFilter', 'no-such-route');
    assert.deepEqual(h.visible(), []);
    assert.equal(h.count(), '0/60');
    assert.match(h.$('.mock-route-items').textContent, /No matching routes/);
    h.fill('#mockRouteFilter', '');
    assert.equal(h.visible().length, 60);
    assert.equal(h.count(), '60');
    assert.equal(h.saves.length, writesBefore, 'Search is local presentation state and does not write the workspace');
  } finally { await h.dispose(); }
});

test('Filtering preserves the selected route editor, invalid drafts and text selection', async () => {
  const h = await harness();
  try {
    const body = h.$('#mockBody'), headers = h.$('#mockHeaders');
    h.fill('#mockBody', 'response draft that must remain'); body.setSelectionRange(4, 14);
    h.fill('#mockHeaders', '{unfinished');
    h.fill('#mockRouteFilter', 'needle');
    assert.deepEqual(h.visible(), [59], 'Search does not require a valid response header draft');
    assert.equal(h.$('#mockBody'), body, 'Filtering does not replace the response editor');
    assert.equal(h.$('#mockHeaders'), headers);
    assert.equal(body.value, 'response draft that must remain');
    assert.equal(headers.value, '{unfinished');
    assert.equal(body.selectionStart, 4); assert.equal(body.selectionEnd, 14);
    assert.equal(h.$('#mockError').textContent, '', 'Search does not validate or report errors in another pane');
    assert.equal(h.$('#mockPath').value, '/api/users/0', 'Filtering does not silently select the first match');
    h.click('[data-mock-route="59"]');
    assert.match(h.$('#mockError').textContent, /JSON object/);
    assert.equal(h.$('#mockPath').value, '/api/users/0', 'Selecting another route still guards invalid draft content');
    h.fill('#mockHeaders', '{}'); h.click('[data-mock-route="59"]');
    assert.equal(h.$('#mockPath').value, '/api/users/59');
    assert.equal(h.$('#mockBody').value, '{"route":59}');
    assert.equal(h.$('[data-mock-route="59"]').getAttribute('aria-current'), 'true');
    assert.equal(h.snapshot().mockServers[0].routes[0].body, 'response draft that must remain');
  } finally { await h.dispose(); }
});

test('Each Mock keeps its own route search, and filtered add/delete act on the correct route', async () => {
  const h = await harness();
  try {
    h.fill('#mockRouteFilter', 'needle'); h.open('second');
    assert.equal(h.$('#mockRouteFilter').value, '');
    assert.deepEqual(h.visible(), [0]);
    h.fill('#mockRouteFilter', 'health'); h.open('first');
    assert.equal(h.$('#mockRouteFilter').value, 'needle');
    assert.deepEqual(h.visible(), [59]);
    h.click('[data-mock-route="59"]'); h.click('#deleteMockRoute');
    assert.equal(h.$('#mockRouteFilter').value, 'needle', 'Deletion retains the current search');
    assert.deepEqual(h.visible(), []);
    assert.equal(h.count(), '0/59');
    assert.equal(h.snapshot().mockServers[0].routes.some(route => route.id === 'route-59'), false);
    h.click('#addMockRoute');
    assert.equal(h.$('#mockRouteFilter').value, '', 'New route is immediately visible even if the old filter would hide it');
    assert.equal(h.visible().length, 60);
    assert.equal(h.count(), '60');
    assert.equal(h.$('[data-mock-route="59"]').getAttribute('aria-current'), 'true');
    assert.equal(h.$('#mockPath').value, '/new-route');
    h.open('second');
    assert.equal(h.$('#mockRouteFilter').value, 'health');
    assert.equal(JSON.stringify(h.snapshot()).includes('mockRouteFilters'), false, 'Route search is not persisted as workspace data');
  } finally { await h.dispose(); }
});
