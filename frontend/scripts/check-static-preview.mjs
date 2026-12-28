// Verify the browser's real document parser against a local, inert preview.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await {chromium,firefox,webkit}[engine].launch({
    executablePath:engine === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    // The host comes from the in-memory route below. Playwright's service
    // worker shim itself throws on every opaque sandbox, so use a fresh page.
    const page = await browser.newPage();
    const unexpected = [], errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method()==='GET' && url.origin==='http://localhost') {
        if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'});
        if (['/localPreview.js','/ideLifecycle.js'].includes(url.pathname)) {
          const path = fileURLToPath(new URL('../src/pages/studio-ide'+url.pathname,import.meta.url));
          return route.fulfill({path,contentType:'text/javascript'});
        }
      }
      unexpected.push([request.method(),url.pathname]);
      return route.abort();
    });
    await page.goto('http://localhost/');
    await page.evaluate(async () => {
      const { previewDocument } = await import('/localPreview.js');
      const html = '<!doctype html><html lang="ar" dir="rtl" data-mode="night"><head>'+
        '<style>html[data-mode=night] body.night { color:rgb(8, 41, 78) }</style></head>'+
        '<body class="night" id="panel" onload="this.remove()">'+
        '<img src="https://example.invalid/blocked" srcset="https://example.invalid/other 1x">'+
        '<img src=https://example.invalid/unquoted><a href="/away">Read</a>'+
        '<button onclick="this.remove()">Update</button><script>document.body.innerText="Ran"</script>'+
        '<iframe src="https://example.invalid/frame"></iframe></body></html>';
      const rendered = previewDocument({'index.html':{text:html}},'index.html','');
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox','');
      frame.srcdoc = rendered.srcDoc;
      document.querySelector('main').appendChild(frame);
    });
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('button')).toBeDisabled();
    await expect(frame.locator('a')).not.toHaveAttribute('href',/.+/);
    await expect(frame.locator('script,iframe,[onclick],[onload]')).toHaveCount(0);
    await expect(frame.locator('html')).toHaveAttribute('lang','ar');
    await expect(frame.locator('body')).toHaveAttribute('id','panel');
    await expect(frame.locator('body')).toHaveCSS('direction','rtl');
    await expect(frame.locator('body')).toHaveCSS('color','rgb(8, 41, 78)');
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    console.log(engine,'inert preview retains direction, language and styling with no external requests');
  } finally { await browser.close(); }
}
