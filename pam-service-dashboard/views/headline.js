// Headline numbers (PAM 6, 7, 8 / 8a): solution B3. The numbers come from B3's own calc.js
// (../solutions/B3-kpi-tiles/calc.js, window.PamKpi); this file only scopes its input to the filters and draws it.
(function () {
  const { $, ref, showQueries, font, plotOpts } = PSD.util;
  const K = window.PamKpi;
  const fmt = (n, dp = 0) => (n == null ? '–' : Number(n).toFixed(dp));
  // The patient a B3 resource belongs to (EpisodeOfCare.patient; Procedure / Communication.subject)
  const patientOf = (r) => ref(r.resourceType === 'EpisodeOfCare' ? r.patient : r.subject);

  PSD.register({
    id: 'headline', prefix: 'h', label: 'Headline numbers',
    note: 'no filter: every PAM episode, as in B3. Any filter: only patients in the filtered cohort (a matching referral and a matching ' +
      'waitlist entry). The timeframe also picks episodes by their start (the referral date) and education sessions by their date, as B3 did.',
    html: `
      <h2 class="group">Patients (PAM 6)</h2>
      <div class="tiles kpi">
        <div class="tile"><div class="n" id="h-referred">–</div><div class="l">Referred</div><div class="s">EpisodeOfCare started in the timeframe</div></div>
        <div class="tile"><div class="n" id="h-managed">–</div><div class="l">Being managed</div><div class="s">Episode status active (or planned, waitlist, on hold)</div></div>
        <div class="tile"><div class="n" id="h-cleared">–</div><div class="l">Cleared</div><div class="s">Episode status finished</div></div>
      </div>
      <h2 class="group">Time with the team (PAM 7)</h2>
      <div class="tiles kpi">
        <div class="tile"><div class="n" id="h-days">–</div><div class="l">Median days with the team</div><div class="s">Cleared patients: referral to clearance</div></div>
        <div class="tile"><div class="n" id="h-days-active">–</div><div class="l">Median days so far</div><div class="s">Patients still being managed</div></div>
      </div>
      <h2 class="group">Education (PAM 8 / 8a)</h2>
      <div class="tiles kpi">
        <div class="tile"><div class="n" id="h-edu">–</div><div class="l">Education sessions</div><div class="s" id="h-edu-s">Procedure / Communication coded as education</div></div>
        <div class="tile"><div class="n" id="h-edu-month">–</div><div class="l">Sessions per month (average)</div><div class="s" id="h-edu-month-s"></div></div>
      </div>
      <div class="card">
        <h2>Education sessions per month (PAM 8a)</h2>
        <p class="sub">By the session date, for patients with a PAM episode</p>
        <div class="chart" id="h-edu-chart" role="img" aria-label="Bar chart of education sessions per month; the numbers are in the table below"></div>
        <p class="warn" id="h-edu-note" hidden>Note: no education sessions are recorded on this server yet. The synthetic data has none; they appear once the
          Patient Education module (A8) writes them back as a Procedure or Communication coded SNOMED CT 409073007 |Education| or 311401005 |Patient education|.</p>
      </div>
      <details>
        <summary>The FHIR queries behind these numbers</summary>
        <pre id="h-query"></pre>
        <table id="h-table"></table>
      </details>
      <p class="status" id="h-status" role="status"></p>`,

    async load(ctx, f) {
      const [results, scope] = await Promise.all([Promise.all(Object.values(K.QUERIES).map(ctx.search)), ctx.scope(f)]);
      return { resources: results.flat(), scope, searches: results.length };
    },

    draw(ctx, { resources, scope, searches }, f) {
      const res = scope ? resources.filter((r) => scope.patients.has(patientOf(r))) : resources;
      const k = K.kpis(res, f.from || '', f.to || '', ctx.TODAY);
      $('h-referred').textContent = k.referred;
      $('h-managed').textContent = k.managed;
      $('h-cleared').textContent = k.cleared;
      $('h-days').textContent = fmt(k.medianDaysCleared);
      $('h-days-active').textContent = fmt(k.medianDaysManaged);
      $('h-edu').textContent = k.education;
      $('h-edu-s').textContent = `${k.patientsEducated} patient${k.patientsEducated === 1 ? '' : 's'} · Procedure / Communication coded as education`;
      const months = Object.keys(k.perMonth);
      $('h-edu-month').textContent = fmt(k.educationPerMonth, 1);
      $('h-edu-month-s').textContent = `over ${months.length} month${months.length === 1 ? '' : 's'}`;
      $('h-edu-note').hidden = k.education > 0;

      const label = (m) => new Date(m + '-01T00:00:00').toLocaleDateString('en-AU', { month: 'short', year: '2-digit' });
      Plotly.react('h-edu-chart', [{
        type: 'bar', x: months.map(label), y: Object.values(k.perMonth), marker: { color: '#00738F' },
        hovertemplate: '%{x}: <b>%{y}</b> sessions<extra></extra>',
      }], {
        margin: { t: 10, r: 10, b: 40, l: 40 }, bargap: 0.3, showlegend: false,
        xaxis: { type: 'category', tickangle: 0 }, yaxis: { title: { text: 'sessions' }, rangemode: 'tozero', dtick: Math.max(...Object.values(k.perMonth), 0) <= 5 ? 1 : null, gridcolor: '#E6ECF0', zeroline: false },
        paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font,
      }, plotOpts);
      $('h-table').innerHTML = '<tr><th>Month</th><th>Sessions</th></tr>' + months.map((m) => `<tr><td>${m}</td><td>${k.perMonth[m]}</td></tr>`).join('');
      $('h-query').textContent = showQueries(ctx.base, Object.values(K.QUERIES)) +
        (scope ? `\n\nCohort (the filters), joined on the patient:\n${showQueries(ctx.base, scope.queries)}` : '');
      const st = $('h-status'); st.className = 'status';
      st.textContent = `${res.length} of ${resources.length} resources from ${searches} searches in view` + (scope ? ` · cohort: ${scope.patients.size} patients` : '') + ` · today = ${ctx.TODAY}`;
      return { tiles: {
        referred: String(k.referred), managed: String(k.managed), cleared: String(k.cleared),
        days: fmt(k.medianDaysCleared), daysActive: fmt(k.medianDaysManaged), edu: String(k.education), eduMonth: fmt(k.educationPerMonth, 1),
      }, perMonth: k.perMonth };
    },
  });
})();
