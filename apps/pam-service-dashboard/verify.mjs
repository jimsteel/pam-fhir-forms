// Verifies the PAM service dashboard against the Meld open endpoint (read-only: GET only, nothing is written):
//  1. Unfiltered, each tab against the original solution page (B3–B7) opened with the same ?server= and ?today=.
//  2. Filtered (4 filter sets), each tab against numbers recomputed here from plain FHIR searches with no code
//     shared with the app; Demographics also against the original B7 page given the same filters.
//  3. Filters and tab survive a reload; switching tabs / changing filters fetches nothing twice and never reloads
//     the page; a SMART launch (against a local mock authorisation server that proxies the FHIR reads) authorises
//     once, with the expected scope, and not again on tab switches or a reload; no JS errors anywhere.
// Serves a root that mirrors GitHub Pages: /pam-service-dashboard/ -> this app, /solutions/ -> ../../solutions.
// Run from the repo root: node apps/pam-service-dashboard/verify.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../decks/package.json'));
const { chromium } = require('playwright');
const BASE = process.env.FHIR_BASE || 'https://gw.interop.community/QHConnectathon2026/open';
const TODAY = '2026-12-09';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const ROOTS = { '/pam-service-dashboard/': here, '/solutions/': path.join(here, '../../solutions') };

// ---- Local server: static files, plus a mock SMART authorisation server in front of the FHIR base -------------
const mock = { auth: [], token: 0 };
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const origin = `http://${req.headers.host}`, mockBase = `${origin}/mock/fhir`;
      const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (url.pathname === '/mock/fhir/.well-known/smart-configuration') {
        return json({ authorization_endpoint: `${origin}/mock/auth`, token_endpoint: `${origin}/mock/token`,
          capabilities: ['launch-ehr', 'client-public', 'context-ehr-patient', 'sso-openid-connect'], code_challenge_methods_supported: ['S256'] });
      }
      if (url.pathname === '/mock/auth') {
        mock.auth.push(Object.fromEntries(url.searchParams));
        const to = new URL(url.searchParams.get('redirect_uri'));
        to.searchParams.set('code', 'mock-code'); to.searchParams.set('state', url.searchParams.get('state'));
        res.writeHead(302, { location: to.href }); return res.end();
      }
      if (url.pathname === '/mock/token') {
        mock.token++;
        return json({ access_token: 'mock-token', token_type: 'Bearer', expires_in: 3600, scope: 'launch openid fhirUser online_access user/*.read',
          id_token: `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u({ sub: 'u1', fhirUser: 'Practitioner/mock-manager', iss: mockBase })}.` });
      }
      if (url.pathname.startsWith('/mock/fhir/')) { // read-only proxy to the FHIR base
        if (req.method !== 'GET') return json({ error: 'read-only' }, 405);
        const r = await fetch(BASE + req.url.slice('/mock/fhir'.length), { headers: { accept: 'application/fhir+json' } });
        res.writeHead(r.status, { 'content-type': 'application/fhir+json' });
        return res.end((await r.text()).replaceAll(BASE, mockBase));
      }
      const rootKey = Object.keys(ROOTS).find((k) => url.pathname.startsWith(k));
      if (!rootKey) { res.writeHead(404); return res.end(); }
      const p = path.join(ROOTS[rootKey], decodeURIComponent(url.pathname.slice(rootKey.length)));
      const f = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    }).listen(0, () => resolve(srv));
  });
}

// ---- Independent expectations: plain FHIR reads (every page), no code shared with the app ----------------------
async function all(q) {
  let url = `${BASE}/${q}${q.includes('?') ? '&' : '?'}_format=json`; const out = [];
  while (url) {
    const b = await (await fetch(url)).json();
    out.push(...(b.entry || []).map((e) => e.resource));
    url = (b.link || []).find((l) => l.relation === 'next')?.url;
  }
  return out;
}
const [SRS, EPS, MEDS, OBS, ORGS, PROCS, COMMS] = await Promise.all([
  all('ServiceRequest?_count=200'), all('EpisodeOfCare?_count=200'), all('MedicationRequest?_count=200'),
  all('Observation?code=718-7,2276-4&_count=200'), all('Organization?_count=200'), all('Procedure?_count=200'), all('Communication?_count=200')]);
