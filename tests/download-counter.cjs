/* Browser checks. --live downloads only the three approved public site assets. */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const live = process.argv.includes('--live');
const shots = process.env.COUNTER_SHOTS_DIR;
const siteRepo = 'marklkasdorf-del.github.io';
const currentApps = [['wave','Wave'],['ltfi','LTFI'],['watchdog','Watchdog']].map(([slug,name]) => {
  const feed = fs.readFileSync(path.join(root,'updates',`${slug}.xml`),'utf8');
  const match = feed.match(/<sparkle:shortVersionString>([^<]+)<\/sparkle:shortVersionString>/);
  assert.ok(match, `Missing current version in ${slug} feed`);
  return [slug,name,match[1]];
});
const logs = [];
const expectedHttpErrors = [];
let passed = 0;
function asset(name, n) { return {name, state: 'uploaded', download_count: n}; }
function release(tag, items) { return {tag_name: tag, draft: false, assets: items}; }
const fixture = [
  release('wave-v1.5.0', [asset('Wave-1.5.0.dmg', 12), asset('Wave.zip', 999)]),
  release('wave-v1.4.0', [asset('Wave-1.4.0.dmg', 3)]),
  release('ltfi-v1.6.0', [asset('LTFI-1.6.0.dmg', 7)]),
  release('watchdog-v1.0.0', [asset('Watchdog-1.0.0.dmg', 0)]),
  {...release('wave-v9.0.0', [asset('Wave-9.0.0.dmg', 88)]), draft: true},
  release('unrelated', [asset('Wave-1.5.0.dmg', 100)])
];
const other = [release('v1.6.0', [asset('LTFI-1.6.0.dmg', 21)])];
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function server() {
  return http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    let file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
    const mime = {'.html':'text/html', '.js':'text/javascript', '.png':'image/png', '.jpg':'image/jpeg', '.mp4':'video/mp4'};
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    const stream = fs.createReadStream(file); stream.pipe(res); res.on('close', () => stream.destroy());
  });
}
(async () => {
  const srv = server(); await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch({headless:true});
  const contexts = [];
  async function fresh(options = {}) {
    const context = await browser.newContext(options); contexts.push(context);
    const page = await context.newPage();
    page.expectedFailures = new Set();
    page.on('pageerror', e => logs.push({type:'pageerror', text:e.message}));
    page.on('console', m => { if (m.type() === 'error') {
      const known = page.expectedFailures.has(m.location().url) && /status of (403|429)/.test(m.text());
      (known ? expectedHttpErrors : logs).push({type:'console', text:m.text()});
    } });
    return {context, page};
  }
  async function mock(page, handler) {
    await page.route('https://api.github.com/repos/marklkasdorf-del/**', async route => {
      const url = new URL(route.request().url());
      const data = handler ? await handler(url) : (url.pathname.includes(siteRepo) ? fixture : other);
      if (data === 'abort') return route.abort();
      if (data && data.status) { page.expectedFailures.add(route.request().url()); return route.fulfill({status:data.status, contentType:'application/json', body:JSON.stringify({message:'rate limit'})}); }
      return route.fulfill({contentType:'application/json', body:JSON.stringify(data)});
    });
  }
  async function loaded(page) { await page.waitForFunction(() => !document.querySelector('#refresh').disabled); }
  async function test(name, fn) { await fn(); passed++; console.log(`PASS ${name}`); }
  try {
    await test('multi-version totals, DMG filtering, separate repo and noindex', async () => {
      const {page} = await fresh(); await mock(page); await page.goto(base+'/stats/'); await loaded(page);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '15');
      assert.equal(await page.locator('[data-app=ltfi] .total').innerText(), '7');
      assert.equal(await page.locator('[data-app=watchdog] .total').innerText(), '0');
      assert.equal(await page.locator('#ltfi-repo-count').innerText(), '21');
      assert.equal(await page.locator('[data-app=wave] .versions li').count(), 2);
      assert.match(await page.locator('meta[name=robots]').getAttribute('content'), /noindex/);
      assert.equal(await page.locator('script[src^="http"]').count(), 0);
      assert.deepEqual(await page.context().cookies(), []);
    });
    await test('five-minute cache and expiry', async () => {
      const {page} = await fresh(); let requests = 0;
      await mock(page, url => { requests++; return url.pathname.includes(siteRepo) ? fixture : other; });
      await page.goto(base+'/stats/'); await loaded(page); assert.equal(requests, 2);
      await page.reload(); await loaded(page); assert.equal(requests, 2);
      await page.locator('#refresh').click(); await loaded(page); assert.equal(requests, 2);
      await page.evaluate(() => { for (let i=0;i<sessionStorage.length;i++) { const key=sessionStorage.key(i);const data=JSON.parse(sessionStorage.getItem(key));data.at=Date.now()-301000;sessionStorage.setItem(key,JSON.stringify(data)); } });
      await page.reload(); await loaded(page); assert.equal(requests, 4);
    });
    await test('rate limit with no cache leaves unavailable counts', async () => {
      const {page} = await fresh(); await mock(page, () => ({status:403}));
      await page.goto(base+'/stats/'); await loaded(page);
      assert.match(await page.locator('#status').innerText(), /try again in a bit/);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '—');
      assert.match(await page.locator('#ltfi-repo-status').innerText(), /try again in a bit/);
    });
    await test('expired cache remains labeled when API fails', async () => {
      const {page} = await fresh(); let fail = false;
      await mock(page, url => fail ? {status:429} : (url.pathname.includes(siteRepo) ? fixture : other));
      await page.goto(base+'/stats/'); await loaded(page);
      await page.evaluate(() => { for (let i=0;i<sessionStorage.length;i++) { const key=sessionStorage.key(i);const data=JSON.parse(sessionStorage.getItem(key));data.at=Date.now()-301000;sessionStorage.setItem(key,JSON.stringify(data)); } });
      fail = true; await page.reload(); await loaded(page);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '15');
      assert.match(await page.locator('#status').innerText(), /Saved counts.*try again in a bit/);
    });
    await test('blocked storage still loads counts', async () => {
      const {context, page} = await fresh();
      await context.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {get(){throw new Error('blocked');}}));
      await mock(page); await page.goto(base+'/stats/'); await loaded(page);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '15');
    });
    await test('pagination retains old versions', async () => {
      const {page} = await fresh(); const first = Array.from({length:100}, (_, i) => release('other-'+i, []));
      await mock(page, url => url.pathname.includes(siteRepo) ? (url.searchParams.get('page')==='1' ? first : fixture) : other);
      await page.goto(base+'/stats/'); await loaded(page);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '15');
    });
    await test('empty release list is a real zero; malformed response is unavailable', async () => {
      const {page} = await fresh(); await mock(page, () => []); await page.goto(base+'/stats/'); await loaded(page);
      assert.equal(await page.locator('[data-app=wave] .total').innerText(), '0');
      assert.match(await page.locator('[data-app=wave] .versions').innerText(), /No published/);
      const second = await fresh(); await mock(second.page, () => ({message:'bad data'}));
      await second.page.goto(base+'/stats/'); await loaded(second.page);
      assert.match(await second.page.locator('#status').innerText(), /try again in a bit/);
    });
    for (const width of [1440,390]) {
      for (const scheme of ['light','dark']) {
        await test(`${width}px ${scheme} layout and system theme`, async () => {
          const {page} = await fresh({viewport:{width,height:900},colorScheme:scheme}); await mock(page);
          await page.goto(base+'/stats/'); await loaded(page);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
          assert.equal(bg, scheme==='dark' ? 'rgb(23, 23, 24)' : 'rgb(255, 255, 255)');
        });
      }
    }
    if (live) {
      for (const width of [1440,390]) {
        await test(`real API at ${width}px`, async () => {
          const {page} = await fresh({viewport:{width,height:900},colorScheme:width===390?'dark':'light'});
          await page.goto(base+'/stats/'); await loaded(page);
          assert.match(await page.locator('#status').innerText(), /Updated at/);
          for (const [slug,,version] of currentApps) {
            assert.equal(await page.locator(`[data-app="${slug}"] .versions a[href$="/${slug}-v${version}"]`).count(), 1);
          }
          assert.match(await page.locator('#ltfi-repo-count').innerText(), /^\d[\d,]*$/);
          if (shots) { fs.mkdirSync(shots,{recursive:true}); await page.screenshot({path:path.join(shots,`stats-${width}.png`),fullPage:true}); }
        });
        for (const [slug,name,version] of currentApps) {
          await test(`actual ${name} download and existing UI at ${width}px`, async () => {
            const {page} = await fresh({viewport:{width,height:900}}); await page.goto(`${base}/#${slug}`);
            const link = page.locator(`[data-app-download="${slug}"]`);
            assert.equal(await link.getAttribute('href'), `https://github.com/marklkasdorf-del/${siteRepo}/releases/download/${slug}-v${version}/${name}-${version}.dmg`);
            const [download] = await Promise.all([page.waitForEvent('download',{timeout:60000}),link.click()]);
            assert.equal(download.suggestedFilename(), `${name}-${version}.dmg`);
            const file = await download.path(); assert.equal(await download.failure(), null);
            assert.equal(hash(fs.readFileSync(file)), hash(fs.readFileSync(path.join(root,'downloads',`${name}-${version}.dmg`))));
            if (slug==='wave') {
              await page.waitForURL('**/#wave/install');
              assert.equal(await page.locator('.sheet').isVisible(), true);
              if (shots) await page.screenshot({path:path.join(shots,`wave-install-${width}.png`)});
              await page.keyboard.press('Escape'); await page.waitForURL('**/#wave');
            } else assert.equal(new URL(page.url()).hash, '#'+slug);
          });
        }
      }
    }
    assert.deepEqual(logs, [], 'Browser console/page errors');
    const report = {passed,live,console_errors:logs,expected_mock_http_errors:expectedHttpErrors,test_downloads:live?{Wave:2,LTFI:2,Watchdog:2}:{},screenshots:shots || null};
    console.log(JSON.stringify(report));
    if (shots) fs.writeFileSync(path.join(shots,'browser-results.json'),JSON.stringify(report,null,2)+'\n');
  } finally {
    for (const context of contexts) await context.close();
    await browser.close(); srv.closeAllConnections(); await new Promise(resolve => srv.close(resolve));
  }
})().catch(e => {console.error(e);process.exitCode=1;});
