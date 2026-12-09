// Verifies the nurse app (apps/nurse) against the original reference solutions it combines, headless, against
// the Meld open endpoint (read-only: GET only, nothing is written to the server).
//   1. Worklist: apps/nurse and solutions/B2-worklist with the same ?server= and ?today= -> identical tiles and rows.
//   2. Summary: apps/nurse #patient/<id> and solutions/B1-patient-summary ?fhirServiceUrl=&patientId= -> identical text.
//   3. Navigation: row click -> summary, "← Worklist" -> worklist, browser back/forward, ?patientId= start.
//   4. No JS console errors in the nurse app.
// The nurse app adds each follow-up's owner ("· Dr Nadia Okafor (GP)", span.owner) to what B1/B2 show: the
// comparisons strip it, and separate checks compare the owners with plain FHIR reads (Task, Practitioner,
// PractitionerRole?practitioner=) written here, independently of the app.
// Serves a virtual root mirroring the GitHub Pages layout: /nurse/ -> apps/nurse, /solutions/ -> solutions.
// Run from the repo root: node apps/nurse/verify.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const require = createRequire(path.join(repo, 'decks/package.json'));
const { chromium } = require('playwright');
const BASE = process.env.FHIR_BASE || 'https://gw.interop.community/QHConnectathon2026/open';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css' };
const MOUNTS = { '/nurse/': path.join(repo, 'apps/nurse'), '/solutions/': path.join(repo, 'solutions') };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
      const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const mount = Object.keys(MOUNTS).find((m) => url.startsWith(m));
      if (!mount) { res.writeHead(404); return res.end(); }
      const root = MOUNTS[mount];
      const p = path.join(root, url.slice(mount.length));
      const f = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
      if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    }).listen(0, () => resolve(srv));
  });
}

let fails = 0;
const log = (ok, name, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const same = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  log(ok, name, ok ? '' : `\n      nurse    ${JSON.stringify(got)}\n      original ${JSON.stringify(want)}`);
};

const srv = await serve();
const host = `http://localhost:${srv.address().port}`;
const browser = await chromium.launch();
const nurseErrors = [];

// Block any non-GET request to the FHIR server (read-only guarantee)
async function newPage(ctx, isNurse) {
  const page = await ctx.newPage();
  await page.route('**/*', (route) => (route.request().method() === 'GET' || route.request().method() === 'OPTIONS' ? route.continue() : route.abort()));
  if (isNurse) {
    page.on('pageerror', (e) => nurseErrors.push(`pageerror ${e.message} @ ${page.url()}`));
    page.on('console', (m) => { if (m.type() === 'error') nurseErrors.push(`console ${m.text()} @ ${page.url()}`); });
  }
  return page;
}
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const srvq = encodeURIComponent(BASE);

// ---- 1. Worklist ---------------------------------------------------------------------------------------
console.log('== Worklist: apps/nurse vs solutions/B2-worklist');
const TILES = ['managed', 'overdue', 'soon', 'surgery', 'noplan'];
// Row text without the owner annotation (span.owner), which B2 doesn't have
const rowsText = (sel) => [...document.querySelectorAll(sel + ' tr')].map((tr) => {
  let t = tr.innerText; for (const o of tr.querySelectorAll('.owner')) t = t.replace(o.innerText, ''); return t.replace(/\s+/g, ' ').trim(); });

