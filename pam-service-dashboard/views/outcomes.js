// Outcomes (PAM 15, 16): solution B6, whose logic was inline in its page; ported here unchanged (buildPatients,
// summarise, the charts and tables). B6's own "treatment date" timeframe is replaced by the B8 filters; its
// patient-group and initial/post-method selectors stay (o-group, o-method).
(function () {
  const { $, day, ref, esc, median, showQueries, font, plotOpts } = PSD.util;
  const LOINC = 'http://loinc.org', HB = '718-7', FERRITIN = '2276-4', SCT = 'http://snomed.info/sct';
  const EPISODE_TYPE = 'https://jimsteel.github.io/pam-fhir-forms/CodeSystem/episode-type';
  const IV_ROUTE = '47625008';
  const IV_IRON_CODES = ['1312141000168105', '1086251000168104']; // AMT: ferric carboxymaltose, ferric derisomaltose
  const THRESHOLD = { [HB]: { female: 120, male: 130 }, [FERRITIN]: { female: 100, male: 100 } };
  const UNIT = { [HB]: 'g/L', [FERRITIN]: 'µg/L' };
  const SEXES = ['female', 'male'];
  // '|' written as %7C: Meld's gateway rejects a raw '|'
  const QUERIES = {
    observations: `Observation?code=${LOINC}%7C${HB},${LOINC}%7C${FERRITIN}&_include=Observation:subject&_count=200`,
    medications: 'MedicationRequest?_count=200',
    episodes: `EpisodeOfCare?type=${EPISODE_TYPE}%7Cpam&_count=200`,
  };
  const fmt = (x, d = 0) => (x === null || x === undefined ? '–' : (Math.round(x * 10 ** d) / 10 ** d).toString());

  function obsValue(o, code) {
    const q = o.valueQuantity;
    if (!q || typeof q.value !== 'number') return null;
    if (code === HB && (q.code === 'g/dL' || q.unit === 'g/dL')) return q.value * 10;
    return q.value;
  }
  function isIvIron(m) {
    if (['cancelled', 'entered-in-error', 'draft'].includes(m.status)) return false;
    const route = (m.dosageInstruction || []).some((d) => (d.route?.coding || []).some((c) => c.system === SCT && c.code === IV_ROUTE));
    const product = (m.medicationCodeableConcept?.coding || []).some((c) => IV_IRON_CODES.includes(c.code));
    return route || product;
  }

  // One row per patient: sex, anchor, initial and post values for each test
  function buildPatients(res, method) {
    const patients = {};
    res.observations.filter((r) => r.resourceType === 'Patient').forEach((p) => {
      const n = p.name?.[0];
      patients[p.id] = { id: p.id, sex: p.gender || 'unknown', name: n ? [...(n.given || []), n.family].join(' ') : p.id, series: { [HB]: [], [FERRITIN]: [] } };
    });
    let results = 0;
    res.observations.filter((r) => r.resourceType === 'Observation').forEach((o) => {
      if (['entered-in-error', 'cancelled'].includes(o.status)) return;
      const coding = (o.code?.coding || []).find((c) => c.system === LOINC && (c.code === HB || c.code === FERRITIN));
      const pt = patients[ref(o.subject)];
      if (!coding || !pt) return;
      const value = obsValue(o, coding.code);
      const date = day(o.effectiveDateTime || o.effectivePeriod?.start || o.issued);
      if (value === null || !date) return;
      pt.series[coding.code].push({ date, value, id: o.id });
      results++;
    });
    const ivDate = {};
    res.medications.filter((m) => m.resourceType === 'MedicationRequest' && isIvIron(m)).forEach((m) => {
      const pid = ref(m.subject), d = day(m.authoredOn);
      if (d && (!ivDate[pid] || d < ivDate[pid])) ivDate[pid] = d;
    });
    const episode = {};
    res.episodes.filter((e) => e.resourceType === 'EpisodeOfCare').forEach((e) => {
      const pid = ref(e.patient), d = day(e.period?.start);
      if (d && (!episode[pid] || d < episode[pid].start)) episode[pid] = { start: d, status: e.status };
    });

    const rows = [];
    let outside = 0;
    for (const pt of Object.values(patients)) {
      const has = pt.series[HB].length || pt.series[FERRITIN].length;
      if (!has) continue;
      if (!ivDate[pt.id] && !episode[pt.id]) { outside++; continue; }
      const row = { id: pt.id, name: pt.name, sex: pt.sex, group: ivDate[pt.id] ? 'iv' : 'noiv',
        anchor: ivDate[pt.id] || episode[pt.id].start, anchorSource: ivDate[pt.id] ? 'IV iron' : 'referral',
        episodeStatus: episode[pt.id]?.status || '–' };
      for (const code of [HB, FERRITIN]) {
        const s = pt.series[code].sort((a, b) => a.date.localeCompare(b.date));
        let initial = null, post = null;
        if (method === 'span') {
          initial = s[0] || null;
          post = s.length > 1 ? s[s.length - 1] : null;
        } else {
          const before = s.filter((x) => x.date <= row.anchor), after = s.filter((x) => x.date > row.anchor);
          initial = before[before.length - 1] || null;
          post = after[after.length - 1] || null;
        }
        row[code] = { initial, post, change: initial && post ? post.value - initial.value : null };
      }
      rows.push(row);
    }
    return { rows, outside, results };
  }

  function summarise(rows) {
    const out = {};
    for (const code of [HB, FERRITIN]) {
      out[code] = {};
      for (const sex of [...SEXES, 'all']) {
        const rs = rows.filter((r) => (sex === 'all' ? true : r.sex === sex));
        const paired = rs.filter((r) => r[code].change !== null);
        const below = (r, phase) => r[code][phase].value < THRESHOLD[code][r.sex === 'male' ? 'male' : 'female'];
        out[code][sex] = {
          withInitial: rs.filter((r) => r[code].initial).length,
          paired: paired.length,
          awaiting: rs.filter((r) => r[code].initial && !r[code].post).length,
          medianInitial: median(paired.map((r) => r[code].initial.value)),
          medianPost: median(paired.map((r) => r[code].post.value)),
          medianChange: median(paired.map((r) => r[code].change)),
          rose: paired.filter((r) => r[code].change > 0).length,
          belowInitial: paired.filter((r) => below(r, 'initial')).length,
          belowPost: paired.filter((r) => below(r, 'post')).length,
          corrected: paired.filter((r) => below(r, 'initial') && !below(r, 'post')).length,
        };
      }
    }
    return out;
  }

  const sexLabel = (s) => (s === 'female' ? 'Female' : 'Male');
  const layoutBase = (unit) => ({
    margin: { t: 10, r: 10, b: 40, l: 50 }, legend: { orientation: 'h', y: -0.15 }, hovermode: 'closest',
    yaxis: { title: { text: unit }, gridcolor: '#E6ECF0', zeroline: false },
    paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font,
  });
  const thresholdShapes = (code, x0f, x1f, x0m, x1m) => [['female', x0f, x1f], ['male', x0m, x1m]].map(([sex, x0, x1]) => ({
    type: 'line', xref: 'x', yref: 'y', x0, x1, y0: THRESHOLD[code][sex], y1: THRESHOLD[code][sex], line: { color: '#B9531A', width: 1.5, dash: 'dash' } }));

  // Paired "slope" chart: one line per patient from initial to post, grouped by sex
  function pairsChart(el, rows, code) {
    const cats = ['Female initial', 'Female post', 'Male initial', 'Male post'];
    const lx = [], ly = [], ltext = [];
    const pts = { initial: { x: [], y: [], text: [] }, post: { x: [], y: [], text: [] } };
    for (const r of rows) {
      const v = r[code];
      if (!v.initial || !v.post || !SEXES.includes(r.sex)) continue;
      const s = sexLabel(r.sex);
      lx.push(`${s} initial`, `${s} post`, null); ly.push(v.initial.value, v.post.value, null);
      const t = `${r.name} (${r.id})<br>${v.initial.value} → ${v.post.value} ${UNIT[code]} (${v.change >= 0 ? '+' : ''}${v.change})`;
      ltext.push(t, t, null);
      pts.initial.x.push(`${s} initial`); pts.initial.y.push(v.initial.value); pts.initial.text.push(`${r.name}<br>initial ${v.initial.value} on ${v.initial.date}`);
      pts.post.x.push(`${s} post`); pts.post.y.push(v.post.value); pts.post.text.push(`${r.name}<br>post ${v.post.value} on ${v.post.date}`);
    }
    const traces = [
      { type: 'scatter', mode: 'lines', x: lx, y: ly, text: ltext, hoverinfo: 'text', line: { color: 'rgba(91,107,120,0.45)', width: 1.5 }, showlegend: false, connectgaps: false },
      { type: 'scatter', mode: 'markers', name: 'Initial', ...pts.initial, hoverinfo: 'text', marker: { color: '#86b6ef', size: 8, symbol: 'circle-open', line: { color: '#86b6ef', width: 2.5 } } },
      { type: 'scatter', mode: 'markers', name: 'Post-treatment', ...pts.post, hoverinfo: 'text', marker: { color: '#1c5cab', size: 8, line: { color: '#fff', width: 2 } } },
    ];
    const medShapes = [];
    cats.forEach((c, i) => {
      const ys = c.endsWith('initial') ? pts.initial : pts.post;
      const m = median(ys.y.filter((_, j) => ys.x[j] === c));
      if (m !== null) medShapes.push({ type: 'line', xref: 'x', yref: 'y', x0: i - 0.25, x1: i + 0.25, y0: m, y1: m, line: { color: '#0A2033', width: 3 } });
    });
    const layout = layoutBase(UNIT[code]);
    layout.xaxis = { type: 'category', categoryorder: 'array', categoryarray: cats, range: [-0.5, 3.5] };
    layout.shapes = [...thresholdShapes(code, -0.45, 1.45, 1.55, 3.45), ...medShapes];
    Plotly.react(el, traces, layout, plotOpts);
  }

  function boxChart(el, rows, code) {
    const traces = [];
    for (const [phase, name, colour] of [['initial', 'Initial', '#86b6ef'], ['post', 'Post-treatment', '#1c5cab']]) {
      const x = [], y = [];
      for (const r of rows) if (SEXES.includes(r.sex) && r[code][phase]) { x.push(sexLabel(r.sex)); y.push(r[code][phase].value); }
      traces.push({ type: 'box', name, x, y, boxpoints: 'all', jitter: 0.4, pointpos: 0, marker: { color: colour, size: 6 }, line: { color: colour } });
    }
    const layout = { ...layoutBase(UNIT[code]), boxmode: 'group' };
    layout.xaxis = { type: 'category', categoryorder: 'array', categoryarray: ['Female', 'Male'] };
    layout.shapes = thresholdShapes(code, -0.45, 0.45, 0.55, 1.45);
    Plotly.react(el, traces, layout, plotOpts);
  }

  function renderTables(rows, sum) {
    const head = '<tr><th>Test</th><th class="l">Sex</th><th>With initial</th><th>Paired</th><th>No post yet</th><th>Median initial</th><th>Median post</th><th>Median change</th><th>Rose</th><th>Below threshold: initial → post</th><th>Corrected</th></tr>';
    let body = '';
    for (const code of [HB, FERRITIN]) for (const sex of [...SEXES, 'all']) {
      const s = sum[code][sex];
      body += `<tr data-test="${code}" data-sex="${sex}"><td>${code === HB ? 'Hb' : 'Ferritin'} (${UNIT[code]})</td><td class="l">${sex === 'all' ? 'All' : sexLabel(sex)}</td>
        <td>${s.withInitial}</td><td>${s.paired}</td><td>${s.awaiting}</td><td>${fmt(s.medianInitial)}</td><td>${fmt(s.medianPost)}</td>
        <td>${s.medianChange === null ? '–' : (s.medianChange > 0 ? '+' : '') + fmt(s.medianChange)}</td><td>${s.rose}/${s.paired}</td>
        <td>${s.belowInitial} → ${s.belowPost}</td><td>${s.corrected}</td></tr>`;
    }
    $('o-summary').innerHTML = head + body;
    const cell = (v) => (v ? `${esc(v.value)} <span class="note">${esc(v.date)}</span>` : '–');
    const ch = (c) => (c === null ? '–' : (c > 0 ? '+' : '') + c);
    $('o-patients').innerHTML =
      '<tr><th>Patient</th><th class="l">Sex</th><th class="l">Anchor</th><th class="l">Episode</th><th>Hb initial</th><th>Hb post</th><th>Δ</th><th>Ferritin initial</th><th>Ferritin post</th><th>Δ</th></tr>' +
      [...rows].sort((a, b) => a.anchor.localeCompare(b.anchor)).map((r) => `<tr><td>${esc(r.name)} <span class="note">${esc(r.id)}</span></td><td class="l">${esc(r.sex)}</td>
        <td class="l">${esc(r.anchor)} <span class="note">${r.anchorSource}</span></td><td class="l">${esc(r.episodeStatus)}</td>
        <td>${cell(r[HB].initial)}</td><td>${cell(r[HB].post)}</td><td>${ch(r[HB].change)}</td>
        <td>${cell(r[FERRITIN].initial)}</td><td>${cell(r[FERRITIN].post)}</td><td>${ch(r[FERRITIN].change)}</td></tr>`).join('');
  }

  let last = null; // the last load, so the group / method selectors redraw without the filters changing
  PSD.register({
    id: 'outcomes', prefix: 'o', label: 'Outcomes',
    note: 'no filter: every patient with an IV iron order or a PAM episode, as in B6 with "All". Any filter: only patients in the ' +
      'filtered cohort; the timeframe is the <b>referral</b> date (B6 used the treatment date). The patient-group and initial/post selectors below still apply.',
    html: `
      <div class="bar">
        <label>Patients
          <select id="o-group">
            <option value="iv">Given IV iron</option>
            <option value="noiv">Not given IV iron</option>
            <option value="all">All in the PAM cohort</option>
          </select>
        </label>
        <label>Initial / post defined by
          <select id="o-method">
            <option value="anchor">IV iron date (else referral)</option>
            <option value="span">Earliest vs latest result</option>
          </select>
        </label>
      </div>
      <div class="tiles">
        <div class="tile"><div class="n" id="o-cohort">–</div><div class="l">Patients in view</div></div>
        <div class="tile"><div class="n" id="o-paired">–</div><div class="l">With initial and post-treatment Hb</div></div>
        <div class="tile"><div class="n" id="o-awaiting">–</div><div class="l">Initial Hb, no post-treatment Hb yet</div></div>
        <div class="tile"><div class="n" id="o-hb-rise">–</div><div class="l">Median Hb change (g/L), paired</div></div>
        <div class="tile"><div class="n" id="o-anaemic">–</div><div class="l">Anaemic: initial → post (paired)</div></div>
        <div class="tile"><div class="n" id="o-lowferr">–</div><div class="l">Ferritin &lt;100: initial → post (paired)</div></div>
      </div>
      <div class="charts">
        <div class="card"><h2>Haemoglobin per patient (PAM 15)</h2><p class="sub">Initial (open circle) → post-treatment (filled), paired, by sex · g/L · dashed: anaemia threshold (F 120, M 130) · bar: median</p><div class="chart" id="o-hb-pairs" role="img" aria-label="Paired chart of haemoglobin per patient; the numbers are in the tables below"></div></div>
        <div class="card"><h2>Ferritin per patient (PAM 16)</h2><p class="sub">Initial (open circle) → post-treatment (filled), paired, by sex · µg/L · dashed: 100 µg/L · bar: median</p><div class="chart" id="o-ferritin-pairs" role="img" aria-label="Paired chart of ferritin per patient; the numbers are in the tables below"></div></div>
        <div class="card"><h2>Haemoglobin distribution (PAM 15)</h2><p class="sub">All initial and all post-treatment results, by sex · g/L</p><div class="chart" id="o-hb-box" role="img" aria-label="Box plot of haemoglobin; the numbers are in the tables below"></div></div>
        <div class="card"><h2>Ferritin distribution (PAM 16)</h2><p class="sub">All initial and all post-treatment results, by sex · µg/L</p><div class="chart" id="o-ferritin-box" role="img" aria-label="Box plot of ferritin; the numbers are in the tables below"></div></div>
      </div>
      <div class="card" style="margin-top:16px">
        <h2>Summary by sex</h2>
        <p class="sub">Medians over patients with both an initial and a post-treatment result (paired). "Below" = below the threshold.</p>
        <div class="scroll"><table class="num" id="o-summary"></table></div>
      </div>
      <details>
        <summary>Per-patient values</summary>
        <div class="scroll"><table class="num" id="o-patients"></table></div>
      </details>
      <details>
        <summary>The FHIR queries behind these numbers</summary>
        <pre id="o-query"></pre>
        <ul class="note">
          <li><b>Results:</b> Observation with LOINC 718-7 (haemoglobin, g/L) or 2276-4 (ferritin, µg/L), status not
            <code>entered-in-error</code>/<code>cancelled</code>, value from <code>valueQuantity</code> (g/dL is converted to g/L),
            date from <code>effectiveDateTime</code> (or <code>effectivePeriod.start</code>, else <code>issued</code>). Sex from the included Patient.</li>
          <li><b>PAM cohort:</b> patients with an IV iron MedicationRequest or a PAM EpisodeOfCare. Patients with results but neither are left out.</li>
          <li><b>IV iron:</b> MedicationRequest with route SNOMED 47625008 (intravenous) or an AMT IV iron product, status not cancelled /
            entered-in-error / draft. The <b>treatment date</b> is the earliest such <code>authoredOn</code>.</li>
          <li><b>Initial</b> = the latest result on or before the treatment date; <b>post-treatment</b> = the latest result after it. Patients
            not given IV iron are anchored on their PAM referral (<code>EpisodeOfCare.period.start</code>).</li>
          <li><b>Thresholds:</b> anaemia Hb &lt;120 g/L (female) / &lt;130 g/L (male); ferritin &lt;100 µg/L.</li>
          <li><b>Filters:</b> the rows are limited to patients in the cohort the filters select (joined on the patient).</li>
        </ul>
      </details>
      <p class="status" id="o-status" role="status"></p>`,

    async load(ctx, f) {
      const [observations, medications, episodes, scope] = await Promise.all([
        ctx.search(QUERIES.observations), ctx.search(QUERIES.medications), ctx.search(QUERIES.episodes), ctx.scope(f)]);
      return { cache: { observations, medications, episodes }, scope };
    },

    draw(ctx, data, f) {
      last = { ctx, data, f };
      if (!this.bound) {
        this.bound = true;
        for (const id of ['o-group', 'o-method']) $(id).addEventListener('change', () => {
          if (!last) return;
          PSD.results.outcomes = { key: PSD.filterKey(), ...this.draw(last.ctx, last.data, last.f) };
        });
      }
      const { cache, scope } = data;
      const method = $('o-method').value, group = $('o-group').value;
      const built = buildPatients(cache, method);
      const rows = built.rows.filter((r) => (group === 'all' || r.group === group) && (!scope || scope.patients.has(r.id)));
      const sum = summarise(rows);
      const all = sum[HB].all, fall = sum[FERRITIN].all;
      $('o-cohort').textContent = rows.length;
      $('o-paired').textContent = all.paired;
      $('o-awaiting').textContent = all.awaiting;
      $('o-hb-rise').textContent = all.medianChange === null ? '–' : (all.medianChange > 0 ? '+' : '') + fmt(all.medianChange);
      $('o-anaemic').textContent = `${all.belowInitial} → ${all.belowPost}`;
      $('o-lowferr').textContent = `${fall.belowInitial} → ${fall.belowPost}`;
      pairsChart('o-hb-pairs', rows, HB); pairsChart('o-ferritin-pairs', rows, FERRITIN);
      boxChart('o-hb-box', rows, HB); boxChart('o-ferritin-box', rows, FERRITIN);
      renderTables(rows, sum);
      $('o-query').textContent = showQueries(ctx.base, Object.values(QUERIES)) +
        (scope ? `\n\nCohort (the filters), joined on the patient:\n${showQueries(ctx.base, scope.queries)}` : '');
      const other = rows.filter((r) => !SEXES.includes(r.sex)).length;
      const st = $('o-status'); st.className = 'status';
      st.textContent = `${built.results} Hb/ferritin results; ${built.rows.length} PAM patients; ${built.outside} patient(s) with results but no PAM episode or IV iron left out` +
        (scope ? `; cohort: ${scope.patients.size} patients` : '') + (other ? `; ${other} with sex other/unknown (in tables, not charts)` : '');
      return { method, group, rows, summary: sum, outside: built.outside, results: built.results };
    },
  });
})();
