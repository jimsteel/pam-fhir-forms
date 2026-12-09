// Verifies the general practice app (apps/gp-practice), headless, against the Meld open endpoint
// (read-only: only GET requests leave the browser; this script itself only GETs).
//   1. For each practice, and one GP filter, at two ?today= dates: tiles, rows (order, status, surgery, days, GP,
//      latest Hb/ferritin, open practice tasks with due badges) and recently completed tasks match the
//      expected values, computed here from plain per-patient FHIR searches written independently of the app
//      (chained Patient?general-practitioner:PractitionerRole.organization=, EpisodeOfCare?patient=, ...).
//   2. The patient summary is the nurse app's: same text as apps/nurse for the same patient.
//   3. Navigation: row -> summary -> "← Practice list" -> list, back/forward; the practice and GP filter
//      chosen in the page survive a reload (they are in the URL).
//   4. Practice from the launch's user (fhirUser -> PractitionerRole), via GpPractice.resolveUser.
//   5. "Not launched" without a server; no JS console errors.
// Serves a virtual root mirroring the GitHub Pages layout: /gp-practice/, /nurse/, /solutions/.
// Run from the repo root: node apps/gp-practice/verify.mjs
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
const MOUNTS = { '/gp-practice/': here, '/nurse/': path.join(repo, 'apps/nurse'), '/solutions/': path.join(repo, 'solutions') };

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
  log(ok, name, ok ? '' : `\n      app      ${JSON.stringify(got)}\n      expected ${JSON.stringify(want)}`);
};

// ---- Expected values, from plain FHIR reads ----------------------------------------------------------------
const cache = new Map();
const getJson = (q) => { if (!cache.has(q)) cache.set(q, fetch(`${BASE}/${q}${q.includes('?') ? '&' : '?'}_format=json`).then((r) => r.json())); return cache.get(q); };
const all = async (q) => { const b = await getJson(q); if (b.link?.some((l) => l.relation === 'next')) throw new Error('paged result: ' + q); return (b.entry || []).filter((e) => e.search?.mode !== 'include').map((e) => e.resource); };
const id = (r) => (r?.reference || '').split('/').pop();
const day = (s) => (s || '').slice(0, 10);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const name = (r) => { const n = r.name?.[0]; return [...(n.prefix || []), ...(n.given || []), n.family].filter(Boolean).join(' '); };
const LOCAL = 'https://jimsteel.github.io/pam-fhir-forms/CodeSystem';
const OPEN = ['requested', 'received', 'accepted', 'ready', 'in-progress', 'on-hold'];
const has = (ccs, system, code) => [].concat(ccs || []).some((cc) => (cc.coding || []).some((c) => c.system === system && (code === undefined || c.code === code)));
const STATUS = { active: 'Being managed', finished: 'Cleared' };
const badge = (d) => (d < 0 ? `⚠ Overdue ${-d} d` : d <= 7 ? `⏱ Due ${d === 0 ? 'today' : 'in ' + d + ' d'}` : `Due in ${d} d`);

