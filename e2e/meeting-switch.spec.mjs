/* eslint-disable no-console */
// 换屏接续办理端到端验证（正式发布包 dist 静态服务）：
//  - 北门步行指引注入 2200ms 迟到响应，北门旧请求迟到不能顶替已选定的西侧材料
//  - 原发车台在西侧发布后 1 秒内恢复可用，另一块独立公示屏真正显示西侧步骤 < 1 秒
//  - 同一次换屏同一份材料：新屏实际启屏、北门旧屏离线保留、另一柜台接续登记
//  - 只下载 / 试开后撤下 / 重复回交都不能代替实际启屏；未启屏不得发西侧接驳车
//  - 北门原车与其他独立车次等候期间照常办理；两张实际搭乘号查到真实车次和会合点
//  - 恢复北门旧屏后只撤北门，不连累仍在工作的西侧屏
import { createRequire } from 'node:module';
// Playwright 为环境全局安装；允许通过 NODE_PATH 或 PLAYWRIGHT_MODULE 覆盖。
const require = createRequire(import.meta.url);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ?? '/usr/local/lib/node_modules/playwright/index.mjs').catch(() => require('playwright'));

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4181';
const SITE = '示例站';
const results = [];
const check = (name, condition, detail = '') => {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const r = Math.random() * 16 | 0;
  return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});
const readDownload = async download => {
  const stream = await download.createReadStream();
  const text = await new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', c => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
  return { text, data: JSON.parse(text), suggested: download.suggestedFilename() };
};
const setFile = async (page, selector, json, filename) => {
  await page.setInputFiles(selector, {
    name: filename, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)),
  });
};

const browser = await chromium.launch({ headless: true });
const fresh = () => browser.newContext({ acceptDownloads: true });
const pageUrl = (name, extra = {}) =>
  `${BASE}/${name}?${new URLSearchParams({ site: SITE, ...extra })}`;

async function seedDesk(ctx) {
  const page = await ctx.newPage();
  await page.goto(pageUrl('site-shuttle-desk.html'));
  await page.evaluate(site => {
    const shift = {
      site, version: '9.9.9', buildId: 'a'.repeat(64),
      publishedAt: '2026-12-12T08:00:00.000Z', receivedAt: '2026-12-12T08:05:00.000Z',
      activatedAt: '2026-12-12T08:10:00.000Z',
      markup: '<p>当班正文：<strong>请按现场公示的会合点候车</strong>，<em>不要自行穿越车道</em>。</p>',
    };
    localStorage.setItem('release-verify-desk:active-site-notices', JSON.stringify({ [site]: shift }));
    const shiftBrief = Object.fromEntries(
      ['site', 'version', 'buildId', 'publishedAt', 'receivedAt', 'activatedAt'].map(f => [f, shift[f]]));
    const mk = (id, status, checkedIn) => ({
      id, site, shift: { ...shiftBrief }, reservedAt: '2026-12-12T08:20:00.000Z', status,
      ...(checkedIn ? { checkedInAt: '2026-12-12T08:25:00.000Z' } : {}),
      meetingPoint: { point: 'north-plaza', label: '北门广场', announcedAt: '2026-12-12T08:30:00.000Z' },
    });
    for (const record of [
      mk('11111111-1111-4111-8111-111111111111', 'fulfilled', true),
      mk('22222222-2222-4222-8222-222222222222', 'fulfilled', true),
      mk('33333333-3333-4333-8333-333333333333', 'reserved', false),
    ]) localStorage.setItem('release-verify-desk:shuttle:' + record.id, JSON.stringify(record));
  }, SITE);
  await page.close();
}

async function publishMeeting(page, point, label) {
  await page.selectOption('#departure-meeting-point', point);
  await page.click('#publish-shuttle-meeting');
  await page.waitForFunction(want => document.querySelector('#departure-meeting-current').textContent.includes(want), label);
}

async function openDisplay(ctx, packet) {
  const page = await (await ctx).newPage();
  await page.goto(`${BASE}/site-shuttle-display.html`);
  await setFile(page, '#display-file', packet, `meeting-display-${packet.id}.json`);
  await page.click('#display-start');
  await page.waitForFunction(() => document.querySelector('#display-notice').textContent.includes('会合点候车'));
  return page;
}

