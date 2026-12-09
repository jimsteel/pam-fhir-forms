// Referrals over time (PAM 9, 10, 11): solution B4, whose logic was inline in its page; ported here unchanged
// (build(), the quarters, the charts and the table), with the B8 filters in place of B4's financial-year select.
(function () {
  const { $, day, ref, esc, showQueries, font, plotOpts } = PSD.util;
  const SCT = 'http://snomed.info/sct';
  const ELECTIVE = 'https://jimsteel.github.io/pam-fhir-forms/CodeSystem/elective-category';
  // '|' written as %7C: Meld's gateway rejects a raw '|'
  const QUERIES = {
    referrals: `ServiceRequest?code=${SCT}%7C3457005&_count=200`,
    waitlist: `ServiceRequest?category=${ELECTIVE}%7C&_count=200`,
    conditions: 'Condition?_count=200',
  };
  // Categorical slots in fixed order (validated palette); grey for "unknown"/"none"
  const SLOTS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300'];
  const GREY = '#9AA7B1';
  const CATEGORIES = [['1', 'Category 1'], ['2', 'Category 2'], ['3', 'Category 3']];
  const DIAGNOSES = [['87522002', 'Iron deficiency anaemia'], ['35240004', 'Iron deficiency'], ['234347009', 'Anaemia of chronic disease'], ['271737000', 'Anaemia']];

  // Australian financial-year quarter: FY starts 1 July; returns e.g. {fy: '2025–26', q: 1, key: '2025-1'}
  function fyQuarter(date) {
    const y = +date.slice(0, 4), m = +date.slice(5, 7);
    const start = m >= 7 ? y : y - 1;
    const q = m >= 7 ? Math.ceil((m - 6) / 3) : Math.ceil((m + 6) / 3);
    return { fy: `${start}–${String(start + 1).slice(2)}`, start, q, key: `${start}-${q}`, label: `${start}–${String(start + 1).slice(2)} Q${q}` };
  }
  function quarterRange(keys) {
    if (!keys.length) return [];
    const toN = (k) => { const [s, q] = k.split('-').map(Number); return s * 4 + q - 1; };
    const ns = keys.map(toN), out = [];
    for (let n = Math.min(...ns); n <= Math.max(...ns); n++) {
      const s = Math.floor(n / 4), q = (n % 4) + 1;
      out.push({ key: `${s}-${q}`, label: `${s}–${String(s + 1).slice(2)} Q${q}`, fy: `${s}–${String(s + 1).slice(2)}` });
    }
    return out;
  }
  const categoryOf = (s) => (s?.category || []).flatMap((c) => c.coding || []).find((c) => c.system === ELECTIVE)?.code;
  const isWaitlist = (s) => s.resourceType === 'ServiceRequest' && s.status !== 'entered-in-error' && day(s.authoredOn);
  const waitRow = (s) => ({ id: s.id, date: day(s.authoredOn), ...fyQuarter(day(s.authoredOn)), category: categoryOf(s) || 'unknown' });

  // One row per referral (quarter, category of its waitlist entry, diagnosis) and per waitlist entry
  function build(data) {
    const waitlist = data.waitlist.filter(isWaitlist);
    const waitById = Object.fromEntries(waitlist.map((s) => [s.id, s]));
    const waitByPatient = {};
    waitlist.forEach((s) => (waitByPatient[ref(s.subject)] ??= []).push(s));
    const condByPatient = {};
    data.conditions.filter((c) => c.resourceType === 'Condition' && c.verificationStatus?.coding?.[0]?.code !== 'entered-in-error')
      .forEach((c) => (condByPatient[ref(c.subject)] ??= []).push(c));

    const referrals = data.referrals.filter((s) => s.resourceType === 'ServiceRequest' && !['entered-in-error', 'revoked', 'draft'].includes(s.status) && day(s.authoredOn))
      .map((s) => {
        const pid = ref(s.subject), date = day(s.authoredOn);
        const linked = (s.supportingInfo || []).map((r) => waitById[ref(r)]).find(Boolean);
        const fallback = (waitByPatient[pid] || []).filter((w) => day(w.authoredOn) <= date).sort((a, b) => day(b.authoredOn).localeCompare(day(a.authoredOn)))[0];
        const conds = (condByPatient[pid] || []).map((c) => ({ c, d: day(c.recordedDate || c.onsetDateTime || c.meta?.lastUpdated) })).sort((a, b) => a.d.localeCompare(b.d));
        const cond = (conds.find((x) => x.d >= date) || conds[conds.length - 1])?.c;
        const coding = cond?.code?.coding?.find((c) => c.system === SCT) || cond?.code?.coding?.[0];
        const dx = !cond ? 'none' : coding ? coding.code : 'uncoded';
        return { id: s.id, pid, date, ...fyQuarter(date), category: categoryOf(linked || fallback) || 'unknown', dx, dxLabel: cond?.code?.text || coding?.display || '' };
      });
    return { referrals, waitRows: waitlist.map(waitRow) };
  }

  // The quarters shown: no timeframe = first to last quarter with a referral (as B4's "All"); a timeframe = its quarters
  function shownQuarters(all, f, today) {
    if (!f.from && !f.to) return quarterRange(all.referrals.map((r) => r.key));
    const first = f.from || all.referrals.map((r) => r.date).sort()[0] || today;
    const last = f.to || today;
    return first > last ? [] : quarterRange([fyQuarter(first).key, fyQuarter(last).key]);
  }

  const layout = (stack) => ({
    barmode: stack ? 'stack' : 'group', bargap: 0.3, margin: { t: 10, r: 10, b: 60, l: 45 }, legend: { orientation: 'h', y: -0.22, traceorder: 'normal' },
    yaxis: { title: { text: 'Count' }, gridcolor: '#E6ECF0', zeroline: false, rangemode: 'tozero' },
    xaxis: { type: 'category' }, hovermode: 'x unified',
    paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font,
  });
  const bar = (name, x, y, colour) => ({ type: 'bar', name, x, y, marker: { color: colour, line: { color: '#FFFFFF', width: 2 } }, hovertemplate: `${name}: %{y}<extra></extra>` });

  let built = null; // build() of the unfiltered data, computed once
  PSD.register({
    id: 'referrals', prefix: 'r', label: 'Referrals over time',
    note: 'referrals (PAM 9, 11, and the referral side of PAM 10) match the referral-source and timeframe filters and belong to patients in the cohort ' +
      '(with a waitlist entry matching unit, directorate and category). Waitlisted cases (PAM 10) are not only PAM patients, so they follow ' +
      'unit, directorate and category but <b>not</b> referral source. The timeframe sets the quarters shown. No filter: as B4 "All".',
    html: `
      <div class="tiles">
        <div class="tile"><div class="n" id="r-referrals">–</div><div class="l">Referrals to blood management</div></div>
        <div class="tile"><div class="n" id="r-waitlist">–</div><div class="l">Cases added to the surgical waitlist</div></div>
        <div class="tile"><div class="n" id="r-rate">–</div><div class="l">Referrals per 100 waitlisted cases</div></div>
        <div class="tile"><div class="n" id="r-diagnosed">–</div><div class="l">Referrals with an anaemia / iron diagnosis</div></div>
      </div>
      <div class="charts">
        <div class="card"><h2>Referrals per quarter by category (PAM 9)</h2><p class="sub">Elective surgery category of the patient's waitlist entry · Australian financial-year quarters</p><div class="chart" id="r-by-category" role="img" aria-label="Stacked bar chart; the numbers are in the table below"></div></div>
        <div class="card"><h2>Referrals vs waitlisted cases (PAM 10)</h2><p class="sub">Referrals to blood management and cases added to the surgical waitlist, per quarter</p><div class="chart" id="r-vs-waitlist" role="img" aria-label="Grouped bar chart; the numbers are in the table below"></div></div>
        <div class="card wide"><h2>Referrals per quarter by diagnosis (PAM 11)</h2><p class="sub">The patient's diagnosis (Condition, SNOMED CT-AU) recorded for this referral, stacked</p><div class="chart" id="r-by-diagnosis" role="img" aria-label="Stacked bar chart; the numbers are in the table below"></div></div>
      </div>
      <div class="card" style="margin-top:16px">
        <h2>Table</h2>
        <p class="sub">The numbers behind the charts. Q1 = Jul–Sep, Q2 = Oct–Dec, Q3 = Jan–Mar, Q4 = Apr–Jun.</p>
        <div class="scroll"><table class="num" id="r-table"></table></div>
      </div>
      <details>
        <summary>The FHIR queries behind these numbers</summary>
        <pre id="r-query"></pre>
        <ul class="note">
          <li><b>Referral:</b> ServiceRequest with code SNOMED 3457005 (Patient referral), status not
            <code>entered-in-error</code>/<code>revoked</code>/<code>draft</code>; counted in the quarter of <code>authoredOn</code>.</li>
          <li><b>Waitlisted case:</b> ServiceRequest with a <code>category</code> from the <code>elective-category</code> code system
            (the surgical waitlist entry), status not entered-in-error; counted in the quarter of <code>authoredOn</code> (date placed on the list).</li>
          <li><b>Category of a referral:</b> the <code>category</code> of the waitlist entry the referral points to with
            <code>supportingInfo</code>; failing that, the patient's most recent waitlist entry authored on or before the referral.</li>
          <li><b>Diagnosis of a referral:</b> the patient's Condition (SNOMED CT) with the earliest <code>recordedDate</code> on or after
            the referral date (else the latest one before it). Conditions without a code show as "Uncoded"; no Condition at all as
            "No anaemia diagnosis" (screened and cleared).</li>
          <li><b>Quarters:</b> Australian financial year (1 July – 30 June); "2025–26 Q1" is Jul–Sep 2025. With no timeframe the chart spans
            the first to the last quarter with a referral, and waitlist entries authored outside that span are not shown. A timeframe shows
            its quarters, counting only dates inside the timeframe.</li>
          <li><b>Filters:</b> referrals are those returned by the cohort's referral search for patients in the cohort; waitlisted cases come
            from the cohort's waitlist search (unit, directorate and category; no referral-source filter).</li>
        </ul>
      </details>
      <p class="status" id="r-status" role="status"></p>`,

    async load(ctx, f) {
      const [referrals, waitlist, conditions, scope] = await Promise.all([
        ctx.search(QUERIES.referrals), ctx.search(QUERIES.waitlist), ctx.search(QUERIES.conditions), ctx.scope(f)]);
      // Waitlisted cases for the unit / directorate / category filters: the cohort's own waitlist search (cached)
      const filteredWaitlist = !scope ? null : scope.cohort.queries.empty ? [] : await ctx.search(scope.cohort.queries.waitlist);
      return { cache: { referrals, waitlist, conditions }, scope, filteredWaitlist };
    },

    draw(ctx, { cache, scope, filteredWaitlist }, f) {
      built ??= build(cache);
      const all = built;
      const quarters = shownQuarters(all, f, ctx.TODAY);
      const keys = new Set(quarters.map((q) => q.key));
      const inView = (r) => keys.has(r.key) && (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to);
      const refs = all.referrals.filter((r) => inView(r) && (!scope || (scope.referralIds.has(r.id) && scope.patients.has(r.pid))));
      const waitAll = scope ? filteredWaitlist.filter(isWaitlist).map(waitRow) : all.waitRows;
      const waits = waitAll.filter(inView);
      const x = quarters.map((q) => q.label);
      const count = (rows, pred) => quarters.map((q) => rows.filter((r) => r.key === q.key && pred(r)).length);

      // PAM 9: by category
      const catSeries = CATEGORIES.map(([code, name], i) => ({ name, y: count(refs, (r) => r.category === code), colour: SLOTS[i] }));
      const unknownCat = count(refs, (r) => !CATEGORIES.some(([c]) => c === r.category));
      if (unknownCat.some(Boolean)) catSeries.push({ name: 'Unknown', y: unknownCat, colour: GREY });
      Plotly.react('r-by-category', catSeries.map((s) => bar(s.name, x, s.y, s.colour)), layout(true), plotOpts);

      // PAM 10: referrals vs waitlisted cases (same unit, one axis)
      const refN = count(refs, () => true), waitN = count(waits, () => true);
      Plotly.react('r-vs-waitlist', [bar('Referrals', x, refN, SLOTS[0]), bar('Waitlisted cases', x, waitN, GREY)], layout(false), plotOpts);

      // PAM 11: by diagnosis
      const dxSeries = DIAGNOSES.map(([code, name], i) => ({ name, y: count(refs, (r) => r.dx === code), colour: SLOTS[i] }));
      const otherDx = refs.filter((r) => !['none', 'uncoded'].includes(r.dx) && !DIAGNOSES.some(([c]) => c === r.dx));
      if (otherDx.length) dxSeries.push({ name: 'Other diagnosis', y: count(refs, (r) => otherDx.includes(r)), colour: SLOTS[4] });
      const uncoded = count(refs, (r) => r.dx === 'uncoded');
      if (uncoded.some(Boolean)) dxSeries.push({ name: 'Uncoded', y: uncoded, colour: SLOTS[5] });
      dxSeries.push({ name: 'No anaemia diagnosis', y: count(refs, (r) => r.dx === 'none'), colour: GREY });
      Plotly.react('r-by-diagnosis', dxSeries.map((s) => bar(s.name, x, s.y, s.colour)), layout(true), plotOpts);

      // Table and tiles
      const rate = (r, w) => (w ? Math.round((100 * r) / w) : '–');
      const rows = [...catSeries.map((s) => ({ label: `Referrals: ${s.name}`, y: s.y })), { label: 'Referrals: total', y: refN, total: true },
        { label: 'Waitlisted cases', y: waitN, total: true }, { label: 'Referrals per 100 waitlisted', y: refN.map((r, i) => rate(r, waitN[i])) },
        ...dxSeries.map((s) => ({ label: `Diagnosis: ${s.name}`, y: s.y }))];
      const sum = (ys) => ys.reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
      $('r-table').innerHTML = `<tr><th>Measure</th>${x.map((l) => `<th>${l}</th>`).join('')}<th>Total</th></tr>` +
        rows.map((r) => `<tr class="${r.total ? 'total' : ''}"><td>${esc(r.label)}</td>${r.y.map((v) => `<td>${v}</td>`).join('')}<td>${
          r.label.startsWith('Referrals per') ? rate(sum(refN), sum(waitN)) : sum(r.y)}</td></tr>`).join('');
      $('r-referrals').textContent = refs.length;
      $('r-waitlist').textContent = waits.length;
      $('r-rate').textContent = rate(refs.length, waits.length);
      $('r-diagnosed').textContent = refs.filter((r) => r.dx !== 'none').length;
      $('r-query').textContent = showQueries(ctx.base, Object.values(QUERIES)) +
        (scope ? `\n\nCohort (the filters), joined on the patient; waitlisted cases from the second search:\n${showQueries(ctx.base, scope.queries)}` : '');
      const st = $('r-status'); st.className = 'status';
      st.textContent = `${all.referrals.length} referrals and ${all.waitRows.length} waitlist entries read; ${refs.length} referrals and ${waits.length} waitlist entries in view`;
      return { quarters: x, byCategory: Object.fromEntries(catSeries.map((s) => [s.name, s.y])), referrals: refN, waitlisted: waitN,
        byDiagnosis: Object.fromEntries(dxSeries.map((s) => [s.name, s.y])) };
    },
  });
})();