const id = (r) => (r?.reference || '').split('/').pop();
const d10 = (s) => (s || '').slice(0, 10);
const codes = (ccs) => [ccs].flat().filter(Boolean).flatMap((c) => c.coding || []);
const isRef = (s) => codes(s.code).some((c) => c.code === '3457005');
const catCode = (s, cs) => codes(s.category).find((c) => (c.system || '').endsWith(`/CodeSystem/${cs}`));
const UNITS_OF = { surgical: ['pam-unit-orthopaedics', 'pam-unit-colorectal', 'pam-unit-urology'], womens: ['pam-unit-gynaecology'], 'heart-lung': ['pam-unit-cardiothoracic'] };
const within = (d, f) => !!d && (!f.from || d >= f.from) && (!f.to || d <= f.to);

function cohortOf(f) {
  const units = f.directorate ? UNITS_OF[f.directorate].filter((u) => !f.unit || u === f.unit) : f.unit ? [f.unit] : null;
  const refs = SRS.filter((s) => isRef(s) && (!f.source || catCode(s, 'referral-source')?.code === f.source) && within(d10(s.authoredOn), f));
  const wl = SRS.filter((s) => !isRef(s) && catCode(s, 'elective-category') && (!f.category || catCode(s, 'elective-category').code === f.category) &&
    (!units || (s.performer || []).some((p) => units.includes(id(p)))));
  const wlPatients = new Set(wl.map((s) => id(s.subject)));
  const patients = new Set(refs.map((s) => id(s.subject)).filter((p) => wlPatients.has(p)));
  return { refs: refs.filter((s) => patients.has(id(s.subject))), wl, patients };
}
// FY quarter label, e.g. 2025-08-14 -> "2025–26 Q1"
const fyq = (d) => { const y = +d.slice(0, 4), m = +d.slice(5, 7), s = m >= 7 ? y : y - 1; return `${s}–${String(s + 1).slice(2)} Q${Math.floor(((m + 5) % 12) / 3) + 1}`; };
const tally = (xs) => xs.reduce((t, x) => ((t[x] = (t[x] || 0) + 1), t), {});
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort());
const latestBy = (xs) => [...xs].sort((a, b) => d10(b.authoredOn).localeCompare(d10(a.authoredOn)))[0];