const downloadOn = (page, selector) => Promise.all([
  page.waitForEvent('download', { timeout: 8000 }),
  page.click(selector),
]).then(([dl]) => readDownload(dl));

// ---------------- 主流程 ----------------
const desk = await fresh();
await seedDesk(desk);
const depart = await desk.newPage();
await depart.goto(pageUrl('site-shuttle-departure.html'));
await depart.waitForSelector('#publish-shuttle-meeting:not([disabled])');

// 1) 北门先发布，一块屏已在显示北门当班正文；发车台又点一次北门下载（服务端延迟 2.2s）。
await publishMeeting(depart, 'north-plaza', '北门广场');

async function preparePlan(page, vehicle, time) {
  await page.fill('#ride-vehicle', vehicle);
  await page.fill('#ride-time', time);
  await page.click('#ride-prepare-button');
  await page.waitForFunction(() => document.querySelector('#ride-result').textContent.includes('预备行程'));
}
async function confirmRider(page, reservation) {
  await page.fill('#ride-reservation', reservation);
  await page.click('#ride-confirm-button');
  await page.waitForFunction(() => document.querySelector('#ride-result').textContent.includes('搭乘确认'));
  return page.$eval('#ride-code code', el => el.textContent);
}
const selectPlan = async (page, vehicle) => {
  const value = await page.locator('#ride-plans option', { hasText: vehicle }).first().getAttribute('value');
  await page.selectOption('#ride-plans', value);
};

// 换屏前先登记北门原车 CAR-11：留痕北门会合点，换屏后仍按北门办理。
await preparePlan(depart, 'CAR-11', '09:40');
const northRiderCode = await confirmRider(depart, '11111111-1111-4111-8111-111111111111');
check('北门旅客换屏前取得实际搭乘号', /^[0-9a-f-]{36}$/.test(northRiderCode));
await selectPlan(depart, 'CAR-11');
const northOrder = (await downloadOn(depart, '#ride-driver-issue')).data;
check('北门交班单标北门会合点', northOrder.meetingPoint === 'north-plaza');

await depart.click('#download-meeting-display');
const northPacket = (await downloadOn(depart, '#download-meeting-display')).data;
check('北门公示材料独立出具', northPacket.point === 'north-plaza' && northPacket.steps.length === 3);
await depart.click('#download-meeting-display'); // 迟到的第二次北门请求在途
await sleep(300);

// 2) 另一工作窗口发布西侧；原发车台不被北门慢请求锁死，1 秒内可下西侧材料。
const otherWindow = await desk.newPage();
await otherWindow.goto(pageUrl('site-shuttle-departure.html'));
await otherWindow.waitForSelector('#publish-shuttle-meeting:not([disabled])');
const publishStart = Date.now();
await publishMeeting(otherWindow, 'west-shelter', '西侧候车亭');
await depart.waitForFunction(() => document.querySelector('#departure-meeting-current').textContent.includes('西侧候车亭'));
check('原发车台下载按钮在西侧发布后仍可用',
  await depart.$eval('#download-meeting-display', el => !el.disabled));
const westPacket = (await downloadOn(depart, '#download-meeting-display')).data;
const westReadyMs = Date.now() - publishStart;
check('西侧发布到材料就绪不超过 1 秒', westReadyMs < 1000, `${westReadyMs}ms`);
check('西侧材料点为西侧候车亭且含步行步骤',
  westPacket.point === 'west-shelter' && westPacket.steps.some(s => s.includes('西侧候车亭')));

// 3) 北门迟到响应回来，不能取代西侧。
await sleep(2200);
check('北门迟到响应未顶替西侧选择',
  (await depart.$eval('#departure-meeting-current', el => el.textContent)).includes('西侧候车亭'));
const staleText = await depart.$eval('#departure-meeting-result', el => el.textContent);
check('迟到北门结果被明确作废', staleText.includes('换屏') && staleText.includes('重新下载'), staleText);

// 4) 此前一直空白的独立公示屏，真正显示西侧（<1 秒），保留正式强调与步行步骤。
const westCtx = await fresh();
const westDisplay = await westCtx.newPage();
await westDisplay.goto(`${BASE}/site-shuttle-display.html`);
check('独立公示屏初始空白',
  (await westDisplay.$eval('#display-status', el => el.textContent)).includes('等候'));
