import { test, expect, site } from './isolated.js';

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function geometry(page) {
  return page.getByTestId('kaspa-eater').evaluate(el => {
    const disc = el.getBoundingClientRect();
    const hero = document.querySelector('.covex-first-screen');
    const covered = [];
    for (const node of hero.querySelectorAll('h1, .lede')) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const range = document.createRange();
        for (let i = 0; i < text.length; i++) {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          const r = range.getBoundingClientRect();
          if (r.right > disc.left && r.left < disc.right && r.top < disc.bottom && r.bottom > disc.top) {
            covered.push(text.data[i]);
          }
        }
      }
    }
    return {
      x: Math.round(disc.x), y: Math.round(disc.y), width: disc.width,
      inViewport: disc.left >= 0 && disc.top >= 0 && disc.right <= innerWidth && disc.bottom <= innerHeight,
      covered: covered.join(''), paused: el.dataset.dagPaused, eaten: el.dataset.eatenCount,
      flying: el.querySelectorAll('[data-fiat]').length,
      moving: el.getAnimations({subtree:true}).filter(a => a.playState === 'running').length,
    };
  });
}

test('P1b · the reduced-motion Home disc stays clear of the headline after desktop resizes', async ({page}, info) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:1024,height:768});
  await page.goto(site);
  await expect(page.locator('.covex-first-screen h1')).toBeVisible();
  await expect(page.locator('.covex-first-screen .lede')).toBeVisible();
  await expect(page.getByTestId('kaspa-eater')).toBeVisible();
  await settle(page);
  const initial = await geometry(page);
  const held = {covered:'', inViewport:true, paused:'1', eaten:'0', flying:0, moving:0};
  expect(initial).toMatchObject(held);
  for (const [width,height] of [[1600,900],[1920,1080],[1024,768]]) {
    await page.setViewportSize({width,height});
    await settle(page);
    expect.soft(await geometry(page)).toMatchObject(held);
    // Font sizing can settle a few frames after the viewport change.
    await page.waitForTimeout(150);
    const first = await geometry(page);
    // Keep the entire sequence above the mobile breakpoint. A late position
    // change or a motion restart can be masked by a fresh mount.
    await page.waitForTimeout(1100);
    const after = await geometry(page);
    console.log(info.project.name, width, height, after);
    await page.screenshot({path:info.outputPath('home-'+width+'.png')});
    expect.soft(after).toMatchObject(held);
    expect.soft(first).toEqual(after);
    if (width===1024) expect.soft(after).toEqual(initial);
    else expect.soft(after.x).toBeGreaterThan(initial.x);
  }
  expect(await page.evaluate(()=>localStorage.getItem('covex.dag.paused'))).toBeNull();
});

test('P1b · a remembered pause survives quick desktop resizes and a mobile round trip', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.addInitScript(()=>localStorage.setItem('covex.dag.paused','1'));
  await page.setViewportSize({width:1024,height:768});
  await page.goto(site);
  const disc = page.getByTestId('kaspa-eater');
  await expect(disc).toHaveAttribute('data-dag-paused','1');
  await expect(page.locator('.covex-first-screen h1')).toBeVisible();
  await settle(page);
  for (const [width,height] of [[1600,900],[1024,768],[1920,1080]]) {
    await page.setViewportSize({width,height});
    await settle(page);
    expect(await geometry(page)).toMatchObject({covered:'',inViewport:true,paused:'1',moving:0,flying:0,eaten:'0'});
  }
  await page.setViewportSize({width:390,height:844});
  await expect(disc).toHaveCount(0);
  await page.setViewportSize({width:1600,height:900});
  await expect(disc).toBeVisible();
  await settle(page);
  expect(await geometry(page)).toMatchObject({covered:'',inViewport:true,paused:'1',moving:0,flying:0,eaten:'0'});
  expect(await page.evaluate(()=>localStorage.getItem('covex.dag.paused'))).toBe('1');
  await page.getByRole('button',{name:'Continue the live BlockDAG'}).click();
  await expect(disc).toHaveAttribute('data-dag-paused','0');
  await expect.poll(async()=>Number(await disc.getAttribute('data-eaten-count'))).toBeGreaterThan(0);
  await page.getByRole('button',{name:'Pause the live BlockDAG'}).click();
  await expect(disc).toHaveAttribute('data-dag-paused','1');
  await page.getByRole('navigation',{name:'Project shortcuts'}).getByRole('link',{name:'Explore events'}).click();
  await expect(page).toHaveURL(site+'/explore');
  await expect(disc).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(site+'/');
  await expect(disc).toBeVisible();
  await settle(page);
  expect(await geometry(page)).toMatchObject({covered:'',inViewport:true,paused:'1',moving:0,flying:0,eaten:'0'});
});