function expected(f) {
  const c = cohortOf(f);
  // Headline (B3): PAM episodes of cohort patients started in the timeframe; education sessions for them
  const eps = EPS.filter((e) => codes(e.type).some((x) => x.code === 'pam') && !['entered-in-error', 'cancelled'].includes(e.status) && c.patients.has(id(e.patient)));
  const inFrame = eps.filter((e) => within(d10(e.period?.start), f));
  const edu = new Set(['409073007', '311401005']);
  const pamPts = new Set(eps.map((e) => id(e.patient)));
  const sessions = [...PROCS.filter((p) => codes([p.code, ...(p.category ? [p.category] : [])]).some((x) => edu.has(x.code)) && !['entered-in-error', 'not-done', 'preparation'].includes(p.status))
    .map((p) => ({ pt: id(p.subject), d: d10(p.performedDateTime || p.performedPeriod?.start) })),
  ...COMMS.filter((m) => codes(m.category).some((x) => edu.has(x.code)) && !['entered-in-error', 'not-done', 'preparation'].includes(m.status))
    .map((m) => ({ pt: id(m.subject), d: d10(m.sent || m.received) }))].filter((s) => pamPts.has(s.pt) && within(s.d, f));
  const headline = { referred: String(inFrame.length), managed: String(inFrame.filter((e) => ['planned', 'waitlist', 'active', 'onhold'].includes(e.status)).length),
    cleared: String(inFrame.filter((e) => e.status === 'finished').length), edu: String(sessions.length) };

  // Referrals over time (B4): live referrals of the cohort, and live waitlist entries matching the waitlist filters
  const liveRefs = c.refs.filter((s) => !['entered-in-error', 'revoked', 'draft'].includes(s.status) && d10(s.authoredOn));
  const allRefDates = SRS.filter((s) => isRef(s) && !['entered-in-error', 'revoked', 'draft'].includes(s.status) && d10(s.authoredOn)).map((s) => d10(s.authoredOn)).sort();
  const span = f.from || f.to ? [f.from || allRefDates[0], f.to || TODAY] : [allRefDates[0], allRefDates.at(-1)];
  const qStart = (d) => { const y = +d.slice(0, 4), m = +d.slice(5, 7); const qm = m - ((m - 1) % 3); return `${y}-${String(qm).padStart(2, '0')}-01`; };
  const qEnd = (d) => { const y = +d.slice(0, 4), m = +d.slice(5, 7) + 2 - ((+d.slice(5, 7) - 1) % 3); return `${y}-${String(m).padStart(2, '0')}-31`; };
  const inSpan = (d) => d >= qStart(span[0]) && d <= qEnd(span[1]) && within(d, f);
  const allWait = SRS.filter((s) => !isRef(s) && catCode(s, 'elective-category') && s.status !== 'entered-in-error' && d10(s.authoredOn));
  const waits = c.wl.filter((s) => s.status !== 'entered-in-error' && d10(s.authoredOn) && inSpan(d10(s.authoredOn)));
  const refsB4 = liveRefs.filter((s) => inSpan(d10(s.authoredOn)));
  const category = (s) => {
    const linked = (s.supportingInfo || []).map((r) => allWait.find((w) => w.id === id(r))).find(Boolean);
    const w = linked || latestBy(allWait.filter((x) => id(x.subject) === id(s.subject) && d10(x.authoredOn) <= d10(s.authoredOn)));
    return w ? `Category ${catCode(w, 'elective-category').code}` : 'Unknown';
  };
  const referrals = { referralsPerQuarter: sortObj(tally(refsB4.map((s) => fyq(d10(s.authoredOn))))),
    waitlistedPerQuarter: sortObj(tally(waits.map((s) => fyq(d10(s.authoredOn))))), byCategory: sortObj(tally(refsB4.map(category))) };

  // Referral profile (B5): unit (linked / latest waitlist entry's performer) and source (referral category)
  const orgName = Object.fromEntries(ORGS.map((o) => [o.id, (o.name || o.id).replace(' (synthetic)', '')]));
  const liveWait = SRS.filter((s) => !['entered-in-error', 'cancelled', 'revoked'].includes(s.status) && catCode(s, 'elective-category'));
  const rows = c.refs.filter((s) => !['entered-in-error', 'cancelled', 'revoked'].includes(s.status) && within(d10(s.authoredOn), f)).map((s) => {
    const linked = (s.supportingInfo || []).map((r) => SRS.find((w) => w.id === id(r) && catCode(w, 'elective-category'))).find(Boolean);
    const w = linked || latestBy(liveWait.filter((x) => id(x.subject) === id(s.subject)));
    const perf = w?.performer?.[0];
    return { unit: perf ? orgName[id(perf)] || perf.display || id(perf) : 'Not recorded', source: catCode(s, 'referral-source')?.display || 'Not recorded' };
  });
  const profile = { n: rows.length, unit: sortObj(tally(rows.map((r) => r.unit))), source: sortObj(tally(rows.map((r) => r.source))) };

  // Outcomes (B6), method "anchor": cohort patients with a result and IV iron (anchor = first IV iron order) or a PAM episode
  const ivCodes = ['1312141000168105', '1086251000168104'];
  const iv = {};
  MEDS.filter((m) => !['cancelled', 'entered-in-error', 'draft'].includes(m.status) &&
    ((m.dosageInstruction || []).some((x) => codes(x.route).some((r) => r.code === '47625008')) || codes(m.medicationCodeableConcept).some((x) => ivCodes.includes(x.code))))
    .forEach((m) => { const p = id(m.subject), d = d10(m.authoredOn); if (d && (!iv[p] || d < iv[p])) iv[p] = d; });
  const epStart = {};
  EPS.filter((e) => codes(e.type).some((x) => x.code === 'pam')).forEach((e) => { const p = id(e.patient), d = d10(e.period?.start); if (d && (!epStart[p] || d < epStart[p])) epStart[p] = d; });
  const results = OBS.filter((o) => !['entered-in-error', 'cancelled'].includes(o.status) && typeof o.valueQuantity?.value === 'number' && d10(o.effectiveDateTime || o.effectivePeriod?.start || o.issued));
  const outcomes = {};
  for (const group of ['iv', 'noiv', 'all']) {
    const pts = [...new Set(results.map((o) => id(o.subject)))].filter((p) => c.patients.has(p) && (iv[p] || epStart[p]) &&
      (group === 'all' || (group === 'iv') === !!iv[p]));
    const pairedHb = pts.filter((p) => {
      const a = iv[p] || epStart[p], hb = results.filter((o) => id(o.subject) === p && codes(o.code).some((x) => x.code === '718-7'))
        .map((o) => d10(o.effectiveDateTime || o.effectivePeriod?.start || o.issued));
      return hb.some((d) => d <= a) && hb.some((d) => d > a);
    });
    outcomes[group] = { patients: pts.length, pairedHb: pairedHb.length };
  }
  return { cohort: c.patients.size, headline, referrals, profile, outcomes };
}