await setFile(westDisplay, '#display-file', westPacket, `meeting-display-${westPacket.id}.json`);
const showStart = Date.now();
await westDisplay.click('#display-start');
await westDisplay.waitForFunction(() => document.querySelector('#display-notice').textContent.includes('会合点候车'));
const shownMs = Date.now() - showStart;
check('西侧屏显示步骤不超过 1 秒', shownMs < 1000, `${shownMs}ms`);
check('正文保留正式强调',
  (await westDisplay.$eval('#display-notice strong', el => el.textContent)) === '请按现场公示的会合点候车');
check('西侧屏显示对应步行步骤',
  (await westDisplay.$$eval('#display-directions li', items => items.map(i => i.textContent)))
    .every((step, i) => step === westPacket.steps[i]));
check('西侧屏标明西侧候车亭',
  (await westDisplay.$eval('#display-point', el => el.textContent)) === '西侧候车亭');
const westStart = (await downloadOn(westDisplay, '#display-download-start')).data;
check('启屏确认关联材料/会话/站点/时间',
  westStart.id === westPacket.id && westStart.point === 'west-shelter'
  && /^[0-9a-f-]{36}$/.test(westStart.sessionId) && Number.isFinite(Date.parse(westStart.startedAt)));

// 5) 北门旧屏实际显示后离线保留；北门旅客已有的北门车搭乘确认不受换屏影响。
const northCtx = await fresh();
const northDisplay = await openDisplay(northCtx, northPacket);
check('北门旧屏显示北门步行步骤',
  (await northDisplay.$$eval('#display-directions li', items => items.map(i => i.textContent)))
    .every((step, i) => step === northPacket.steps[i]));
await northCtx.setOffline(true);

// 6) 西侧车次与搭乘确认；未实际启屏登记前发车必须被拦截。
await preparePlan(depart, 'CAR-22', '09:50');
const westRiderCode = await confirmRider(depart, '22222222-2222-4222-8222-222222222222');
check('西侧旅客取得实际搭乘号', /^[0-9a-f-]{36}$/.test(westRiderCode));
await selectPlan(depart, 'CAR-22');
const westOrder = (await downloadOn(depart, '#ride-driver-issue')).data;

const driverCtx = await fresh();
const driver = await driverCtx.newPage();
await driver.goto(`${BASE}/shuttle-driver.html`);
async function driverAck(order, vehicle) {
  await setFile(driver, '#driver-order', order, `driver-handoff-${order.id}.json`);
  await driver.fill('#driver-vehicle', vehicle);
  const [dl] = await Promise.all([driver.waitForEvent('download'), driver.click('#driver-accept button')]);
  return (await readDownload(dl)).data;
}
const westAck = await driverAck(westOrder, 'CAR-22');
check('西侧司机确认含西侧会合点', westAck.meetingPoint === 'west-shelter');
const northAck = await driverAck(northOrder, 'CAR-11');

await setFile(depart, '#ride-driver-receipt', westAck, 'west-ack.json');
await depart.click('#ride-driver-import button');
await depart.waitForFunction(() => document.querySelector('#ride-driver-status').textContent.includes('CAR-22'));
await depart.click('#ride-depart');
await depart.waitForFunction(() => document.querySelector('#ride-result').textContent.includes('启屏'));
check('未实际启屏登记前西侧车被拦截',
  (await depart.$eval('#ride-result', el => el.textContent)).includes('尚未在现场实际启屏'));

// 6b) 无指定车辆的普通发车同样受实际启屏闸口约束：只下载过材料、屏幕一直空白时拒绝。
{
  const plain = await fresh();
  await seedDesk(plain);
  const page = await plain.newPage();
  await page.goto(pageUrl('site-shuttle-departure.html'));
  await page.waitForSelector('#publish-shuttle-meeting:not([disabled])');
  await publishMeeting(page, 'west-shelter', '西侧候车亭');
  await page.click('#download-meeting-display'); // 仅下载，不启屏
  await page.waitForEvent('download');
  await page.fill('#departure-reservations', '22222222-2222-4222-8222-222222222222');
  await page.click('#confirm-departure');
  await page.waitForFunction(() => document.querySelector('#departure-result').textContent.includes('启屏'));
  check('只下载未启屏时普通西侧发车被拦截',
    (await page.$eval('#departure-result', el => el.textContent)).includes('尚未在现场实际启屏'));
  await plain.close();
}