async function expected(practice, gp, today) {
  const roles = await all(`PractitionerRole?organization=Organization/${practice}&_count=100`);
  const gpRoles = roles.filter((r) => has(r.code, 'http://snomed.info/sct', '62247001'));
  const gpIds = gpRoles.map((r) => id(r.practitioner));
  const gpName = Object.fromEntries(await Promise.all(gpIds.map(async (g) => [g, name(await getJson(`Practitioner/${g}`))])));
  const roleToGp = Object.fromEntries(gpRoles.map((r) => [r.id, id(r.practitioner)]));
  const patients = await all(gp ? `Patient?general-practitioner:PractitionerRole.practitioner=Practitioner/${gp}&_count=200`
    : `Patient?general-practitioner:PractitionerRole.organization=Organization/${practice}&_count=200`);
  const rows = [], done = [];
  for (const pt of patients) {
    const ep = (await all(`EpisodeOfCare?patient=Patient/${pt.id}&_count=50`)).filter((e) => has(e.type, `${LOCAL}/episode-type`, 'pam') && e.status !== 'entered-in-error')
      .sort((a, b) => (b.period?.start || '').localeCompare(a.period?.start || ''))[0];
    if (!ep) continue;
    const surg = (await all(`ServiceRequest?subject=Patient/${pt.id}&_count=100`))
      .filter((s) => has(s.category, `${LOCAL}/elective-category`) && !['entered-in-error', 'revoked'].includes(s.status))
      .map((s) => day(s.occurrenceDateTime || s.occurrencePeriod?.start)).filter(Boolean).sort();
    const surgery = surg.find((d) => d >= today) || surg[surg.length - 1] || null;
    const latest = async (code) => (await all(`Observation?subject=Patient/${pt.id}&code=http://loinc.org%7C${code}&_count=200`))
      .filter((o) => o.valueQuantity).sort((a, b) => day(b.effectiveDateTime).localeCompare(day(a.effectiveDateTime)))[0]?.valueQuantity.value ?? null;
    const hb = await latest('718-7'), fer = await latest('2276-4');
    const hbT = pt.gender === 'male' ? 130 : 120;
    const tasks = (await all(`Task?patient=Patient/${pt.id}&_count=100`)).filter((t) => gpIds.includes(id(t.owner)) || roleToGp[id(t.owner)]);
    const open = tasks.filter((t) => OPEN.includes(t.status)).map((t) => ({ id: t.id, due: day(t.restriction?.period?.end || t.executionPeriod?.end) }))
      .sort((a, b) => a.due.localeCompare(b.due));
    for (const t of tasks.filter((t) => t.status === 'completed')) {
      const date = day(t.executionPeriod?.end || t.lastModified) || day(t.restriction?.period?.end);
      if (date && date <= today) done.push({ date, pid: pt.id, id: t.id });
    }
    const myGp = roleToGp[(pt.generalPractitioner || []).map(id).find((r) => roleToGp[r])];
    rows.push({
      pid: pt.id, name: name(pt), status: STATUS[ep.status] || ep.status, surgery: surgery || 'none booked',
      days: surgery === null ? '–' : days(today, surgery) >= 0 ? String(days(today, surgery)) : `${-days(today, surgery)} d ago`,
      gp: gpName[myGp], hb: hb === null ? '–' : `${hb}${hb < hbT ? ' ↓' : ''}`, ferritin: fer === null ? '–' : `${fer}${fer < 100 ? ' ↓' : ''}`,
      tasks: open.map((t) => badge(days(today, t.due))), firstDue: open[0]?.due || '9999', surgerySort: surgery || '9999', active: ep.status === 'active', open,
    });
  }
  rows.sort((a, b) => a.firstDue.localeCompare(b.firstDue) || a.surgerySort.localeCompare(b.surgerySort) || a.name.localeCompare(b.name));
  done.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const openTasks = rows.flatMap((r) => r.open);
  return {
    tiles: { pam: String(rows.length), managed: String(rows.filter((r) => r.active).length), open: String(openTasks.length), overdue: String(openTasks.filter((t) => t.due < today).length) },
    rows: rows.map(({ pid, status, surgery, days, gp, hb, ferritin, tasks }) => ({ pid, status, surgery, days, gp, hb, ferritin, tasks })),
    done: done.slice(0, 10).map((d) => [d.date, d.pid]),
  };
}

// What the page shows
const readPage = (page) => page.evaluate(() => {
  const line = (td) => td.innerText.split('\n')[0].trim();
  return {
    tiles: Object.fromEntries(['pam', 'managed', 'open', 'overdue'].map((k) => [k, document.getElementById('gp-t-' + k).textContent])),
    rows: [...document.querySelectorAll('#gp-list tr[data-patient]')].map((tr) => { const td = tr.children; return {
      pid: tr.dataset.patient, status: line(td[1]), surgery: line(td[2]), days: td[3].innerText.trim(), gp: td[4].innerText.trim(),
      hb: td[5].innerText.split('g/L')[0].trim(), ferritin: td[6].innerText.split('µg/L')[0].trim(),
      tasks: [...td[7].querySelectorAll('.badge')].map((b) => b.innerText.trim()) }; }),
    done: [...document.querySelectorAll('#gp-done tr[data-patient]')].map((tr) => [tr.children[0].innerText.split(' ')[0], tr.dataset.patient]),
    practice: document.getElementById('gp-practice').value, gp: document.getElementById('gp-gp').value,
  };
});