// ---- Owners, independently: Task.owner -> Practitioner name; GP if a PractitionerRole of theirs has SNOMED 62247001
const cache = new Map();
const getJson = (q) => { if (!cache.has(q)) cache.set(q, fetch(`${BASE}/${q}${q.includes('?') ? '&' : '?'}_format=json`).then((r) => r.json())); return cache.get(q); };
const entries = (b) => (b.entry || []).map((e) => e.resource);
async function expectedOwner(task) {
  const r = task.owner?.reference;
  if (!r) return '';
  const [type, id] = r.split('/');
  const res = await getJson(`${type}/${id}`);
  const n = res.name?.[0];
  const name = typeof res.name === 'string' ? res.name : n ? [...(n.prefix || []), ...(n.given || []), n.family].filter(Boolean).join(' ') : id;
  const roles = type === 'Practitioner' ? entries(await getJson(`PractitionerRole?practitioner=${id}`)) : [];
  const gp = roles.some((x) => (x.code || []).some((c) => (c.coding || []).some((k) => k.system === 'http://snomed.info/sct' && k.code === '62247001')));
  return ` · ${name}${gp ? ' (GP)' : ''}`;
}
async function readWorklist(page, prefix) {
  return page.evaluate(([prefix, TILES, rowsTextSrc]) => {
    const rowsText = eval(rowsTextSrc);
    const $ = (id) => document.getElementById(prefix + id);
    return {
      tiles: Object.fromEntries(TILES.map((k) => [k, $('t-' + k).textContent])),
      rows: rowsText('#' + prefix + 'worklist'),
      orphansShown: !$('orphans-card').hidden,
      orphans: rowsText('#' + prefix + 'orphans'),
      managers: [...$('manager').options].map((o) => o.textContent),
      status: $('status').textContent,
    };
  }, [prefix, TILES, rowsText.toString()]);
}
async function setFilters(page, prefix, f) {
  for (const [k, v] of Object.entries(f)) await page.selectOption('#' + prefix + k, v);
}
for (const today of ['2026-10-06', '2026-10-28']) {
  const b2 = await newPage(ctx, false);
  await b2.goto(`${host}/solutions/B2-worklist/index.html?server=${srvq}&today=${today}`);
  await b2.waitForFunction(() => window.B2_RESULT, null, { timeout: 90000 });
  const nu = await newPage(ctx, true);
  await nu.goto(`${host}/nurse/?server=${srvq}&today=${today}`);
  await nu.waitForFunction(() => window.NURSE_WORKLIST, null, { timeout: 90000 });
  await nu.screenshot({ path: path.join(here, `screenshot-worklist-${today}.png`), fullPage: true });

  const a = await readWorklist(nu, 'wl-'), b = await readWorklist(b2, '');
  same(`[${today}] tiles`, a.tiles, b.tiles);
  same(`[${today}] rows (patients, order, surgery, labs, due badges): ${b.rows.length - 1} rows`, a.rows, b.rows);
  same(`[${today}] patient order (ids)`, await nu.evaluate(() => NURSE_WORKLIST.view.map((r) => r.patientId)), await b2.evaluate(() => B2_RESULT.view.map((r) => r.patientId)));
  same(`[${today}] other open follow-ups table`, [a.orphansShown, a.orphans], [b.orphansShown, b.orphans]);
  same(`[${today}] care manager options`, a.managers, b.managers);
  same(`[${today}] status line`, a.status, b.status);
  // Same filters in both: due only, sorted by follow-up due; then one care manager
  await setFilters(nu, 'wl-', { show: 'due', sort: 'due' }); await setFilters(b2, '', { show: 'due', sort: 'due' });
  const af = await readWorklist(nu, 'wl-'), bf = await readWorklist(b2, '');
  same(`[${today}] filtered: due within 7 days, sorted by due (${bf.rows.length - 1} rows)`, [af.tiles, af.rows], [bf.tiles, bf.rows]);
  const mgr = await b2.evaluate(() => document.getElementById('manager').options[1]?.value);
  if (mgr) {
    await setFilters(nu, 'wl-', { show: 'all', sort: 'surgery', manager: mgr }); await setFilters(b2, '', { show: 'all', sort: 'surgery', manager: mgr });
    const am = await readWorklist(nu, 'wl-'), bm = await readWorklist(b2, '');
    same(`[${today}] filtered: care manager ${mgr} (${bm.rows.length - 1} rows)`, [am.tiles, am.rows], [bm.tiles, bm.rows]);
  }
  // Owners of the shown follow-ups vs plain reads
  const shownOwners = await nu.evaluate(() => { document.getElementById('wl-manager').value = ''; document.getElementById('wl-show').value = 'all'; document.getElementById('wl-show').dispatchEvent(new Event('change'));
    return [...document.querySelectorAll('#wl-worklist tr[data-episode]')].map((tr) => {
      const r = NURSE_WORKLIST.rows.find((x) => x.episodeId === tr.dataset.episode);
      return { task: r?.task?.id || null, owner: tr.querySelector('.owner')?.innerText.replace(/\s+/g, ' ') ?? '' }; }); });
  const want = await Promise.all(shownOwners.map(async (o) => ({ task: o.task, owner: o.task ? (await expectedOwner(await getJson(`Task/${o.task}`))).replace(/\s+/g, ' ') : '' })));
  const nGp = want.filter((w) => w.owner.endsWith('(GP)')).length, nTeam = want.filter((w) => w.owner && !w.owner.endsWith('(GP)')).length;
  same(`[${today}] next follow-up owners vs plain FHIR reads (${nGp} GP-owned, ${nTeam} team-owned)`, shownOwners, want);
  log(nGp > 0, `[${today}] at least one next follow-up is GP-owned`);
  await b2.close(); await nu.close();
}

