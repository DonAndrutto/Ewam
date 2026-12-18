const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {createServer} = require('./server.cjs');
const server = createServer();

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch(process.env.EWAM_BROWSER_PATH ? {executablePath:process.env.EWAM_BROWSER_PATH} : {});
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const settled = () => page.waitForFunction(() => readerReady && parkFrame === 0 && !restoringPosition && pageLayoutFrame === 0);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {type,
    touchPoints:points.map(([x,y,id]) => ({x,y,id,radiusX:3,radiusY:3,force:1}))});
  async function touchListeners() {
    const {result} = await cdp.send('Runtime.evaluate', {expression:'document.getElementById("readingSurface")'});
    const {listeners} = await cdp.send('DOMDebugger.getEventListeners', {objectId:result.objectId});
    return listeners.filter(listener => listener.type.startsWith('touch')).map(listener => ({type:listener.type,passive:listener.passive}));
  }
  async function swipe(from, to, cancel = false) {
    await send('touchStart', [[...from,1]]);
    for (let step=1; step<=5; step++) {
      await send('touchMove', [[from[0]+(to[0]-from[0])*step/5, from[1]+(to[1]-from[1])*step/5, 1]]);
    }
    await send(cancel ? 'touchCancel' : 'touchEnd', []);
    await settled();
  }
  async function pinch(initial, final, sequential = false, cancel = false) {
    const initialPoints = [[195-initial/2,350,1],[195+initial/2,350,2]];
    const finalPoints = [[195-final/2,350,1],[195+final/2,350,2]];
    await send('touchStart', initialPoints.slice(0,1));
    await send('touchStart', initialPoints);
    for (let step=1; step<=5; step++) {
      const gap=initial+(final-initial)*step/5;
      await send('touchMove', [[195-gap/2,350,1],[195+gap/2,350,2]]);
    }
    if (cancel) await send('touchCancel', []);
    else {
      if (sequential) {
        await send('touchEnd', finalPoints.slice(1));
        await send('touchMove', [[320,350,2]]);
      }
      await send('touchEnd', []);
    }
    await settled();
  }
  const position = () => page.evaluate(() => ({section:readingPage.section,index:readingPage.index}));
  try {
    await page.goto('http://127.0.0.1:'+server.address().port+'/Ewam/');
    await settled();
    await page.getByRole('button',{name:'Enter — Ewam Collection',exact:true}).click();
    await page.locator('#welcomeCard').getByRole('button',{name:'Prayer Collection',exact:true}).click();
    await settled();
    assert.deepEqual(await touchListeners(),[],'scroll mode has no custom touch handlers on arrival');
    await page.locator('#btnPage').click();
    assert.equal((await touchListeners()).filter(listener => !listener.passive).length,3,'page mode installs touch handlers once');
    await page.evaluate(() => {readingPage.section=1; readingPage.index=0; layoutReadingPage();});
    await swipe([320,250],[70,250]);
    assert.deepEqual(await position(), {section:1,index:1}, 'left swipe advances once');
    await swipe([70,250],[320,250]);
    assert.deepEqual(await position(), {section:1,index:0}, 'right swipe goes back once');
    await swipe([190,250],[160,250]);
    assert.deepEqual(await position(), {section:1,index:0}, 'short drag is not a page turn');
    await swipe([190,250],[190,450]);
    assert.deepEqual(await position(), {section:1,index:0}, 'vertical gesture is not a page turn');
    await swipe([320,250],[70,250],true);
    assert.deepEqual(await position(), {section:1,index:0}, 'cancelled swipe is ignored');

    // A swipe can start in either half, and the next press is independent.
    await swipe([155,610],[112,635]);
    assert.deepEqual(await position(), {section:1,index:1}, 'short horizontal swipe near the bottom');
    await page.locator('#contentArea').dispatchEvent('click', {detail:1,clientX:112,clientY:635});
    assert.deepEqual(await position(), {section:1,index:1}, 'synthetic click after swipe is ignored');
    await page.touchscreen.tap(145,350);
    assert.deepEqual(await position(), {section:1,index:0}, 'left half immediately after a swipe');
    await page.touchscreen.tap(235,350);
    assert.deepEqual(await position(), {section:1,index:1}, 'right half near the middle');
    await swipe([230,175],[330,180]);
    assert.deepEqual(await position(), {section:1,index:0}, 'right swipe starting on the right');
    await page.touchscreen.tap(370,250);
    assert.deepEqual(await position(), {section:1,index:1});
    await page.evaluate(() => {window.gestureAnchor = captureReadingAnchor();});
    await pinch(160,90,true);
    assert.equal(await page.evaluate(() => state.fontSize),15,'one pinch, one unit');
    const anchorVisible = () => page.evaluate(() => {
      const rect=gestureAnchor.range.getBoundingClientRect();
      const area=document.getElementById('contentArea').getBoundingClientRect();
      return rect.right > area.left && rect.left < area.right && rect.bottom > area.top && rect.top < area.bottom;
    });
    assert.equal(await anchorVisible(),true,'pinch retains the reading character');
    await page.evaluate(() => {window.gestureAnchor = captureReadingAnchor();});
    await pinch(90,200);
    assert.equal(await page.evaluate(() => state.fontSize),16,'one spread, one unit');
    assert.equal(await anchorVisible(),true,'spread retains the reading character');
    await pinch(160,155);
    assert.equal(await page.evaluate(() => state.fontSize),16,'finger jitter does not resize');
    await pinch(160,80,false,true);
    assert.equal(await page.evaluate(() => state.fontSize),16,'cancelled pinch does not resize');

    // Existing source selection and overlays take precedence over gestures.
    await page.evaluate(() => {
      const root=readingPage.anchor.block.querySelector('.tib');
      const range=document.createRange(); range.selectNodeContents(root);
      getSelection().removeAllRanges();getSelection().addRange(range);
    });
    const beforeSelection=await position();
    await swipe([320,250],[70,250]);
    assert.deepEqual(await position(),beforeSelection,'selected text is not paged by dragging');
    await page.evaluate(() => getSelection().removeAllRanges());
    await page.locator('#collectionBtn').click();
    await page.touchscreen.tap(275,520);
    assert.equal(await page.locator('#collectionMenu').isHidden(),true);
    assert.deepEqual(await position(),beforeSelection,'dismissing the collection menu does not turn a page');
    await page.locator('[data-tab="INDEX"]').click();
    const beforeIndex=await position();
    await swipe([320,700],[70,700]);
    assert.deepEqual(await position(),beforeIndex,'index/backdrop touches do not turn pages');
    await page.evaluate(() => closeIndex());

    // Fullscreen page gestures and passage boundaries use the same route.
    await page.evaluate(() => {readingPage.section=1;readingPage.index=readingPage.count-1;showReadingPage();});
    await swipe([320,250],[70,250]);
    assert.deepEqual(await position(),{section:2,index:0},'swipe crosses to the next text');
    await swipe([70,250],[320,250]);
    assert.equal((await position()).section,1,'swipe crosses back to the previous text');
    await page.evaluate(() => {isFullScreen=true;document.body.classList.add('fullscreen');updateFSIcon();layoutReadingPage();});
    const fullscreenBefore=await position();
    await swipe([320,150],[70,150]);
    assert.notDeepEqual(await position(),fullscreenBefore,'fullscreen swipe');
    await page.evaluate(() => {isFullScreen=false;document.body.classList.remove('fullscreen');updateFSIcon();layoutReadingPage();});
    // Wide screens have empty margins outside the centered text column.
    await page.setViewportSize({width:1280,height:800});
    await settled();
    await page.evaluate(() => {readingPage.section=1; readingPage.index=0; layoutReadingPage();});
    await swipe([1220,400],[1020,400]);
    assert.notDeepEqual(await position(),{section:1,index:0},'swipe in right margin');
    await page.touchscreen.tap(70,400);
    assert.deepEqual(await position(),{section:1,index:0},'tap in left margin');
    await page.setViewportSize({width:390,height:844});
    await settled();
    await page.locator('#btnPage').click();
    assert.deepEqual(await touchListeners(),[],'switching to scroll mode removes all custom touch handlers');
    await page.evaluate(() => window.scrollTo(0,0));
    await swipe([190,600],[190,250]);
    await page.waitForFunction(() => scrollY > 50);
    assert.equal(await page.evaluate(() => state.readingMode),'scroll','native vertical scrolling remains');
    await pinch(160,90);
    assert.equal(await page.evaluate(() => state.fontSize),16,'scroll-mode pinch does not resize');
    await pinch(90,160);
    assert.equal(await page.evaluate(() => state.fontSize),16,'scroll-mode spread does not resize');

    // Repeated mode changes must not accumulate blocking handlers.
    for (let i=0;i<3;i++) {
      await page.locator('#btnPage').click();
      assert.equal((await touchListeners()).filter(listener => !listener.passive).length,3);
      await page.locator('#btnPage').click();
      assert.deepEqual(await touchListeners(),[]);
    }
    await page.locator('#btnPage').click();

    // Bounds and persistence use the normal sizing path in each collection.
    await page.evaluate(() => {state.fontSize=12;applyFontSize();});
    await pinch(160,90);
    assert.equal(await page.evaluate(() => state.fontSize),12);
    await page.evaluate(() => {state.fontSize=40;applyFontSize();});
    await pinch(90,160);
    assert.equal(await page.evaluate(() => state.fontSize),40);
    await page.evaluate(() => {state.fontSize=16;applyFontSize();switchCollection('EWAM');});
    await settled();
    // Start on a real link in the E volume's contents list.
    const link = await page.evaluate(() => {
      const item = document.querySelector('#contentArea .karchak-link');
      layoutReadingPage({block:item});
      const rect = item.getClientRects()[0];
      const target = document.getElementById(item.dataset.targetBid);
      const x = rect.left+rect.width/2, y = rect.top+rect.height/2;
      return {x, y, hit:document.elementFromPoint(x,y)?.closest('a') === item,
        section:trackedSectionNodes.indexOf(target.closest('.section-block'))};
    });
    const contents = await position();
    assert.ok(link.hit, 'swipe starts directly on the title link');
    await swipe([link.x,link.y],[link.x-80,link.y]);
    assert.deepEqual(await position(),{...contents,index:contents.index+1},'swiping on a link advances one page');
    await swipe([80,350],[240,350]);
    assert.deepEqual(await position(),contents);
    await page.touchscreen.tap(link.x,link.y);
    // jumpToSource schedules the linked title for the next animation frame.
    await page.waitForFunction(section => readingPage.section === section, link.section, {timeout:3000});

    await pinch(90,160);
    assert.equal(await page.evaluate(() => state.fontSize),17,'Ewam uses the shared gestures');
    await page.reload();await settled();
    assert.equal(await page.evaluate(() => state.fontSize),17,'gesture size persists');
    assert.deepEqual(errors,[]);
    console.log('PASS: page-only swipes/pinches, no custom touch listeners in scroll mode, native scrolling, mode changes, one-unit sizing, tap controls, selection, overlays, text boundaries, fullscreen, bounds and persistence.');
  } finally {await browser.close();server.close();}
}
main().catch(error => {console.error(error);server.close();process.exitCode=1;});