const srv = await serve();
const host = `http://localhost:${srv.address().port}`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const errors = [];
async function newPage() {
  const page = await ctx.newPage();
  await page.route('**/*', (route) => (['GET', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort()));
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message} @ ${page.url()}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console ${m.text()} @ ${page.url()}`); });
  return page;
}
const srvq = encodeURIComponent(BASE);
const loaded = (page) => page.waitForFunction(() => window.GP_PRACTICE && (window.GP_PRACTICE.tiles || window.GP_PRACTICE.error || window.GP_PRACTICE.practice === null), null, { timeout: 90000 });

// ---- 1. Lists vs plain FHIR -------------------------------------------------------------------------------
console.log('== Practice lists vs plain FHIR searches');
const CASES = [['pam-practice-wattle', ''], ['pam-practice-bayview', ''], ['pam-practice-ridgeline', ''], ['pam-practice-wattle', 'pam-gp-1']];
for (const today of ['2026-10-06', '2026-10-28']) {
  for (const [practice, gp] of CASES) {
    const label = `[${today}] ${practice}${gp ? ' gp=' + gp : ''}`;
    const page = await newPage();
    await page.goto(`${host}/gp-practice/?server=${srvq}&practice=${practice}${gp ? '&gp=' + gp : ''}&today=${today}`);
    await loaded(page);
    const [a, e] = await Promise.all([readPage(page), expected(practice, gp, today)]);
    log(!(await page.evaluate(() => GP_PRACTICE.error)), `${label}: loaded`);
    same(`${label}: tiles ${JSON.stringify(e.tiles)}`, a.tiles, e.tiles);
    same(`${label}: patient order (${e.rows.length})`, a.rows.map((r) => r.pid), e.rows.map((r) => r.pid));
    same(`${label}: rows (status, surgery, days, GP, Hb, ferritin, task due badges)`, a.rows, e.rows);
    same(`${label}: recently completed (${e.done.length})`, a.done, e.done);
    same(`${label}: controls`, [a.practice, a.gp], [practice, gp || 'all']);
    if (today === '2026-10-28' && !gp) await page.screenshot({ path: path.join(here, `screenshot-${practice}.png`), fullPage: true });
    await page.close();
  }
}

// ---- 2. Patient summary = the nurse app's ------------------------------------------------------------------
console.log('== Patient summary (shared with apps/nurse)');
const IDS = ['who', 't-pathway', 't-days', 't-surgery', 't-episode', 't-episode-d', 't-treat', 't-treat-d', 'hb-sub', 'labs', 'classes', 'treatments', 'other', 'queries', 'source'];
const readSummary = (page) => page.evaluate((ids) => Object.fromEntries(ids.map((i) => [i, document.getElementById('pt-' + i).innerText.replace(/\s+/g, ' ').trim()])), IDS);
for (const pid of ['pam-034', 'pam-040']) {
  const g = await newPage(), n = await newPage();
  await g.goto(`${host}/gp-practice/?server=${srvq}&practice=pam-practice-wattle&today=2026-10-28#patient/${pid}`);
  await n.goto(`${host}/nurse/?server=${srvq}&today=2026-10-28#patient/${pid}`);
  for (const p of [g, n]) await p.waitForFunction(() => window.NURSE_SUMMARY, null, { timeout: 90000 });
  log(await g.evaluate(() => NURSE_SUMMARY.ok), `${pid}: summary loaded in gp-practice`);
  same(`${pid}: same summary text as apps/nurse`, await readSummary(g), await readSummary(n));
  log(/\(GP\)/.test(await g.evaluate(() => document.getElementById('pt-other').innerText)), `${pid}: GP-owned follow-up shown with its owner`);
  if (pid === 'pam-034') await g.screenshot({ path: path.join(here, `screenshot-patient-${pid}.png`), fullPage: true });
  await g.close(); await n.close();
}