// ---- 2. Summary ------------------------------------------------------------------------------------------
console.log('== Patient summary: apps/nurse #patient/<id> vs solutions/B1-patient-summary');
const TODAY = '2026-10-28';
const demo = await fetch(`${BASE}/Patient/pam-demo?_format=json`).then((r) => r.ok).catch(() => false);
log(demo, 'pam-demo exists on the server');
const PIDS = [...(demo ? ['pam-demo'] : []), 'pam-001', 'pam-004', 'pam-008', 'pam-012', 'pam-034'];
const SUMMARY_IDS = ['who', 't-pathway', 't-days', 't-surgery', 't-episode', 't-episode-d', 't-treat', 't-treat-d', 'hb-sub', 'labs', 'classes', 'treatments', 'other', 'source'];
async function readSummary(page, prefix) {
  return page.evaluate(([prefix, ids]) => {
    // Without the owner annotations (span.owner), which B1 doesn't have
    const txt = (el) => { let t = el.innerText; for (const o of el.querySelectorAll('.owner')) t = t.replace(o.innerText, ''); return t.replace(/\s+/g, ' ').trim(); };
    const out = Object.fromEntries(ids.map((id) => [id, txt(document.getElementById(prefix + id))]));
    out.owners = [...document.querySelectorAll('#' + prefix + 'other .owner')].map((o) => o.innerText.replace(/\s+/g, ' '));
    out.queries = document.getElementById(prefix + 'queries').textContent;
    out.charts = ['hb-chart', 'ferritin-chart'].map((c) => { const el = document.getElementById(prefix + c);
      return { x: el.data?.[0]?.x || [], y: el.data?.[0]?.y || [], shapes: (el.layout?.shapes || []).length, notes: (el.layout?.annotations || []).map((n) => n.text) }; });
    return out;
  }, [prefix, SUMMARY_IDS]);
}
const b1Done = () => document.getElementById('t-treat').textContent !== '–' || document.querySelector('.error');
for (const pid of PIDS) {
  // A context of its own: Playwright's clock belongs to the context, and the nurse pages must keep a real clock
  const b1ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const b1 = await newPage(b1ctx, false);
  // B1 in no-login mode loses ?today=: FHIR.oauth2.init(fhirServiceUrl) redirects to ./?code=…&state=… and the
  // original query string is gone, so B1 falls back to the browser's date. Fix B1's clock to TODAY instead.
  await b1.clock.setFixedTime(new Date(`${TODAY}T10:00:00`));
  await b1.goto(`${host}/solutions/B1-patient-summary/?fhirServiceUrl=${srvq}&patientId=${pid}&today=${TODAY}`);
  await b1.waitForFunction(b1Done, null, { timeout: 90000 });
  await b1.waitForTimeout(800);
  if (pid === PIDS[0]) console.log(`      (B1 URL after its no-login redirect: ${b1.url().replace(host, '')})`);
  const nu = await newPage(ctx, true);
  await nu.goto(`${host}/nurse/?server=${srvq}&today=${TODAY}#patient/${pid}`);
  await nu.waitForFunction(() => window.NURSE_SUMMARY, null, { timeout: 90000 });
  if (pid === 'pam-demo') await nu.screenshot({ path: path.join(here, `screenshot-patient-${pid}.png`), fullPage: true });
  const ok = await nu.evaluate(() => NURSE_SUMMARY.ok);
  log(ok, `${pid}: summary loaded`);
  const a = await readSummary(nu, 'pt-'), b = await readSummary(b1, '');
  for (const k of SUMMARY_IDS) same(`${pid}: ${k}${k === 't-pathway' || k === 't-days' || k === 't-treat' || k === 't-episode' ? ' = ' + JSON.stringify(b[k]) : ''}`, a[k], b[k]);
  // The nurse app adds _include=Task:owner and the GP-role search (to name owners); otherwise the same queries
  const extra = /\nGET [^\n]*PractitionerRole\?role=[^\n]*/;
  log(extra.test(a.queries) && a.queries.includes('Task:owner'), `${pid}: FHIR queries panel lists the owner queries`);
  same(`${pid}: FHIR queries panel (less the owner queries)`, a.queries.replace(extra, '').replace('&_include=Task:owner', ''), b.queries);
  const open = entries(await getJson(`Task?patient=${pid}&_count=100`)).filter((t) => !['completed', 'cancelled', 'entered-in-error', 'rejected', 'failed'].includes(t.status));
  if (pid === 'pam-034') log(a.owners.some((x) => x.endsWith('(GP)')), `${pid}: a GP-owned follow-up is shown as such: ${JSON.stringify(a.owners)}`);
  same(`${pid}: open follow-up owners vs plain FHIR reads (${open.length})`, a.owners, (await Promise.all(open.map(expectedOwner))).map((x) => x.replace(/\s+/g, ' ')).filter(Boolean));
  same(`${pid}: chart data (Hb, ferritin points, markers)`, a.charts, b.charts);
  await b1ctx.close(); await nu.close();
}

