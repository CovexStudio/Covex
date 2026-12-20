// Run through check-wallet-account.mjs --library with an isolated provider.
import assert from 'node:assert/strict';
export async function verifyLibrary({page,origin,engine,button,menu,other,address,shot,settle,status,widths}) {
  const header=page.locator('.site-header');
  const studio=header.locator('a[href="/studio"]').first();
  const picker=page.getByTestId('ide-picker');
  const id='baab8c69'+'24'.repeat(25)+'16e29b';
  const base={covenant_id:id,txid:'43'.repeat(32),index:0,owner:address,contract:'SixRotate',
    sompi:'20000000',saved_at:1797753600000,submission:'confirmed',network:'mainnet'};
  const data=rows=>page.evaluate(list=>{
    localStorage.setItem('covex:my-covenants',JSON.stringify(list));
    window.dispatchEvent(new Event('covex:studio-projects'));
  },rows);
  const screens=[...new Set([...widths,393,820])].sort((a,b)=>a-b);
  const resize=async width=>{
    await page.setViewportSize({width,height:width===568?320:width<600?844:960});
    await settle();
  };
  await resize(1440);
  assert.equal(await studio.count(),0);
  await data([{...base,owner:other,contract:'OtherAccount'}]);
  await page.goto(origin+'/studio');
  await picker.waitFor();
  await button.waitFor();
  await page.getByText('Open Build',{exact:true}).waitFor();
  assert.equal(await studio.count(),0);
  assert.doesNotMatch(await picker.innerText(),/Other account/);
  await shot('ineligible');
  await picker.getByText('Open Build',{exact:true}).click();
  await page.getByRole('button',{name:'Raw script',exact:true}).click();
  const input=page.getByTestId('build-editor-input');
  await input.fill('OpTrue');
  await page.getByRole('button',{name:'Compile',exact:true}).click();
  await studio.waitFor();
  await studio.click();
  await picker.getByText('Awaiting funding').waitFor();
  assert.equal(await picker.locator('a[href^="/studio/w/"]').count(),0);
  await shot('compiled');
  await page.reload();
  await picker.getByText('Continue in Build').click();
  await input.waitFor();
  assert.equal(await input.inputValue(),'OpTrue');
  await data([{...base,project_id:'0'.repeat(32),source:'OpTrue'}]);
  await studio.click();
  const project=picker.locator('.studio-project').first();
  await project.getByText('Six rotate').waitFor();
  assert.equal(await picker.locator('input[type=search]').count(),0);
  assert.match(await project.innerText(),/0\.2 KAS/);
  assert.equal(await project.getByText('Open in Studio').getAttribute('href'),'/studio/w/'+id);
  await project.getByLabel('Copy covenant ID').click();
  assert.equal(await page.evaluate(()=>window.copied),id);
  const layout=async label=>{
    for(const width of screens) {
      await resize(width);
      const issues=await page.evaluate(()=>{
        const els=[...document.querySelectorAll('.project-list, .studio-project, .project-info, .project-actions a,.studio-project h2,.site-header,.library-tools, .library-tools label')];
        return els.filter(el=>el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1)
          .map(el=>[el.className,el.clientWidth,el.scrollWidth]);
      });
      assert.deepEqual(issues,[],label+' '+width+JSON.stringify(issues));
      await shot(label+width);
    }
  };
  await page.reload();await project.getByText('Six rotate').waitFor();
  await layout('single');
  await resize(1440);
  assert.equal(await picker.getByRole('heading',{level:1}).innerText(),'Studio');
  await project.getByText('Open in Studio').click();
  const canvas=page.getByTestId('ide-canvas');
  await canvas.waitFor();
  await canvas.locator('.desk-library button').first().click();
  const visibility=canvas.getByLabel('Layer visibility by screen width');
  await visibility.selectOption('compact');
  await shot('responsive-layer');
  const layoutButton=name=>page.getByRole('group',{name:'Workspace layout'}).getByRole('button',{name,exact:true});
  await layoutButton('Preview').click();
  const staticFrame=page.locator('iframe[title="How your page looks, scripts off"]');
  await staticFrame.waitFor();
  assert.equal(await staticFrame.getAttribute('sandbox'),'');
  const layer=staticFrame.contentFrame().getByText('Your words',{exact:true});
  await layer.waitFor({state:'attached'});
  for(const name of ['Desktop','Phone','Tablet']){
    await page.getByRole('radio',{name,exact:true}).click();
    await layer.waitFor({state:name==='Phone'?'visible':'hidden'});
    await shot('preview-'+name);
  }
  await layoutButton('Code').click();
  await layoutButton('Design').click();
  await canvas.getByRole('button',{name:'Undo',exact:true}).click();
  assert.equal(await visibility.inputValue(),'all');
  await canvas.getByRole('button',{name:'Redo',exact:true}).click();
  assert.equal(await visibility.inputValue(),'compact');
  await page.reload();
  await canvas.waitFor();
  await canvas.locator('.cvs-layer-name').first().click();
  assert.equal(await visibility.inputValue(),'compact');
  await page.goto(origin+'/studio');
  await picker.waitFor();
  await project.frameLocator('iframe').locator('.cvx-canvas').waitFor();
  await shot('draft');
  const details = project.getByRole('button',{name:/Details for/});
  assert.equal((await details.innerText()).trim(),'Details');
  assert.equal(await details.getAttribute('aria-expanded'),'false');
  await details.focus();
  await page.keyboard.press('Enter');
  assert.equal(await details.getAttribute('aria-expanded'),'true');
  assert.equal(await project.locator('.project-detail code').textContent(), id);
  await project.getByText('Archive in this browser').click();
  await project.getByText('Archived',{exact:true}).waitFor();
  await project.getByText('Restore project').click();
  await project.getByText('Archived',{exact:true}).waitFor({state:'detached'});
  assert.equal(await picker.locator('input[type=search]').count(),0);
  await resize(390);
  await page.getByRole('button',{name:'Open menu'}).click();
  await page.locator('#mobile-nav-drawer a[href="/studio"]').waitFor();
  await shot('mobile-menu');
  await page.keyboard.press('Escape');
  await picker.getByText('Add covenant').click();
  await page.getByLabel('Covenant ID',{exact:true}).fill('bad ID');
  await page.getByRole('button',{name:'Open',exact:true}).click();
  await picker.getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(key=>localStorage.setItem('covex:studio-draft:'+key,JSON.stringify({
    files:{'index.html':'<body style="color:mintcream;background:#214345;font:38px system-ui">My saved interface<script>top.location="/unexpected"</script></body>'}
  })),id);
  await page.reload();await project.locator('iframe').waitFor();
  assert.equal(await project.locator('iframe').getAttribute('sandbox'),'');
  await project.frameLocator('iframe').getByText('My saved interface').waitFor();
  assert.equal(new URL(page.url()).pathname,'/studio');
  const names=['Aurora vault','Weekend treasury','Shared escrow','Amber release','Turn based game'];
  const list=Array.from({length:128},(_,i)=>({...base,contract:'Project'+i,project_name:i===1?'Extraordinary'.repeat(7):names[i%5]+' '+i,
    covenant_id:(i+1).toString(16).padStart(64,'0'),submission:i%2?'accepted':'confirmed',saved_at:base.saved_at+i}));
  list.push({...base,project_id:'0'.repeat(32),source:'OpTrue'});
  for(const count of [2,10]){
    await data([...list.slice(0,count-1),list.at(-1)]);
    await picker.locator('.studio-project').nth(count-1).waitFor();
    assert.equal(await picker.locator('.studio-project').count(),count);
    await resize(count===2?820:393);
    await shot('collection-'+count);
  }
  await data(list);
  await picker.locator('.studio-project').nth(11).waitFor();
  await picker.getByRole('searchbox').waitFor();
  assert.equal(await picker.locator('.studio-project').count(),12);
  await picker.getByRole('button',{name:'Next'}).click();
  await picker.getByText('2 of 11').waitFor();
  await picker.getByLabel('Project status').selectOption({label:'Pending confirmation'});
  assert.equal(await picker.locator('.project-list').getByText('Funded',{exact:true}).count(),0);
  await picker.getByLabel('Project status').selectOption('');
  await picker.getByRole('searchbox').fill('Extraordinary');
  await picker.getByText('Extraordinary'.repeat(7)).waitFor();
  await resize(320);
  const title=picker.getByText('Extraordinary'.repeat(7));
  assert(await title.evaluate(e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth));
  await shot('long-name');
  await picker.getByRole('searchbox').fill('');
  await layout('multi');
  await button.click();
  await menu.getByRole('button',{name:'Switch account'}).click();
  await menu.getByRole('button',{name:'Disconnect to switch'}).click();
  const reconnect=page.getByRole('dialog',{name:'Connect Wallet'});
  await reconnect.waitFor();
  await page.evaluate(next=>{window.next=next;window.reading={available:'1100000000'};},other);
  await reconnect.locator('[data-wallet-id="Covex"]').tap();
  await status('11 KAS');
  await picker.getByText('Open Build',{exact:true}).waitFor();
  assert.equal(await picker.locator('.studio-project').count(),0);
  assert.equal(await studio.count(),0);
  await picker.getByText('Add covenant').click();
  await page.getByLabel('Covenant ID',{exact:true}).fill(id);
  await page.getByRole('button',{name:'Open',exact:true}).click();
  await page.waitForURL(origin+'/studio/w/'+id);
  await status('11 KAS');
  await page.getByText(/Connect the account and network/).waitFor();
  assert.equal(await page.getByTestId('ide-canvas').count(),0);
  console.log(engine,'wallet association, reload, copy, inert preview, single and multi at',screens.length,'widths, pagination and account isolation passed');
}
