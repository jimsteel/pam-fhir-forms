// Demographics (PAM 17, 18, 19): solution B7, whose logic was inline in its page; ported here unchanged
// (summarise, the charts, the map). B7 already used the B8 filters, so the population is the same cohort.
(function () {
  const { $, esc, median, showQueries, font, plotOpts } = PSD.util;
  const BANDS = [[0, 49, '<50'], [50, 59, '50–59'], [60, 69, '60–69'], [70, 79, '70–79'], [80, 200, '80+']];
  const SEX = [['female', 'Female'], ['male', 'Male'], ['other', 'Other'], ['unknown', 'Unknown']];
  const COLOURS = { female: '#2a78d6', male: '#eb6834', other: '#1baf7a', unknown: '#8a8a85' };
  const layoutBase = {
    margin: { t: 10, r: 10, b: 40, l: 44 }, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font,
    yaxis: { gridcolor: '#E6ECF0', zeroline: false, rangemode: 'tozero', dtick: 2, title: { text: 'Patients' } },
    bargap: 0.35, bargroupgap: 0.08, hoverlabel: { bgcolor: '#fff' },
  };

  // Whole years from the date parts (new Date('YYYY-MM-DD') is UTC, so local getters shift it a day west of UTC)
  function ageOn(birthDate, onDate) {
    const [by, bm = 1, bd = 1] = birthDate.slice(0, 10).split('-').map(Number), [y, m, d] = onDate.slice(0, 10).split('-').map(Number);
    return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
  }

  function summarise(patients, referrals) {
    const out = { n: patients.length, ages: [], bands: {}, sex: {}, postcodes: {} };
    SEX.forEach(([s]) => { out.bands[s] = BANDS.map(() => 0); out.sex[s] = 0; });
    for (const p of patients) {
      const sex = SEX.some(([s]) => s === p.gender) ? p.gender : 'unknown';
      out.sex[sex]++;
      const ref = referrals.get(p.id);
      if (p.birthDate && ref?.authoredOn) {
        const age = ageOn(p.birthDate, ref.authoredOn);
        out.ages.push(age);
        out.bands[sex][BANDS.findIndex(([lo, hi]) => age >= lo && age <= hi)]++;
      }
      const addr = (p.address || []).find((a) => a.use === 'home') || (p.address || [])[0];
      const pc = addr?.postalCode || 'unknown';
      const e = (out.postcodes[pc] ??= { n: 0, suburbs: new Set() });
      e.n++; if (addr?.city) e.suburbs.add(addr.city);
    }
    return out;
  }

  // Centre and zoom to fit the points (falls back to Brisbane north)
  function fitView(pts) {
    if (!pts.length) return { center: { lat: -27.3, lon: 153.0 }, zoom: 8.5 };
    const lats = pts.map((p) => p[0]), lons = pts.map((p) => p[1]);
    const span = Math.max(Math.max(...lats) - Math.min(...lats), (Math.max(...lons) - Math.min(...lons)) * 0.8, 0.05);
    return { center: { lat: (Math.max(...lats) + Math.min(...lats)) / 2, lon: (Math.max(...lons) + Math.min(...lons)) / 2 },
      zoom: Math.max(4, Math.min(12, Math.log2(360 / span) - 0.9)) };
  }

  PSD.register({
    id: 'demographics', prefix: 'd', label: 'Demographics',
    note: 'always the filtered cohort, as in B7: patients with a matching referral and a matching waitlist entry (with no filter, every ' +
      'referred patient who is on the waitlist). Age is at the latest matching referral.',
    html: `
      <div class="tiles">
        <div class="tile"><div class="n" id="d-patients">–</div><div class="l">Patients referred</div></div>
        <div class="tile"><div class="n" id="d-age">–</div><div class="l">Median age at referral</div></div>
        <div class="tile"><div class="n" id="d-female">–</div><div class="l">Female</div></div>
        <div class="tile"><div class="n" id="d-postcodes">–</div><div class="l">Postcodes</div></div>
      </div>
      <div class="charts">
        <div class="card"><h2>Age at referral (PAM 17)</h2><p class="sub">Patients per age band, by sex</p><div class="chart" id="d-age-chart" role="img" aria-label="Grouped bar chart of patients by age band and sex; the numbers are in the table below"></div>
          <div class="scroll"><table class="num" id="d-age-table"></table></div></div>
        <div class="card"><h2>Sex (PAM 18)</h2><p class="sub">Patients by administrative gender</p><div class="chart" id="d-sex-chart" role="img" aria-label="Bar chart of patients by sex; each bar is labelled with its count and the axis names the sex"></div></div>
        <div class="card wide"><h2>Where patients live (PAM 19)</h2><p class="sub">Patients per home postcode (Queensland), circle area ∝ patients; the table lists every postcode</p>
          <div class="map-wrap">
            <div><div class="map" id="d-map" role="img" aria-label="Map of patients per home postcode; the same numbers are in the table beside it"></div>
              <p class="attr">Postcode centroids: ABS ASGS 2021 Postal Areas (CC BY 4.0). Basemap © OpenStreetMap contributors © CARTO.</p></div>
            <div class="scroll"><table id="d-pc-table"><thead><tr><th>Postcode</th><th>Suburb(s)</th><th class="n">Patients</th></tr></thead><tbody></tbody></table></div>
          </div>
        </div>
      </div>
      <details>
        <summary>The FHIR queries behind this view</summary>
        <pre id="d-query"></pre>
        <p class="note">The filters resolve the cohort with two ServiceRequest searches (the referral to blood management and the surgical
          waitlist entry, joined on the patient); then one Patient search reads the cohort by <code>_id</code> (patients already read are
          not read again). Age is computed at the referral date. Postcode is <code>Patient.address</code> (home, else first).</p>
      </details>
      <p class="status" id="d-status" role="status"></p>`,

    async load(ctx, f) {
      const c = await ctx.cohort(f);
      const patients = await ctx.patients(c.patientIds);
      return { c, patients };
    },

    draw(ctx, { c, patients }) {
      const s = summarise(patients, c.referrals);
      $('d-patients').textContent = s.n;
      $('d-age').textContent = s.ages.length ? median(s.ages) : '–';
      $('d-female').textContent = s.n ? `${Math.round((100 * s.sex.female) / s.n)}%` : '–';
      const pcs = Object.entries(s.postcodes).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]));
      $('d-postcodes').textContent = pcs.filter(([pc]) => pc !== 'unknown').length;

      const present = SEX.filter(([k]) => s.sex[k] > 0);
      Plotly.react('d-age-chart', present.map(([k, label]) => ({
        type: 'bar', name: label, x: BANDS.map((b) => b[2]), y: s.bands[k], marker: { color: COLOURS[k], cornerradius: 4 },
        hovertemplate: `${label}, %{x}: %{y} patients<extra></extra>`,
      })), { ...layoutBase, margin: { ...layoutBase.margin, b: 70 }, barmode: 'group', legend: { orientation: 'h', y: -0.28 }, xaxis: { title: { text: 'Age band (years)' } } }, plotOpts);
      $('d-age-table').innerHTML = `<tr><th>Sex</th>${BANDS.map((b) => `<th>${esc(b[2])}</th>`).join('')}<th>Total</th></tr>` +
        present.map(([k, label]) => `<tr><td>${label}</td>${s.bands[k].map((n) => `<td>${n}</td>`).join('')}<td>${s.sex[k]}</td></tr>`).join('');

      Plotly.react('d-sex-chart', [{
        type: 'bar', x: present.map(([, l]) => l), y: present.map(([k]) => s.sex[k]), text: present.map(([k]) => s.sex[k]),
        textposition: 'outside', cliponaxis: false, marker: { color: present.map(([k]) => COLOURS[k]), cornerradius: 4 },
        hovertemplate: '%{x}: %{y} patients<extra></extra>', width: 0.5,
      }], { ...layoutBase, showlegend: false }, plotOpts);

      const C = window.QLD_POSTCODE_CENTROIDS;
      const located = pcs.filter(([pc]) => C[pc]);
      const max = Math.max(1, ...located.map(([, e]) => e.n));
      Plotly.react('d-map', [{
        type: 'scattermap', mode: 'markers+text',
        lat: located.map(([pc]) => C[pc][0]), lon: located.map(([pc]) => C[pc][1]),
        text: located.map(([, e]) => String(e.n)), textfont: { color: '#ffffff', size: 11 },
        customdata: located.map(([pc, e]) => [pc, [...e.suburbs].join(', ')]),
        marker: { size: located.map(([, e]) => 14 + 30 * Math.sqrt(e.n / max)), color: '#2a78d6', opacity: 0.85 },
        hovertemplate: '%{customdata[0]} %{customdata[1]}: %{text} patients<extra></extra>',
      }], { margin: { t: 0, r: 0, b: 0, l: 0 }, showlegend: false, map: { style: 'carto-positron', ...fitView(located.map(([pc]) => C[pc])) } }, plotOpts);
      document.querySelector('#d-pc-table tbody').innerHTML = pcs.map(([pc, e]) =>
        `<tr><td>${esc(pc)}${C[pc] || pc === 'unknown' ? '' : ' (not on map)'}</td><td>${esc([...e.suburbs].join(', '))}</td><td class="n">${e.n}</td></tr>`).join('')
        || '<tr><td colspan="3">No patients</td></tr>';

      $('d-query').textContent = showQueries(ctx.base, [c.queries.referral, c.queries.waitlist, 'Patient?_id=<cohort ids>']);
      const st = $('d-status'); st.className = 'status';
      st.textContent = `${patients.length} patients have both a matching referral (${c.referrals.size} matched) and a matching waitlist entry (${c.waitlist.size} matched)`;
      return { n: s.n, sex: s.sex, bands: s.bands, postcodes: Object.fromEntries(Object.entries(s.postcodes).map(([k, v]) => [k, v.n])), medianAge: median(s.ages) };
    },
  });
})();