// ---- Browser ----------------------------------------------------------------------------------------------------
const srv = await serve();
const ORIGIN = `http://localhost:${srv.address().port}`;
const browser = await chromium.launch();
const errors = [];
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${page.url()}: console: ${m.text()}`); });
  return page;
}
const app = (qs = '', tab = 'headline') => `${ORIGIN}/pam-service-dashboard/?server=${encodeURIComponent(BASE)}&today=${TODAY}${qs ? '&' + qs : ''}#tab=${tab}`;
const orig = (sol, qs = '') => `${ORIGIN}/solutions/${sol}/?server=${encodeURIComponent(BASE)}&today=${TODAY}${qs ? '&' + qs : ''}`;
const KEYS = ['directorate', 'unit', 'category', 'source', 'from', 'to'];
const keyOf = (qs) => { const p = new URLSearchParams(qs); return JSON.stringify(Object.fromEntries(KEYS.filter((k) => p.get(k)).map((k) => [k, p.get(k)]))); };
async function tabResult(page, tab, qs) {
  await page.click(`#tab-${tab}`);
  const key = keyOf(qs);
  await page.waitForFunction(([t, k]) => window.PSD?.results?.[t]?.key === k, [tab, key], { timeout: 90000 });
  return page.evaluate((t) => window.PSD.results[t], tab);
}

let fails = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? `: ${JSON.stringify(got)}`.slice(0, 160) : `\n        app      ${JSON.stringify(got)}\n        expected ${JSON.stringify(want)}`}`);
};

// ---- 1. Unfiltered: originals vs tabs ----------------------------------------------------------------------------
console.log(`# 1. Unfiltered: each tab vs the original solution page (server ${BASE}, today ${TODAY})`);
const page = await newPage();
await page.goto(app());
const R = {};
for (const tab of ['headline', 'referrals', 'profile', 'outcomes', 'demographics']) {
  R[tab] = await tabResult(page, tab, '');
  if (tab === 'demographics') await page.waitForTimeout(4000); // map tiles
  await page.screenshot({ path: path.join(here, `screenshot-${tab}.png`), fullPage: true });
}
const op = await newPage();

