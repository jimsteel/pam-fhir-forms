/*
 * PAM service dashboard: the shell around the five views (one file per tab in views/).
 *
 * - One SMART launch (FHIR.oauth2.ready() once), or ?server=<FHIR base> (also ?fhirServiceUrl=) for an open endpoint.
 * - One B8 filter bar (PamFilters.renderBar) for every tab; filters live in the query string, the tab in #tab=<id>.
 * - Every FHIR search goes through one memoised search(): a query string is fetched once per page load, so switching
 *   tabs or going back to an earlier filter set doesn't refetch. Patients are cached by id.
 * - A tab is rendered when it is shown and its filters have changed since it was last drawn; otherwise its Plotly
 *   charts are just resized (charts drawn in a hidden panel have the wrong size).
 *
 * A view: PSD.register({ id, label, note, html, load(ctx, f) -> data, draw(ctx, data, f) -> result }).
 * `result` is kept in PSD.results[id] (with the filter key) for verify.mjs.
 */
(function () {
  'use strict';
  const PSD = (window.PSD = { views: {}, order: [], results: {} });
  const params = new URLSearchParams(location.search);
  // Optional ?today=YYYY-MM-DD fixes "today" (median days so far, timeframe presets) for demos and tests
  const TODAY = params.get('today') || new Date().toLocaleDateString('en-CA');
  const openServer = params.get('server') || params.get('fhirServiceUrl');
  const $ = (id) => document.getElementById(id);

  // ---- Small helpers shared by the views ------------------------------------------------------------
  const median = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  PSD.util = {
    $,
    median,
    day: (s) => (s || '').slice(0, 10),
    ref: (r) => (r?.reference || '').split('/').pop(),
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]),
    // The queries as a reader would type them ('|' shown raw; it is sent as %7C)
    showQueries: (base, qs) => qs.map((q) => `GET ${base}/${q.replaceAll('%7C', '|')}`).join('\n'),
    font: { family: 'system-ui, sans-serif', size: 12, color: '#0A2033' },
    plotOpts: { displayModeBar: false, responsive: true },
  };
  PSD.register = (view) => { PSD.views[view.id] = view; PSD.order.push(view.id); };

  // ---- Data access: memoised searches, cohort, patients ----------------------------------------------
  function makeContext(client) {
    // The SMART launcher's proxy (launch.smarthealthit.org) collapses '//' in a query string: send each system's
    // scheme encoded. Meld accepts it either way. ('|' is already written as %7C: Meld rejects a raw '|'.)
    const proxySafe = (q) => q.replaceAll('://', '%3A%2F%2F');
    const searches = new Map();
    const search = (q) => {
      if (!searches.has(q)) {
        const p = client.request(proxySafe(q), { pageLimit: 0, flat: true });
        searches.set(q, p);
        p.catch(() => searches.delete(q)); // retry on the next render
      }
      return searches.get(q);
    };
    const cohorts = new Map();
    const cohort = (f) => {
      const k = JSON.stringify(f);
      if (!cohorts.has(k)) {
        const p = PamFilters.cohort(search, f);
        cohorts.set(k, p);
        p.catch(() => cohorts.delete(k));
      }
      return cohorts.get(k);
    };
    const hasFilter = (f) => Object.keys(f).length > 0;
    /**
     * The filtered population for B3–B6: null when no filter is set (the view keeps its original population);
     * otherwise the cohort's patients and the ids of the referrals that match the referral-side filters.
     */
    async function scope(f) {
      if (!hasFilter(f)) return null;
      const c = await cohort(f);
      const refs = c.queries.empty ? [] : await search(c.queries.referral);
      return {
        cohort: c, patients: c.patientIds,
        referralIds: new Set(refs.filter((r) => r.resourceType === 'ServiceRequest').map((r) => r.id)),
        queries: [c.queries.referral, c.queries.waitlist],
      };
    }
    const patientCache = new Map(); // id -> Promise<Patient|null>
    async function patients(ids) {
      const missing = [...ids].filter((id) => !patientCache.has(id));
      if (missing.length) {
        const p = PamFilters.searchScoped(search, 'Patient', missing, { param: '_id', prefix: '' })
          .then((list) => new Map(list.filter((r) => r.resourceType === 'Patient').map((r) => [r.id, r])));
        missing.forEach((id) => patientCache.set(id, p.then((m) => m.get(id) || null)));
        p.catch(() => missing.forEach((id) => patientCache.delete(id)));
      }
      return (await Promise.all([...ids].map((id) => patientCache.get(id)))).filter(Boolean);
    }
    return { client, base: client.state.serverUrl, TODAY, search, cohort, scope, patients, hasFilter };
  }

  // ---- Tabs ----------------------------------------------------------------------------------------
  let ctx = null, filters = {}, active = null;
  const filterKey = () => JSON.stringify(filters);
  PSD.filterKey = filterKey;

  function buildTabs() {
    const tabs = $('tabs'), panels = $('panels');
    for (const id of PSD.order) {
      const v = PSD.views[id];
      const b = document.createElement('button');
      Object.assign(b, { id: `tab-${id}`, type: 'button', textContent: v.label });
      b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', `panel-${id}`); b.dataset.tab = id;
      tabs.appendChild(b);
      const p = document.createElement('section');
      Object.assign(p, { id: `panel-${id}`, hidden: true });
      p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', `tab-${id}`); p.tabIndex = 0;
      p.innerHTML = `<p class="tabnote"><b>How the filters apply here:</b> ${v.note}</p>${v.html}`;
      panels.appendChild(p);
    }
    tabs.addEventListener('click', (e) => { const id = e.target.closest('[role="tab"]')?.dataset.tab; if (id) selectTab(id); });
    tabs.addEventListener('keydown', (e) => {
      const i = PSD.order.indexOf(active), n = PSD.order.length;
      const j = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault();
      selectTab(PSD.order[j]);
      $(`tab-${PSD.order[j]}`).focus();
    });
  }
  const tabFromHash = () => { const m = /(?:^#|&)tab=([\w-]+)/.exec(location.hash); return m && PSD.views[m[1]] ? m[1] : PSD.order[0]; };
  const setUrl = () => history.replaceState(history.state, '', `${location.pathname}${location.search}#tab=${active}`);
  function selectTab(id) {
    if (id === active) return;
    // Changes the hash (a history entry, so Back returns to the previous tab); hashchange shows it
    location.hash = `tab=${id}`;
  }
  function show(id) {
    active = id;
    for (const t of PSD.order) {
      const sel = t === id;
      const b = $(`tab-${t}`);
      b.setAttribute('aria-selected', String(sel)); b.tabIndex = sel ? 0 : -1;
      $(`panel-${t}`).hidden = !sel;
    }
    if (ctx) refresh(id);
  }

  function setStatus(id, text, error) {
    const el = $(`${PSD.views[id].prefix}-status`);
    if (el) { el.className = 'status' + (error ? ' error' : ''); el.textContent = text; }
  }

  // Render the tab for the current filters (load, then draw only while it is visible)
  async function refresh(id) {
    const v = PSD.views[id], key = filterKey(), panel = $(`panel-${id}`);
    if (v.drawnKey === key) { panel.querySelectorAll('.js-plotly-plot').forEach((el) => Plotly.Plots.resize(el)); return; }
    if (v.pending?.key === key) { if (v.pending.data) drawNow(id); return; }
    v.pending = { key, data: null };
    setStatus(id, 'Loading…');
    const f = filters;
    try {
      const data = await v.load(ctx, f);
      if (v.pending?.key !== key) return; // filters changed meanwhile
      v.pending.data = data;
      if (active === id && key === filterKey()) drawNow(id);
    } catch (e) {
      if (v.pending?.key === key) v.pending = null;
      setStatus(id, 'Could not load: ' + e.message, true);
    }
  }
  function drawNow(id) {
    const v = PSD.views[id], { key, data } = v.pending;
    v.pending = null;
    const result = v.draw(ctx, data, JSON.parse(key));
    v.drawnKey = key;
    PSD.results[id] = { key, ...result };
  }

  function onFilters(f) {
    filters = f;
    $('summary').textContent = PamFilters.describe(f);
    setUrl(); // renderBar rewrote the query string without the #tab
    refresh(active);
  }

  // A local Date for "today" (new Date('YYYY-MM-DD') is UTC midnight, a day early west of UTC)
  const localDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

  PSD.start = function () {
    buildTabs();
    show(tabFromHash());
    setUrl();
    window.addEventListener('hashchange', () => show(tabFromHash()));
    // ?server=<FHIR base> reads an open endpoint without SMART (for testing); otherwise complete the SMART launch, once
    const clientPromise = openServer ? Promise.resolve(FHIR.client(openServer)) : FHIR.oauth2.ready();
    clientPromise.then((client) => {
      ctx = makeContext(client);
      PSD.ctx = ctx;
      const user = client.getFhirUser?.();
      $('source').textContent = client.state.serverUrl + (user ? ` · ${user}` : ' · open endpoint (no login)') + ` · today = ${TODAY}`;
      const bar = PamFilters.renderBar($('filters'), onFilters, { today: localDate(TODAY) });
      filters = bar.get();
      $('summary').textContent = PamFilters.describe(filters);
      refresh(active);
    }).catch((e) => {
      const el = $('app-status');
      el.className = 'status error';
      el.textContent = 'Not launched. Launch this app from the sandbox, or add ?server=<FHIR base URL> to read an open endpoint. (' + e.message + ')';
    });
  };
})();
