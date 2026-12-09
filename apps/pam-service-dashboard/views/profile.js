// Referral profile (PAM 12, 13, 14): solution B5. The tallies come from B5's own calc.js
// (../solutions/B5-referral-profile/calc.js, window.PamReferrals); this file scopes its input to the filters and draws it.
(function () {
  const { $, ref, esc, showQueries, font, plotOpts } = PSD.util;
  const P = window.PamReferrals;

  // One series per chart (no legend: the title names it); bars biggest first, count and share at the bar end
  function bars(el, tally, total) {
    const labels = tally.map(([k]) => k), counts = tally.map(([, n]) => n);
    const pct = counts.map((n) => (total ? Math.round((100 * n) / total) : 0));
    Plotly.react(el, [{
      type: 'bar', orientation: 'h', y: labels, x: counts, marker: { color: labels.map((l) => (l === P.NOT_RECORDED ? '#A9B6C0' : '#00738F')) },
      text: counts.map((n, i) => `${n} (${pct[i]}%)`), textposition: 'outside', cliponaxis: false,
      customdata: pct, hovertemplate: '%{y}: <b>%{x}</b> referrals (%{customdata}%)<extra></extra>',
    }], {
      margin: { t: 6, r: 70, b: 30, l: 10 }, bargap: 0.35, showlegend: false,
      yaxis: { autorange: 'reversed', automargin: true, ticksuffix: '  ' },
      xaxis: { rangemode: 'tozero', gridcolor: '#E6ECF0', zeroline: false, dtick: Math.max(...counts, 0) <= 10 ? 2 : null },
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font,
    }, plotOpts);
  }

  PSD.register({
    id: 'profile', prefix: 'p', label: 'Referral profile',
    note: 'no filter: every referral, as in B5. Any filter: only referrals that match the referral-source and timeframe (referral date) filters, ' +
      'for patients in the cohort (with a waitlist entry matching unit, directorate and category).',
    html: `
      <div class="charts">
        <div class="card"><h2>Surgical unit (PAM 12)</h2><p class="sub">Referrals by the unit of the planned surgery</p><div class="chart" id="p-unit" role="img" aria-label="Bar chart of referrals by surgical unit; the counts are on the bars and in the table below"></div></div>
        <div class="card"><h2>Referral source (PAM 13)</h2><p class="sub">Who referred the patient to blood management</p><div class="chart" id="p-source" role="img" aria-label="Bar chart of referrals by source; the counts are on the bars and in the table below"></div></div>
        <div class="card"><h2>Recommended treatment (PAM 14)</h2><p class="sub">Latest treatment ordered after the referral</p><div class="chart" id="p-treatment" role="img" aria-label="Bar chart of referrals by treatment; the counts are on the bars and in the table below"></div></div>
      </div>
      <details>
        <summary>The FHIR queries and the data behind these charts</summary>
        <pre id="p-query"></pre>
        <div class="scroll"><table id="p-table"></table></div>
      </details>
      <p class="status" id="p-status" role="status"></p>`,

    async load(ctx, f) {
      const [results, scope] = await Promise.all([Promise.all(Object.values(P.QUERIES).map(ctx.search)), ctx.scope(f)]);
      return { resources: results.flat(), scope };
    },

    draw(ctx, { resources, scope }, f) {
      // Filtered: drop the referrals that don't match (waitlist entries, orders and episodes stay for the joins)
      const res = !scope ? resources : resources.filter((r) => !(r.resourceType === 'ServiceRequest' && PamFilters.isReferral(r)) ||
        (scope.referralIds.has(r.id) && scope.patients.has(ref(r.subject))));
      const p = P.profile(res, f.from || '', f.to || '');
      const n = p.rows.length;
      bars('p-unit', p.unit, n);
      bars('p-source', p.source, n);
      bars('p-treatment', p.treatment, n);
      $('p-table').innerHTML = '<tr><th>Referral</th><th>Date</th><th>Patient</th><th>Unit</th><th>Source</th><th>Treatment</th></tr>' +
        p.rows.sort((a, b) => a.date.localeCompare(b.date)).map((r) => `<tr><td>${esc(r.referral)}</td><td>${esc(r.date)}</td><td>${esc(r.patient)}</td><td>${esc(r.unit)}</td><td>${esc(r.source)}</td><td>${esc(r.treatment)}</td></tr>`).join('');
      $('p-query').textContent = showQueries(ctx.base, Object.values(P.QUERIES)) +
        (scope ? `\n\nCohort (the filters), joined on the patient:\n${showQueries(ctx.base, scope.queries)}` : '');
      const st = $('p-status'); st.className = 'status';
      st.textContent = `${n} referrals · ${resources.length} resources from ${Object.keys(P.QUERIES).length} searches` + (scope ? ` · cohort: ${scope.patients.size} patients` : '');
      const obj = (t) => Object.fromEntries(t);
      return { n, unit: obj(p.unit), source: obj(p.source), treatment: obj(p.treatment) };
    },
  });
})();