// B3
await op.goto(orig('B3-kpi-tiles'));
await op.waitForFunction(() => /resources from/.test(document.getElementById('status').textContent), null, { timeout: 90000 });
const b3 = await op.evaluate(() => Object.fromEntries(['referred', 'managed', 'cleared', 'days', 'days-active', 'edu', 'edu-month'].map((k) => [k, document.getElementById('t-' + k).textContent])));
check('Headline vs B3: tiles', R.headline.tiles, { referred: b3.referred, managed: b3.managed, cleared: b3.cleared, days: b3.days, daysActive: b3['days-active'], edu: b3.edu, eduMonth: b3['edu-month'] });
check('Headline vs B3: education per month table', await page.$eval('#h-table', (e) => e.innerHTML), await op.$eval('#table', (e) => e.innerHTML));

// B4 (per quarter)
await op.goto(orig('B4-referrals'));
await op.waitForFunction(() => window.B4_RESULT, null, { timeout: 90000 });
const b4 = await op.evaluate(() => window.B4_RESULT);
check('Referrals vs B4: quarters', R.referrals.quarters, b4.quarters);
check('Referrals vs B4: referrals per quarter (PAM 9/10)', R.referrals.referrals, b4.referrals);
check('Referrals vs B4: waitlisted per quarter (PAM 10)', R.referrals.waitlisted, b4.waitlisted);
check('Referrals vs B4: by category per quarter (PAM 9)', R.referrals.byCategory, b4.byCategory);
check('Referrals vs B4: by diagnosis per quarter (PAM 11)', R.referrals.byDiagnosis, b4.byDiagnosis);

// B5
await op.goto(orig('B5-referral-profile'));
await op.waitForFunction(() => /referrals ·/.test(document.getElementById('status').textContent), null, { timeout: 90000 });
const b5 = await op.evaluate(() => Object.fromEntries([['unit', 'unit'], ['source', 'source-chart'], ['treatment', 'treatment']].map(([k, el]) => {
  const t = document.getElementById(el).data[0]; return [k, Object.fromEntries(t.y.map((y, i) => [y, t.x[i]]))];
})));
const p5 = await page.evaluate(() => Object.fromEntries(['unit', 'source', 'treatment'].map((k) => {
  const t = document.getElementById('p-' + (k === 'source' ? 'source' : k)).data[0]; return [k, Object.fromEntries(t.y.map((y, i) => [y, t.x[i]]))];
})));
for (const k of ['unit', 'source', 'treatment']) check(`Profile vs B5: ${k} (chart bars, in order)`, p5[k], b5[k]);

// B6: every patient group x method
await op.goto(orig('B6-outcomes'));
await op.waitForFunction(() => window.B6_RESULT, null, { timeout: 90000 });
await page.click('#tab-outcomes');
for (const group of ['iv', 'noiv', 'all']) for (const method of ['anchor', 'span']) {
  await op.evaluate(() => { delete window.B6_RESULT; });
  await op.selectOption('#group', group); await op.selectOption('#method', method);
  await op.waitForFunction(() => window.B6_RESULT, null, { timeout: 10000 });
  const b6 = await op.evaluate(() => { const r = window.B6_RESULT; return { n: r.rows.length, ids: r.rows.map((x) => x.id).sort(), summary: r.summary, outside: r.outside, results: r.results }; });
  await page.selectOption('#o-group', group); await page.selectOption('#o-method', method);
  await page.waitForFunction(([g, m]) => window.PSD.results.outcomes?.group === g && window.PSD.results.outcomes?.method === m, [group, method], { timeout: 10000 });
  const o = await page.evaluate(() => { const r = window.PSD.results.outcomes; return { n: r.rows.length, ids: r.rows.map((x) => x.id).sort(), summary: r.summary, outside: r.outside, results: r.results }; });
  check(`Outcomes vs B6 (${group}, ${method}): patients, summary by test and sex, left out`, o, b6);
}
await page.selectOption('#o-group', 'iv'); await page.selectOption('#o-method', 'anchor');

// B7
await op.goto(orig('B7-demographics'));
await op.waitForFunction(() => window.__summary, null, { timeout: 90000 });
const strip = ({ key, ...r }) => r;
check('Demographics vs B7: patients, sex, age bands, postcodes, median age', strip(R.demographics), await op.evaluate(() => window.__summary));

