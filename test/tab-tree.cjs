const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
async function run(api, { until, ready, passed, delay }) {
  const initial = new Set(api.pages.keys());
  const shellCommand = (name, payload) => api.win.webContents.executeJavaScript(`window.still.command(${JSON.stringify(name)},${JSON.stringify(payload)})`);
  try {
    const root = api.createTab('still://check/'); await ready(root);
    await root.view.webContents.executeJavaScript("window.open('still://check/?child=1','_blank');undefined", true);
    const child = await until(() => [...api.pages.values()].find(tab => tab.parentId === root.id), 'popup becomes a child'); await ready(child);
    await child.view.webContents.executeJavaScript("window.open('still://check/?grandchild=1','_blank');undefined", true);
    const grandchild = await until(() => [...api.pages.values()].find(tab => tab.parentId === child.id), 'nested popup becomes a grandchild'); await ready(grandchild);
    const independent = api.createTab('still://home/');
    assert.equal(independent.parentId, null);
    passed('Links opened in new windows retain parent/child ancestry; independent tabs stay at the root');

    api.attachView(grandchild);
    const bounds = grandchild.view.getBounds();
    const hover = await api.win.webContents.executeJavaScript("(() => {const r=document.getElementById('toggle-tab-tree').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    api.win.webContents.sendInputEvent({ type: 'mouseMove', ...hover });
    await until(() => api.snapshot().tree.visible, 'hover opens tab tree');
    const tree = api.getTreeView(), wc = tree.webContents;
    await until(() => wc.executeJavaScript(`!!document.getElementById('tab-${grandchild.id}')`), 'tree rows rendered');
    await wc.executeJavaScript("document.getElementById('panel').dispatchEvent(new MouseEvent('mouseenter'))");
    assert.deepEqual(grandchild.view.getBounds(), bounds);
    assert.equal(api.win.contentView.children.at(-1), tree);
    assert.equal(await wc.executeJavaScript('typeof require'), 'undefined');
    assert.equal(await wc.executeJavaScript(`document.getElementById('tab-${grandchild.id}').getAttribute('aria-level')`), '3');
    passed('Hover opens a sandboxed overlay above the website without resizing it; nested branches render at the correct depth');

    const treeCommand = (name, payload) => wc.executeJavaScript(`window.still.command(${JSON.stringify(name)},${JSON.stringify(payload)})`);
    await treeCommand('tree-collapse', child.id);
    await until(() => wc.executeJavaScript(`!document.getElementById('tab-${grandchild.id}')`), 'subbranch collapsed');
    assert.equal(api.pages.has(grandchild.id), true);
    await wc.executeJavaScript(`document.querySelector('#tab-${child.id} > .node-row .disclosure').click()`);
    await until(() => wc.executeJavaScript(`!!document.getElementById('tab-${grandchild.id}')`), 'subbranch expanded through UI');
    await wc.executeJavaScript(`document.querySelector('#tab-${root.id} > .node-row .node-main').click()`);
    await until(() => api.getActive().id === root.id, 'tree row switches active page');
    assert.equal(api.snapshot().tree.visible, true);
    assert.equal(api.win.contentView.children.at(-1), tree);
    passed('Subbranches collapse without closing tabs; selecting a tree row switches pages while retaining the overlay');

    await wc.executeJavaScript(`document.getElementById('search').value='grandchild=1';document.getElementById('search').dispatchEvent(new Event('input'))`);
    assert.equal(await wc.executeJavaScript(`!!document.getElementById('tab-${root.id}')&&!!document.getElementById('tab-${child.id}')&&!!document.getElementById('tab-${grandchild.id}')`), true);
    await wc.executeJavaScript("document.getElementById('search').value='';document.getElementById('search').dispatchEvent(new Event('input'))");
    await treeCommand('tree-pin');
    await treeCommand('tree-hold', false); await delay(450);
    assert.equal(api.snapshot().tree.visible, true);
    await treeCommand('tree-pin'); await treeCommand('tree-hold', false);
    await until(() => !api.snapshot().tree.visible, 'unpin and mouse leave dismiss tree');
    api.cycleTab(1); assert.equal(api.snapshot().tree.visible, false);
    passed('Search preserves ancestors; pinning keeps the tree open; Ctrl+Tab keeps normal behavior without automatic popups');

    api.closeTab(child.id);
    assert.equal(api.pages.has(grandchild.id), true); assert.equal(grandchild.parentId, root.id);
    const privateRoot = api.createPrivateTab('still://check/'); await ready(privateRoot);
    await privateRoot.view.webContents.executeJavaScript("window.open('still://check/?private-child=1','_blank');undefined", true);
    const privateChild = await until(() => [...api.pages.values()].find(tab => tab.parentId === privateRoot.id), 'private child'); await ready(privateChild);
    assert.equal(privateChild.privateContext, privateRoot.privateContext);
    const invalidParent = api.createTab('still://home/', { parentId: privateRoot.id }); assert.equal(invalidParent.parentId, null);
    api.showTree();
    await until(() => wc.executeJavaScript("document.querySelectorAll('.group-title').length===2"), 'regular/private tree groups');
    const content = await wc.executeJavaScript("({width:innerWidth,scroll:document.documentElement.scrollWidth,panel:document.getElementById('panel').getBoundingClientRect().toJSON()})");
    assert.ok(content.panel.x >= 0 && content.panel.right <= content.width && content.scroll <= content.width);
    passed('Closing a parent reparents live children; private branches stay in a separate session and group');
    await delay(400);
    fs.writeFileSync(path.join(api.testOutput || path.join(__dirname, '..', 'test-results'), 'tab-tree.png'), (await wc.capturePage()).toPNG());
    await shellCommand('tree-close');
    assert.equal(api.snapshot().tree.visible, false);
  } finally {
    api.closeTree();
    for (const tab of [...api.pages.values()].reverse()) if (!initial.has(tab.id)) api.closeTab(tab.id);
    await api.waitPrivateCleanup();
  }
}
module.exports = { run };