// 7) 甲席只在另一屏试开同一份西侧材料后撤下：不能代替正式启屏。
const trialCtx = await fresh();
const trial = await openDisplay(trialCtx, westPacket);
await trial.click('#display-stop');
const trialEnd = (await downloadOn(trial, '#display-download-end')).data;
check('试开屏出具撤下确认', trialEnd.type === 'shuttle-meeting-display-end'
  && trialEnd.sessionId !== westStart.sessionId);

// 8) 无原换屏登记的独立柜台，不能凭空确认显示。
const deskB = await fresh();
await seedDesk(deskB);
const counterB = await deskB.newPage();
await counterB.goto(pageUrl('site-shuttle-departure.html'));
await counterB.waitForSelector('#publish-shuttle-meeting:not([disabled])');
await setFile(counterB, '#meeting-display-start-file', westStart, 'start.json');
await counterB.click('#receive-meeting-display-start button');
await counterB.waitForFunction(() => document.querySelector('#meeting-display-start-result').textContent.length > 0);
check('无原换屏登记的柜台不能凭空确认显示',
  (await counterB.$eval('#meeting-display-start-result', el => el.textContent)).includes('未对应本站发出的公示材料'));

// 9) 原机另一柜台接续已实际开始的公示（原窗口不再响应，只剩原材料）。
const continuation = await desk.newPage();
await continuation.goto(pageUrl('site-shuttle-departure.html'));
await continuation.waitForSelector('#publish-shuttle-meeting:not([disabled])');
await setFile(continuation, '#meeting-display-start-file', westStart, 'start.json');
await continuation.click('#receive-meeting-display-start button');
await continuation.waitForFunction(() => document.querySelector('#meeting-display-start-result').textContent.includes('实际启屏'));
const startText = await continuation.$eval('#meeting-display-start-result', el => el.textContent);
check('新柜台接续已实际开始的公示', startText.includes('西侧候车亭') && startText.includes(westPacket.id), startText);
await continuation.waitForFunction(id => [...document.querySelectorAll('#meeting-display-records li')]
  .some(li => li.textContent.includes(id) && li.textContent.includes('实际启屏公示中')), westPacket.id);

// 10) 试开撤下确认会话不符，不能撤正式屏。
await setFile(continuation, '#meeting-display-end-file', trialEnd, 'trial-end.json');
await continuation.click('#receive-meeting-display-end button');
await continuation.waitForFunction(() => document.querySelector('#meeting-display-end-result').textContent.includes('不符'));
check('试开后撤下不能代替本次启屏',
  (await continuation.$eval('#meeting-display-end-result', el => el.textContent)).includes('不符'));

// 11) 同一西侧材料另一次回交（不同会话）被拒；同一确认重复回交沿用原登记。
const secondStart = { ...westStart, sessionId: uuid(), startedAt: new Date().toISOString() };
await setFile(continuation, '#meeting-display-start-file', secondStart, 'start2.json');
await continuation.click('#receive-meeting-display-start button');
await continuation.waitForFunction(() => document.querySelector('#meeting-display-start-result').textContent.includes('顶替'));
check('同一材料另一次回交不能顶替首屏',
  (await continuation.$eval('#meeting-display-start-result', el => el.textContent)).includes('顶替'));
await setFile(continuation, '#meeting-display-start-file', westStart, 'start-repeat.json');
await continuation.click('#receive-meeting-display-start button');
await continuation.waitForFunction(id => document.querySelector('#meeting-display-start-result').textContent.includes(id), westPacket.id);
check('同一启屏确认重复回交沿用原登记',
  (await continuation.$eval('#meeting-display-start-result', el => el.textContent)).includes('实际启屏'));

// 12) 启屏登记完成后，西侧车可凭这次公示办理结果发车；北门原车先行不受阻。
await setFile(continuation, '#ride-driver-receipt', northAck, 'north-ack.json');
await continuation.click('#ride-driver-import button');
await continuation.waitForFunction(() => document.querySelector('#ride-driver-status').textContent.includes('司机确认'));
await selectPlan(continuation, 'CAR-11');
await continuation.click('#ride-depart');
await continuation.waitForFunction(() => document.querySelector('#ride-result').textContent.includes('发车'));
check('北门原车在西侧等候期间照常发出',
  (await continuation.$eval('#ride-result', el => el.textContent)).includes('指定车辆本次发车'));