// ---- 2. Filtered: independent FHIR expectations ------------------------------------------------------------------
console.log('\n# 2. Filtered: each tab vs numbers recomputed from plain FHIR searches (no shared code); Demographics also vs B7');
const FILTERS = ['directorate=surgical', 'category=2&source=surgeon', 'from=2025-07-01&to=2026-06-30', 'unit=pam-unit-gynaecology&from=2026-07-01&to=2026-12-09'];
const quarterMap = (labels, ys) => sortObj(Object.fromEntries(labels.map((l, i) => [l, ys[i]]).filter(([, n]) => n)));
for (const qs of FILTERS) {
  const e = expected(Object.fromEntries(new URLSearchParams(qs)));
  console.log(`\n## ${qs}  (cohort: ${e.cohort} patients)`);
  await page.goto(app(qs));
  const h = await tabResult(page, 'headline', qs);
  check(`[${qs}] Headline: referred, managed, cleared, education`, { referred: h.tiles.referred, managed: h.tiles.managed, cleared: h.tiles.cleared, edu: h.tiles.edu }, e.headline);
  const r = await tabResult(page, 'referrals', qs);
  check(`[${qs}] Referrals: referrals per quarter`, quarterMap(r.quarters, r.referrals), e.referrals.referralsPerQuarter);
  check(`[${qs}] Referrals: waitlisted per quarter`, quarterMap(r.quarters, r.waitlisted), e.referrals.waitlistedPerQuarter);
  check(`[${qs}] Referrals: referrals by category`, sortObj(Object.fromEntries(Object.entries(r.byCategory).map(([k, ys]) => [k, ys.reduce((a, b) => a + b, 0)]).filter(([, n]) => n))), e.referrals.byCategory);
  const p = await tabResult(page, 'profile', qs);
  check(`[${qs}] Profile: referrals, by unit, by source`, { n: p.n, unit: sortObj(p.unit), source: sortObj(p.source) }, e.profile);
  await tabResult(page, 'outcomes', qs);
  const got = {};
  for (const group of ['iv', 'noiv', 'all']) {
    await page.selectOption('#o-group', group);
    await page.waitForFunction((g) => window.PSD.results.outcomes?.group === g, group);
    const o = await page.evaluate(() => window.PSD.results.outcomes);
    got[group] = { patients: o.rows.length, pairedHb: o.summary['718-7'].all.paired };
  }
  await page.selectOption('#o-group', 'iv');
  check(`[${qs}] Outcomes: patients and paired Hb per group (anchor method)`, got, e.outcomes);
  const d = await tabResult(page, 'demographics', qs);
  check(`[${qs}] Demographics: patients`, d.n, e.cohort);
  await op.goto(orig('B7-demographics', qs));
  await op.waitForFunction(() => window.__summary, null, { timeout: 90000 });
  check(`[${qs}] Demographics vs B7 with the same filters`, strip(d), await op.evaluate(() => window.__summary));
}