// ---- 3. Navigation ---------------------------------------------------------------------------------------
console.log('== Navigation');
{
  const nu = await newPage(ctx, true);
  await nu.goto(`${host}/nurse/?server=${srvq}&today=${TODAY}`);
  await nu.waitForFunction(() => window.NURSE_WORKLIST, null, { timeout: 90000 });
  const visible = () => nu.evaluate(() => ({ worklist: !document.getElementById('view-worklist').hidden, patient: !document.getElementById('view-patient').hidden, hash: location.hash }));
  log((await visible()).worklist && !(await visible()).patient, 'no hash: worklist shown, summary hidden');

  // Click the patient link in the 3rd row
  const row = nu.locator('#wl-worklist tr[data-patient]').nth(2);
  const pid = await row.getAttribute('data-patient');
  await row.locator('a').click();
  await nu.waitForFunction((p) => window.NURSE_SUMMARY?.pid === p, pid, { timeout: 60000 });
  let v = await visible();
  log(v.patient && !v.worklist && v.hash === `#patient/${pid}`, `click row link -> summary of ${pid}`, JSON.stringify(v));
  log((await nu.textContent('#pt-who')).includes(`id ${pid}`), `summary header names ${pid}`);
  const backLink = nu.getByRole('link', { name: '← Worklist' });
  log(await backLink.isVisible(), '"← Worklist" link visible');

  await backLink.click();
  await nu.waitForFunction(() => !document.getElementById('view-worklist').hidden);
  v = await visible();
  log(v.worklist && !v.patient && (v.hash === '' || v.hash === '#'), '"← Worklist" returns to the worklist', JSON.stringify(v));

  await nu.goBack();
  await nu.waitForFunction((p) => !document.getElementById('view-patient').hidden && window.NURSE_SUMMARY?.pid === p, pid);
  log(true, 'browser back -> the summary again');
  await nu.goBack();
  await nu.waitForFunction(() => !document.getElementById('view-worklist').hidden);
  v = await visible();
  log(v.worklist && v.hash === '', 'browser back again -> the worklist', JSON.stringify(v));

  // Click elsewhere in a different row (not on the link)
  const row2 = nu.locator('#wl-worklist tr[data-patient]').nth(0);
  const pid2 = await row2.getAttribute('data-patient');
  await row2.locator('td').nth(2).click();
  await nu.waitForFunction((p) => window.NURSE_SUMMARY?.pid === p, pid2, { timeout: 60000 });
  log((await nu.textContent('#pt-who')).includes(`id ${pid2}`), `click elsewhere in a row -> summary of ${pid2}`);
  await nu.goForward().catch(() => {});
  await nu.close();

  for (const param of ['server', 'fhirServiceUrl']) {
    const p2 = await newPage(ctx, true);
    await p2.goto(`${host}/nurse/?${param}=${srvq}&patientId=pam-034&today=${TODAY}`);
    await p2.waitForFunction(() => window.NURSE_SUMMARY, null, { timeout: 60000 });
    const s = await p2.evaluate(() => ({ hash: location.hash, patient: !document.getElementById('view-patient').hidden, who: document.getElementById('pt-who').textContent }));
    log(s.patient && s.hash === '#patient/pam-034' && s.who.includes('id pam-034'), `?${param}=…&patientId=pam-034 starts on the summary`, JSON.stringify(s));
    if (param === 'server') {
      await p2.click('#pt-back');
      await p2.waitForFunction(() => window.NURSE_WORKLIST, null, { timeout: 90000 });
      log(!(await p2.isHidden('#view-worklist')), '... and "← Worklist" from there loads the worklist');
      await p2.reload();
      await p2.waitForFunction(() => window.NURSE_WORKLIST || document.querySelector('.status.error'), null, { timeout: 90000 });
      log(!(await p2.isHidden('#view-worklist')) && (await p2.isHidden('#view-patient')) && await p2.evaluate(() => !!window.NURSE_WORKLIST),
        '... and a reload on the worklist stays on the worklist', await p2.evaluate(() => location.href.replace(location.origin, '') + ' ' + document.getElementById('wl-status').textContent));
    }
    await p2.close();
  }

  // Not launched (no server, no SMART session): a message, no crash
  const p3 = await newPage(ctx, false);
  await p3.goto(`${host}/nurse/`);
  await p3.waitForFunction(() => document.getElementById('app-message').textContent.includes('Not launched'), null, { timeout: 30000 });
  log(true, 'no ?server and no SMART session: "Not launched" message');
  await p3.close();
}

// ---- 4. Console errors ----------------------------------------------------------------------------------
console.log('== Console');
log(nurseErrors.length === 0, 'no JS errors or console errors in the nurse app', nurseErrors.join('\n      '));

await browser.close(); srv.close();
console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASS'}`);
process.exit(fails ? 1 : 0);
