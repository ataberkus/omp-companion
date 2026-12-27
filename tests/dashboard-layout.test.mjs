import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

async function dashboard(t) {
  const { dir, dataDir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  await mkdir(dataDir, { recursive:true });
  const projects = ['alpha', 'beta'].map(id => ({id, name:id, path:join(dir,id)}));
  for (const project of projects) await mkdir(project.path);
  const at = new Date().toISOString();
  const text = '| Status | Component | Platform | Compatibility |\n| --- | --- | --- | --- |\n| Ready | Desktop | Windows | Complete |';
  const sessions = projects.map(({id,path}) => ({id, projectId:id, title:id, cwd:path, status:'paused',
    messages:[{id:'reply',role:'assistant',text,at}],updatedAt:at,createdAt:at}));
  await writeFile(join(dataDir,'workspace.json'), JSON.stringify({projects,sessions,ui:{groupOrder:projects.map(p=>p.path)}}));
  const app = await createCompanion({omp:fakeOmp(),tailscale:async()=>({name:'pc.test.ts.net',ips:['100.66.10.10']})});
  app.server.listen(0,'127.0.0.1');
  await once(app.server,'listening');
  return async phone => {
    const page = await browser.newPage({viewport:phone?{width:393,height:800}:{width:1290,height:900},hasTouch:phone,isMobile:phone});
    page.setDefaultTimeout(10000);
    await page.addInitScript(token => {
      localStorage.setItem('omp-group-by','project');
      sessionStorage.setItem('omp-web-token',token);
    },app.token);
    // Catalog and CLI discovery are independent of these interactions.
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (['/api/state','/api/stream-ticket','/api/ui','/api/devices','/api/devices/revoke','/api/tailscale'].includes(path)) return route.continue();
      return route.fulfill({json:{models:[],sessions:[],settings:[],plugins:[],commands:[],jobs:[]}});
    });
    await page.goto('http://127.0.0.1:'+app.server.address().port+'/#/s/alpha');
    await page.locator('#thread table').waitFor();
    return page;
  };
}

test('dashboard controls and responsive layout in Chromium', { timeout:60000 }, async t => {
  const open = await dashboard(t);
  for (const phone of [false,true]) {
    const page = await open(phone);
    const thread = await page.evaluate(() => {
      const cell = document.querySelector('#thread td'), table = cell.closest('table'), scroller = table.parentElement;
      return {
        overflow:getComputedStyle(cell).overflowWrap, fontSize:getComputedStyle(cell).fontSize,
        width:cell.getBoundingClientRect().width, scrollable:scroller.scrollWidth > scroller.clientWidth,
      };
    });
    if (phone) {
      await page.getByRole('link',{name:'Back to the inbox'}).click();
      await page.locator('#tabbar').getByRole('button',{name:'Sessions'}).click();
    }
    await page.locator('#list .group-head.project').first().waitFor();
    const style = await page.evaluate(() => {
      const more = document.querySelector('.item-row .row-more'), pin = document.querySelector('.item-row .pin');
      return {
        sidebar:getComputedStyle(more).display, pin:getComputedStyle(pin).display, moreHeight:more.offsetHeight,
        view:document.querySelector('#viewBtn').offsetHeight, group:document.querySelector('.group-head .group-new').offsetHeight,
        viewport:document.documentElement.clientWidth, pageWidth:document.documentElement.scrollWidth,
      };
    });
    assert.equal(thread.overflow,phone?'break-word':'anywhere');
    assert.equal(thread.fontSize,'13.5px');
    assert.equal(thread.scrollable,phone);
    assert.equal(style.pageWidth,style.viewport);
    assert.equal(style.sidebar==='none',!phone);
    assert.equal(style.pin==='none',phone);
    if (phone) {
      assert.ok(thread.width >= 7 * parseFloat(thread.fontSize));
      assert.ok(style.moreHeight >= 44 && style.view >= 44 && style.group >= 44);
      await page.close();
      continue;
    }
    const groups = page.locator('#list .group-head.project');
    const order = () => groups.locator('[data-group]').evaluateAll(nodes=>nodes.map(n=>n.dataset.group));
    const original = await order();
    assert.equal(original.length,2);
    const saved = page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ui' && r.request().method()==='POST');
    await groups.last().dragTo(groups.first(),{targetPosition:{x:10,y:2}});
    assert.ok((await saved).ok());
    assert.deepEqual(await order(), original.reverse());
    await page.route('**/__desktop/browser/*', route => route.fulfill({status:204}));
    await page.evaluate(() => window.ompBrowser({open:true,url:'https://example.org/'}));
    const toolbar = page.getByRole('toolbar',{name:'In-app browser'});
    assert.equal((await toolbar.boundingBox()).height,40);
    for (const action of ['back','forward','reload','external','close']) {
      const sent = page.waitForRequest('**/__desktop/browser/'+action);
      await toolbar.locator('[data-browser='+action+']').click();
      await sent;
    }
    await page.evaluate(() => window.ompBrowser({open:false}));
    assert.equal(await toolbar.count(),0);

    await page.evaluate(() => { location.hash = '/settings'; });
    await page.getByRole('button',{name:'Manage devices'}).click();
    await page.locator('#pairName').fill('Phone');
    await page.locator('#pairCreate').click();
    const svg = page.locator('#pairResult svg');
    await svg.waitFor();
    assert.ok((await svg.locator('path').evaluate(node=>node.getTotalLength()))>500);
    const role = await page.locator('#pairRole').inputValue();
    assert.equal(role,'read');
    const secret = await page.locator('#pairSecret').inputValue();
    assert.ok(secret.length >= 32);
    assert.ok(!page.url().includes(secret));
    await page.getByRole('button',{name:'Revoke',exact:true}).click();
    await page.getByRole('button',{name:'Confirm revoke'}).click();
    await svg.waitFor({state:'detached'});
    await page.close();
  }
});