// ---- 3. Navigation and URL state ---------------------------------------------------------------------------
console.log('== Navigation and URL state');
{
  const page = await newPage();
  await page.goto(`${host}/gp-practice/?server=${srvq}&today=2026-10-28`);
  await loaded(page);
  // Expected: every Organization that is the organization of a GP PractitionerRole (the server also holds other teams' practices)
  const orgIds = [...new Set((await all('PractitionerRole?role=http://snomed.info/sct%7C62247001&_count=200')).map((r) => id(r.organization)).filter(Boolean))];
  const orgNames = (await Promise.all(orgIds.map(async (o) => (await getJson(`Organization/${o}`)).name.replace(' (synthetic)', '')))).sort((a, b) => a.localeCompare(b));
  log(await page.evaluate(() => GP_PRACTICE.practice === null), 'no ?practice= and no fhirUser: no practice chosen');
  same(`picker offers the ${orgNames.length} practices of GP PractitionerRoles`, await page.evaluate(() => [...document.getElementById('gp-practice').options].slice(1).map((o) => o.textContent)), orgNames);
  // Choose a practice and a GP in the page -> URL -> reload
  await page.selectOption('#gp-practice', 'pam-practice-bayview');
  await page.waitForFunction(() => GP_PRACTICE.practice === 'pam-practice-bayview' && GP_PRACTICE.tiles);
  await page.selectOption('#gp-gp', 'pam-gp-4');
  await page.waitForFunction(() => GP_PRACTICE.gp === 'pam-gp-4' && GP_PRACTICE.tiles);
  const before = await readPage(page);
  const url = new URL(page.url());
  same('choices are written to the URL', [url.searchParams.get('practice'), url.searchParams.get('gp'), url.searchParams.get('today')], ['pam-practice-bayview', 'pam-gp-4', '2026-10-28']);
  await page.reload();
  await page.waitForFunction(() => window.GP_PRACTICE?.tiles);
  same('after reload: same practice, GP filter and rows', await readPage(page), before);
  // Row -> summary -> back link -> list
  const first = before.rows[0].pid;
  await page.click(`#gp-list tr[data-patient="${first}"] a`);
  await page.waitForFunction((pid) => window.NURSE_SUMMARY?.pid === pid, first);
  log(page.url().endsWith('#patient/' + first) && await page.isVisible('#view-patient') && !(await page.isVisible('#view-worklist')), `row link opens #patient/${first}`);
  same('back link text', await page.textContent('#pt-back'), '← Practice list');
  await page.click('#pt-back');
  await page.waitForFunction(() => !document.getElementById('view-worklist').hidden);
  same('"← Practice list" returns to the same list', await readPage(page), before);
  log(new URL(page.url()).searchParams.get('gp') === 'pam-gp-4', 'URL keeps ?practice=&gp= through the summary');
  // Click elsewhere in a row, then browser back / forward
  await page.click(`#gp-list tr[data-patient="${first}"] td:nth-child(5)`);
  await page.waitForFunction((pid) => window.NURSE_SUMMARY?.pid === pid && !document.getElementById('view-patient').hidden, first);
  log(true, 'clicking elsewhere in a row opens the summary');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('view-worklist').hidden);
  await page.goForward();
  await page.waitForFunction(() => !document.getElementById('view-patient').hidden);
  log(page.url().endsWith('#patient/' + first), 'browser back / forward between list and summary');
  // Reload on a summary stays there
  await page.reload();
  await page.waitForFunction((pid) => window.NURSE_SUMMARY?.pid === pid && window.NURSE_SUMMARY.ok, first);
  log(await page.isVisible('#view-patient'), 'reload on a summary stays on the summary');
  await page.close();

  // ?fhirServiceUrl= works like ?server=
  const p2 = await newPage();
  await p2.goto(`${host}/gp-practice/?fhirServiceUrl=${srvq}&practice=pam-practice-ridgeline&today=2026-10-28`);
  await loaded(p2);
  log(await p2.evaluate(() => GP_PRACTICE.practice === 'pam-practice-ridgeline' && GP_PRACTICE.rows.length > 0), '?fhirServiceUrl= (no login) loads the practice');
  same('FHIR queries panel lists the searches', await p2.evaluate(() => document.getElementById('gp-query').textContent.split('\n').map((l) => l.replace(/\?.*/, ''))),
    ['PractitionerRole', 'Patient', 'EpisodeOfCare', 'ServiceRequest', 'Observation', 'Task', 'Task'].map((r) => `GET ${BASE}/${r}`));
  // ---- 4. The launch's user decides the practice
  same('fhirUser Practitioner/pam-gp-1 -> Wattle Street, GP (My patients)', await p2.evaluate(() => GpPractice.resolveUser('Practitioner/pam-gp-1')),
    { practitionerId: 'pam-gp-1', practiceId: 'pam-practice-wattle', gp: 'pam-gp-1' });
  same('fhirUser Practitioner/pam-nurse-1 -> no practice (picker)', await p2.evaluate(() => GpPractice.resolveUser('Practitioner/pam-nurse-1')),
    { practitionerId: 'pam-nurse-1', practiceId: null, gp: null });
  same('fhirUser Patient/pam-001 -> not a practitioner (picker)', await p2.evaluate(() => GpPractice.resolveUser('Patient/pam-001')), null);
  await p2.close();

  // ---- 5. Not launched
  const p3 = await newPage();
  await p3.goto(`${host}/gp-practice/`);
  await p3.waitForFunction(() => document.getElementById('app-source').textContent === 'Not launched', null, { timeout: 20000 });
  log(true, 'without a launch or ?server=: "Not launched" message');
  await p3.close();
}

console.log('== Console');
log(errors.length === 0, 'no JS errors in the app', errors.join('\n      '));

await browser.close(); srv.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