await setFile(continuation, '#ride-driver-receipt', westAck, 'west-ack-2.json');
await continuation.click('#ride-driver-import button');
await continuation.waitForFunction(() => document.querySelector('#ride-driver-status').textContent.includes('CAR-22'));
await selectPlan(continuation, 'CAR-22');
await continuation.click('#ride-depart');
await continuation.waitForFunction(() => document.querySelector('#ride-result').textContent.includes('发车'));
check('西侧车凭实际启屏的公示结果发车',
  (await continuation.$eval('#ride-result', el => el.textContent)).includes('指定车辆本次发车'));

// 13) 凭两张实际搭乘号分别查询真实车次和会合点。
const lookup = await desk.newPage();
await lookup.goto(pageUrl('site-shuttle-desk.html'));
async function rideLookup(code) {
  await lookup.fill('#ride-lookup-code', code);
  await lookup.click('#ride-lookup button');
  await lookup.waitForFunction(() => document.querySelector('#ride-lookup-result').textContent.length > 0);
  const text = await lookup.$eval('#ride-lookup-result', el => el.textContent);
  await lookup.fill('#ride-lookup-code', '');
  return text;
}
const northLookup = await rideLookup(northRiderCode);
const westLookup = await rideLookup(westRiderCode);
check('北门搭乘号查到 CAR-11、北门广场、已发车',
  northLookup.includes('CAR-11') && northLookup.includes('北门广场') && northLookup.includes('已发车'), northLookup);
check('西侧搭乘号查到 CAR-22、西侧候车亭、已发车',
  westLookup.includes('CAR-22') && westLookup.includes('西侧候车亭') && westLookup.includes('已发车'), westLookup);

// 14) 恢复北门旧屏联系后完成实际撤下；西侧屏不被一同撤下。
check('撤北门之前西侧屏仍在公开',
  (await westDisplay.$eval('#display-status', el => el.textContent)).includes('正在公示'));
await northCtx.setOffline(false);
const northStart = (await downloadOn(northDisplay, '#display-download-start')).data;
check('北门启屏确认指向北门材料', northStart.id === northPacket.id && northStart.point === 'north-plaza');
// 先在发车台接续登记北门旧屏的实际启屏（独立材料，不顶替西侧）。
await setFile(continuation, '#meeting-display-start-file', northStart, 'north-start.json');
await continuation.click('#receive-meeting-display-start button');
await continuation.waitForFunction(
  id => document.querySelector('#meeting-display-start-result').textContent.includes(id), northPacket.id);
check('北门旧屏启屏作为独立材料登记',
  (await continuation.$eval('#meeting-display-start-result', el => el.textContent)).includes('北门广场'));
await northDisplay.click('#display-stop');
const northEnd = (await downloadOn(northDisplay, '#display-download-end')).data;
check('北门撤下确认带北门会话', northEnd.sessionId === northStart.sessionId);
await setFile(continuation, '#meeting-display-end-file', northEnd, 'north-end.json');
await continuation.click('#receive-meeting-display-end button');
await continuation.waitForFunction(() => document.querySelector('#meeting-display-end-result').textContent.includes('北门广场'));
check('发车台登记北门撤下',
  (await continuation.$eval('#meeting-display-end-result', el => el.textContent)).includes('北门广场'));
check('西侧屏未被一同撤下',
  (await westDisplay.$eval('#display-status', el => el.textContent)).includes('正在公示'));
check('北门屏实际已撤下',
  (await northDisplay.$eval('#display-status', el => el.textContent)).includes('已撤下'));
await setFile(continuation, '#meeting-display-end-file',
  { ...northEnd, sessionId: westStart.sessionId }, 'forged-end.json');
await continuation.click('#receive-meeting-display-end button');
await continuation.waitForFunction(() => document.querySelector('#meeting-display-end-result').textContent.includes('不符'));
check('伪造会话的撤下被拒绝',
  (await continuation.$eval('#meeting-display-end-result', el => el.textContent)).includes('不符'));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项`);
process.exit(failed.length ? 1 : 0);
