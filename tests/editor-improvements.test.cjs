const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const row = (key, value, enabled = true) => ({ key, value, enabled, description: '' });

async function harness() {
  const errors = [], labels = [], clipboard = [];
  const vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window; w.TextEncoder = TextEncoder;
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: async text => clipboard.push(text) } });
  const request = { id: 'r', name: 'Example', method: 'GET', url: 'https://example.test/path?a=1&b=2', params: [row('a','1'),row('b','2')], headers: [], body: '', bodyType: 'none' };
  let workspace = { collections: [{ id: 'c', name: 'APIs', folders: [], items: [request] }], environments: [], history: [] };
  w.testInvoke = async (command, args = {}) => {
    if (command === 'load_workspace') return structuredClone(workspace);
    if (command === 'save_workspace') { workspace = structuredClone(args.workspace); return; }
    if (command === 'workspace_list') return [{ id: 'default', name: 'My Workspace', active: true }];
    if (command === 'git_status') return 'main';
    if (command === 'mock_status' || command === 'service_status') return [];
    if (command === 'editor_undo_labels') { labels.push(args); return; }
    if (command === 'send_request') return { ok: true, status: 200, time_ms: 14, time_to_headers_ms: 9, body_download_ms: 5, size: 2, headers: {}, body: 'ok' };
    throw Error('Unexpected invoke: ' + command);
  };
  const modules = ['src/assets/postman-icons.js','src/import-request.js','src/import-collection.js','src/code-snippets.js']
    .map(file => fs.readFileSync(path.join(root,file),'utf8').replace(/^export /gm,'')).join('\n');
  w.eval('const invoke=window.testInvoke;\n'+modules+'\n'+fs.readFileSync(path.join(root,'src/app.js'),'utf8').replace(/^import .*;\s*$/gm,'')+'\nwindow.improve={snapshot:()=>JSON.parse(JSON.stringify(state)),undoCount:()=>workspaceUndo.undo.length,requestUndo:()=>requestEditHistories.get(selectedTab)?.undo.length||0};');
  await settle();
  const $ = selector => w.document.querySelector(selector);
  const click = selector => { assert.ok($(selector), 'Missing '+selector); $(selector).click(); };
  return { w,$,click,errors,labels,clipboard,workspace:()=>structuredClone(workspace),async close(){await settle();assert.deepEqual(errors,[]);w.close()} };
}

test('Parameter bulk enable, duplicate, undo, and drag reorder preserve the query string', async () => {
  const h = await harness();
  try {
    h.click('[data-disable-all="param"]');
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.ok(h.labels.some(entry=>entry.undo==='Undo: Toggle parameter'),JSON.stringify(h.labels));
    assert.equal(h.$('[data-param-enabled="0"]').checked, false);
    assert.doesNotMatch(h.$('#url').value, /[?&]a=/);
    h.click('[data-copy-param="0"]');
    assert.equal(h.$('[data-param-key="1"]').value, 'a copy');
    await settle();
    assert.ok(h.w.improve.undoCount()>0);
    h.w.document.body.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
    assert.equal(h.$('[data-param-key="1"]').value, 'b',JSON.stringify(h.w.improve.snapshot().collections[0].items[0].params));
    h.click('[data-enable-all="param"]');
    const source=h.$('[data-param-key="0"]').closest('.key-row'),target=h.$('[data-param-key="1"]').closest('.key-row');
    [...h.w.document.querySelectorAll('.key-row')].forEach((row,index)=>row.getBoundingClientRect=()=>({left:0,right:500,top:index*32,bottom:index*32+32,width:500,height:32}));
    h.$('.builder-body').getBoundingClientRect=()=>({left:0,right:800,top:0,bottom:600,width:800,height:600});
    const pointer=(target,type,x,y)=>{const event=new h.w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});Object.defineProperty(event,'pointerId',{value:1});target.dispatchEvent(event)};
    pointer(source.querySelector('.row-drag-handle'),'pointerdown',8,16);
    pointer(h.w.document,'pointermove',450,62);
    assert.ok(target.classList.contains('key-drop-after'));
    pointer(h.w.document,'pointerup',450,62);
    assert.equal(h.$('[data-param-key="0"]').value,'b');
    assert.equal(h.$('#url').value,'https://example.test/path?b=2&a=1');
  } finally { await h.close(); }
});

test('Parameter checkbox enables keyboard row navigation at field boundaries', async () => {
  const h=await harness();
  try {
    const key=h.$('[data-param-key="0"]'),value=h.$('[data-param-value="0"]');key.focus();key.setSelectionRange(key.value.length,key.value.length);
    key.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
    assert.equal(h.w.document.activeElement,value);
    const checkbox=h.$('[data-param-enabled="0"]');checkbox.focus();checkbox.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
    assert.equal(h.w.document.activeElement,h.$('[data-param-enabled="1"]'));
  } finally { await h.close(); }
});

test('Header rows reorder with the same pointer-handle path as parameters', async () => {
  const h=await harness();
  try {
    h.click('[data-builder="Headers"]');
    h.click('[data-header-key="0"]');
    const key=h.$('[data-header-key="0"]');key.value='X-One';key.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    const value=h.$('[data-header-value="0"]');value.value='one';value.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    await settle();
    const add=h.$('.key-table .text-button');add.click();
    const second=h.$('[data-header-key="1"]');second.value='X-Two';second.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    const secondValue=h.$('[data-header-value="1"]');secondValue.value='two';secondValue.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    await settle();
    const firstRow=h.$('[data-header-key="0"]').closest('.key-row'),secondRow=h.$('[data-header-key="1"]').closest('.key-row');
    [...h.w.document.querySelectorAll('.key-row')].forEach((row,index)=>row.getBoundingClientRect=()=>({left:0,right:500,top:index*32,bottom:index*32+32,width:500,height:32}));
    h.$('.builder-body').getBoundingClientRect=()=>({left:0,right:800,top:0,bottom:600,width:800,height:600});
    const pointer=(target,type,x,y)=>{const event=new h.w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});Object.defineProperty(event,'pointerId',{value:7});target.dispatchEvent(event)};
    pointer(firstRow.querySelector('.row-drag-handle'),'pointerdown',8,16);pointer(h.w.document,'pointermove',450,62);assert.ok(secondRow.classList.contains('key-drop-after'));pointer(h.w.document,'pointerup',450,62);
    assert.equal(h.$('[data-header-key="0"]').value,'X-Two');assert.equal(h.$('[data-header-value="0"]').value,'two');
  } finally { await h.close(); }
});

test('Timing details show response phases and send options copy the current request as cURL', async () => {
  const h=await harness();
  try {
    h.click('#send');await settle();h.click('[data-show-timing]');
    assert.match(h.$('.response-timing').textContent,/9 ms/);assert.match(h.$('.response-timing').textContent,/5 ms/);assert.match(h.$('.response-timing').textContent,/14 ms/);
    h.click('#sendMenuButton');h.click('#copyCurl');await settle();
    assert.match(h.clipboard[0],/--url 'https:\/\/example\.test\/path\?a=1&b=2'/);
    h.click('[data-view="history"]');assert.equal(h.$('#sidebarFilter').getAttribute('placeholder'),'Request name, URL, or method');
  } finally { await h.close(); }
});