// ---- 3. URL state, caching, SMART -------------------------------------------------------------------------------
console.log('\n# 3. URL state, caching, SMART launch');
{
  const qs = 'category=2&source=surgeon';
  await page.goto(app(qs, 'profile'));
  await page.waitForFunction((k) => window.PSD?.results?.profile?.key === k, keyOf(qs), { timeout: 90000 });
  await page.reload();
  await page.waitForFunction((k) => window.PSD?.results?.profile?.key === k, keyOf(qs), { timeout: 90000 });
  const st = await page.evaluate(() => ({ tab: document.querySelector('[role="tab"][aria-selected="true"]').dataset.tab, hash: location.hash,
    category: document.querySelector('[data-k="category"]').value, source: document.querySelector('[data-k="source"]').value,
    visible: [...document.querySelectorAll('[role="tabpanel"]')].filter((p) => !p.hidden).map((p) => p.id) }));
  check('reload keeps the filters and the tab', st, { tab: 'profile', hash: '#tab=profile', category: '2', source: 'surgeon', visible: ['panel-profile'] });
  // Changing a filter in the bar keeps #tab in the URL
  await page.selectOption('[data-k="directorate"]', 'surgical');
  await page.waitForFunction(() => window.PSD.results.profile.key.includes('surgical'), null, { timeout: 90000 });
  check('a filter change keeps #tab and puts the filter in the query', await page.evaluate(() => [location.hash, new URLSearchParams(location.search).get('directorate')]), ['#tab=profile', 'surgical']);
}
{
  // Count every FHIR request and every page load while visiting all tabs, changing filters, and coming back
  const p2 = await newPage();
  const fhir = [], docs = [];
  p2.on('request', (r) => { if (r.url().startsWith(BASE)) fhir.push(r.url()); if (r.resourceType() === 'document') docs.push(r.url()); });
  await p2.goto(app());
  const tabs = ['headline', 'referrals', 'profile', 'outcomes', 'demographics'];
  for (const t of tabs) await tabResult(p2, t, '');
  const docsBefore = docs.length;
  for (const t of [...tabs].reverse()) await tabResult(p2, t, ''); // back through the tabs: all cached
  await p2.selectOption('[data-k="directorate"]', 'surgical');
  for (const t of tabs) await tabResult(p2, t, 'directorate=surgical');
  await p2.selectOption('[data-k="directorate"]', '');
  for (const t of tabs) await tabResult(p2, t, '');
  await p2.selectOption('[data-k="directorate"]', 'surgical');
  for (const t of tabs) await tabResult(p2, t, 'directorate=surgical');
  const dup = Object.entries(tally(fhir)).filter(([, n]) => n > 1);
  check(`no FHIR URL fetched twice across tab switches and filter changes (${fhir.length} requests)`, dup, []);
  check('tab switches and filter changes never reload the page', docs.length - docsBefore, 0);
  await p2.context().close();
}
{
  // SMART: launch.html?iss=<mock FHIR base>&launch=xyz -> mock authorize -> index.html -> FHIR.oauth2.ready()
  const p3 = await newPage();
  const mockBase = `${ORIGIN}/mock/fhir`;
  await p3.goto(`${ORIGIN}/pam-service-dashboard/launch.html?iss=${encodeURIComponent(mockBase)}&launch=xyz`);
  await p3.waitForFunction(() => window.PSD?.results?.headline, null, { timeout: 90000 });
  check('SMART: one authorize request, one token request', [mock.auth.length, mock.token], [1, 1]);
  check('SMART: requested scope (v1, with launch)', mock.auth[0]?.scope, 'launch openid fhirUser online_access user/*.read');
  check('SMART: client id from config.js, redirect to the app folder', [mock.auth[0]?.client_id, new URL(mock.auth[0]?.redirect_uri || 'http://x').pathname], ['PUT-YOUR-CLIENT-ID-HERE', '/pam-service-dashboard/']);
  const smartHead = await tabResult(p3, 'headline', '');
  check('SMART: numbers read through the launch equal the open endpoint', smartHead.tiles, R.headline.tiles);
  for (const t of ['referrals', 'profile', 'outcomes', 'demographics']) await tabResult(p3, t, '');
  await p3.reload();
  await p3.waitForFunction(() => window.PSD?.results?.demographics, null, { timeout: 90000 });
  check('SMART: no further authorize after tab switches and a reload', [mock.auth.length, mock.token], [1, 1]);
  check('SMART: header shows the server and the user', await p3.$eval('#source', (e, b) => e.textContent.startsWith(b) && e.textContent.includes('Practitioner/mock-manager'), mockBase), true);
  await p3.context().close();
}
check('no JS errors or console errors on any page', errors, []);

await browser.close();
srv.close();
console.log(`\n${fails ? `FAILED (${fails})` : 'ALL PASS'}`);
process.exit(fails ? 1 : 0);
