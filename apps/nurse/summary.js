// Patient summary view: the UI of solutions/B1-patient-summary/app.js, ported to take the patient id
// from the route (#patient/<id>) instead of the launch context. Decision rules come from B1's logic.js
// (loaded from ../solutions/B1-patient-summary/logic.js as window.PamLogic). Element ids carry a "pt-" prefix.
// NurseSummary.show(client, pid, today) loads and renders one patient; a newer call supersedes an older one.
// Shared with apps/gp-practice (as ../nurse/summary.js): the view's markup is built here, into an empty
// <section id="view-patient" data-back="Worklist">, so both pages carry the same summary. New over B1: each open
// follow-up shows its owner ("· Dr Nadia Okafor (GP)"), from Task:owner and the GP PractitionerRoles (common.js).
(function () {
  const { GP_ROLES_QUERY, getter, ownerDirectory, ownerHtml } = window.PamCommon;
  const L = window.PamLogic;
  const LOCAL = 'https://jimsteel.github.io/pam-fhir-forms/CodeSystem';
  const COLOURS = { series: '#00738F', threshold: '#B9531A', treatment: '#5B6B78', surgery: '#0A2033', grid: '#E6ECF0' };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fmtDate = (s) => (s ? new Date(s.substring(0, 10) + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const text = (cc) => cc?.text || cc?.coding?.[0]?.display || cc?.coding?.[0]?.code || '';
  const localCode = (ccs, cs) => (ccs || []).flatMap((c) => c.coding || []).find((c) => c.system === `${LOCAL}/${cs}`);
  const humanName = (r) => { const n = (r?.name || [])[0]; return n ? [(n.prefix || []).join(' '), (n.given || []).join(' '), n.family].filter(Boolean).join(' ') : ''; };

  let seq = 0, shown = null; // shown: `${pid}|${today}` of the last completed render
  const appTitle = document.title;

  // Build the view once (ids are "pt-" prefixed; style.css scopes its rules under #view-patient)
  function mount() {
    const view = $('view-patient');
    if (!view || $('pt-who')) return;
    const back = view.dataset.back || 'Worklist';
    view.innerHTML = `
    <a href="#" class="back" id="pt-back">&larr; ${esc(back)}</a>
    <h2 id="pt-who">Loading…</h2>
    <div id="pt-message"></div>
    <div class="tiles">
      <div class="tile"><div class="l">Pathway (latest results)</div><div class="d" id="pt-t-pathway">–</div></div>
      <div class="tile"><div class="l">Days to surgery</div><div class="n" id="pt-t-days">–</div><div class="d" id="pt-t-surgery"></div></div>
      <div class="tile"><div class="l">With the blood management team</div><div class="n" id="pt-t-episode">–</div><div class="d" id="pt-t-episode-d"></div></div>
      <div class="tile"><div class="l">Treatments ordered</div><div class="n" id="pt-t-treat">–</div><div class="d" id="pt-t-treat-d"></div></div>
    </div>

    <div class="charts">
      <div class="card"><h2>Haemoglobin</h2><p class="sub" id="pt-hb-sub">g/L · LOINC 718-7</p><div class="chart" id="pt-hb-chart"></div></div>
      <div class="card"><h2>Ferritin</h2><p class="sub">µg/L · LOINC 2276-4 · iron deficiency below 100</p><div class="chart" id="pt-ferritin-chart"></div></div>
    </div>

    <div class="grid2">
      <div class="card"><h2>Pathology</h2><p class="sub">Earliest (at referral) and latest result of each test</p><div id="pt-labs"></div></div>
      <div class="card"><h2>Pathway classification</h2><p class="sub">Calculated from the results with the track's draft decision rules</p><div id="pt-classes"></div></div>
    </div>

    <div class="grid2">
      <div class="card"><h2>Treatments</h2><p class="sub">MedicationRequest, newest first</p><div id="pt-treatments"></div></div>
      <div class="card"><h2>Surgery, diagnosis and follow-up</h2><p class="sub">ServiceRequest, Condition, Task</p><div id="pt-other"></div></div>
    </div>

    <details>
      <summary>The FHIR queries behind this page</summary>
      <pre id="pt-queries"></pre>
    </details>
    <p class="muted" id="pt-source"></p>`;
  }
  mount();

  // Clear the previous patient's figures so they are never shown under a new name
  function reset(pid) {
    $('pt-who').textContent = `Loading patient ${pid}…`;
    $('pt-message').innerHTML = '';
    for (const id of ['pt-t-pathway', 'pt-t-days', 'pt-t-episode', 'pt-t-treat']) $(id).textContent = '–';
    for (const id of ['pt-t-surgery', 'pt-t-episode-d', 'pt-t-treat-d', 'pt-labs', 'pt-classes', 'pt-treatments', 'pt-other', 'pt-queries', 'pt-source']) $(id).innerHTML = '';
    for (const id of ['pt-hb-chart', 'pt-ferritin-chart']) Plotly.purge($(id));
  }

  async function show(client, pid, TODAY) {
    const key = `${pid}|${TODAY}`;
    if (shown === key) { resize(); return; }
    const my = ++seq;
    shown = null;
    window.NURSE_SUMMARY = null;
    reset(pid);
    try {
      await load(client, pid, TODAY, () => my === seq);
      if (my !== seq) return;
      shown = key;
      window.NURSE_SUMMARY = { pid, today: TODAY, ok: true };
    } catch (err) {
      if (my !== seq) return;
      $('pt-who').textContent = 'Error';
      $('pt-message').innerHTML = '<div class="card error">' + esc(err?.message || err) + '</div>';
      window.NURSE_SUMMARY = { pid, today: TODAY, ok: false, error: String(err?.message || err) };
    }
  }

  function resize() { for (const id of ['pt-hb-chart', 'pt-ferritin-chart']) if ($(id).data) Plotly.Plots.resize($(id)); }

  async function load(client, pid, TODAY, current) {
    $('pt-source').textContent = 'FHIR server: ' + client.state.serverUrl + ' · today = ' + TODAY;
    const id = encodeURIComponent(pid);
    // '|' as %7C: Meld rejects a raw '|'
    const loinc = [...Object.values(L.LOINC), ...Object.keys(L.LOINC_ALSO)].map((c) => 'http://loinc.org%7C' + c).join(',');
    // Task:owner and the GP roles are new over B1: they name who owns each open follow-up
    const queries = {
      patient: `Patient/${id}`,
      obs: `Observation?patient=${id}&code=${loinc}&_count=200`,
      sr: `ServiceRequest?patient=${id}&_include=ServiceRequest:performer&_include=ServiceRequest:requester&_count=100`,
      meds: `MedicationRequest?patient=${id}&_include=MedicationRequest:requester&_count=100`,
      episodes: `EpisodeOfCare?patient=${id}&_include=EpisodeOfCare:care-manager&_count=50`,
      conditions: `Condition?patient=${id}&_count=100`,
      tasks: `Task?patient=${id}&_include=Task:owner&_count=100`,
      gpRoles: GP_ROLES_QUERY,
    };
    $('pt-queries').textContent = Object.values(queries).map((q) => 'GET ' + client.state.serverUrl + '/' + q.replaceAll('%7C', '|')).join('\n');

    // getter (common.js) sends each system's scheme encoded, for the SMART launcher's proxy
    const fetch = getter(client);
    const get = (q) => fetch(q).catch((e) => { console.warn(q, e); return { error: e }; });
    const [patient, obs, sr, meds, episodes, conditions, tasks, gpRoles] = await Promise.all(Object.values(queries).map(get));
    if (!current()) return;
    if (patient.error) throw patient.error;

    // Included resources (Practitioner, Organization) by reference
    const byRef = {};
    for (const r of [sr, meds, episodes].flatMap((x) => (Array.isArray(x) ? x : []))) byRef[`${r.resourceType}/${r.id}`] = r;
    const refName = (ref) => {
      if (!ref) return '';
      const r = byRef[ref.reference];
      const name = r && (typeof r.name === 'string' ? r.name : humanName(r));  // Organization.name is a string
      return (name || ref.display || ref.reference || '').replace(' (synthetic)', '');
    };
    const only = (xs, type) => (Array.isArray(xs) ? xs.filter((r) => r.resourceType === type) : []);

    // --- Patient
    const sex = patient.gender;
    // Whole years, birthday-exact (floor(days / 365.25) is a year short on some birthdays)
    const wholeYears = (b, d) => { const [by, bm = 1, bd = 1] = b.split('-').map(Number), [y, m, dd] = d.split('-').map(Number); return y - by - (m < bm || (m === bm && dd < bd) ? 1 : 0); };
    const age = patient.birthDate ? wholeYears(patient.birthDate, TODAY) : null;
    $('pt-who').textContent = `${humanName(patient)} · ${sex || 'sex not recorded'}${age != null ? ', ' + age + ' years' : ''} · born ${fmtDate(patient.birthDate)} · id ${patient.id}`;
    document.title = `${humanName(patient) || patient.id} · ${appTitle}`;

    // --- Pathology and classification
    const series = L.seriesByTest(only(obs, 'Observation'));
    const initial = L.initialValues(series), latest = L.valuesAt(series, null);
    const cInitial = L.classify({ sex, ...initial }), cLatest = L.classify({ sex, ...latest });
    $('pt-t-pathway').innerHTML = `<span class="tone ${cLatest.tone}">${esc(cLatest.pathway)}</span>`;

    const units = { hb: 'g/L', ferritin: 'µg/L', tsat: '%', crp: 'mg/L' };
    const names = { hb: 'Haemoglobin', ferritin: 'Ferritin', tsat: 'Transferrin saturation', crp: 'CRP' };
    const abnormal = { hb: (v) => cLatest.hbThreshold != null && v < cLatest.hbThreshold, ferritin: (v) => v < L.FERRITIN_LOW, tsat: (v) => v < L.TSAT_LOW, crp: (v) => v > L.CRP_HIGH };
    const cell = (k, x) => (x ? `<span class="${abnormal[k](x.value) ? 'flag' : ''}">${esc(x.value)}</span> <span class="muted">${fmtDate(x.date)}</span>` : '<span class="muted">–</span>');
    $('pt-labs').innerHTML = '<table><tr><th>Test</th><th>Earliest</th><th>Latest</th><th>n</th></tr>' +
      Object.keys(units).map((k) => { const xs = series[k]; return `<tr><td>${names[k]} <span class="muted">${units[k]}</span></td><td>${cell(k, xs[0])}</td><td>${xs.length > 1 ? cell(k, xs[xs.length - 1]) : '<span class="muted">–</span>'}</td><td>${xs.length}</td></tr>`; }).join('') +
      '</table><p class="muted">Red: outside the threshold (Hb &lt; ' + (cLatest.hbThreshold ?? '?') + ' for ' + esc(sex || 'unknown sex') +
      ', ferritin &lt; 100, TSAT &lt; 20, CRP &gt; 10).</p>';

    const yn = (b) => (b === null ? '<span class="muted">unknown</span>' : b ? 'yes' : 'no');
    $('pt-classes').innerHTML = '<table><tr><th></th><th>At referral</th><th>Latest</th></tr>' +
      `<tr><td>Anaemia</td><td>${yn(cInitial.anaemia)}</td><td>${yn(cLatest.anaemia)}</td></tr>` +
      `<tr><td>Iron deficiency</td><td>${yn(cInitial.ironDeficiency)}</td><td>${yn(cLatest.ironDeficiency)}</td></tr>` +
      `<tr><td>Inflammation</td><td>${yn(cInitial.inflammation)}</td><td>${yn(cLatest.inflammation)}</td></tr>` +
      `<tr><td>Pathway</td><td><span class="tone ${cInitial.tone}">${esc(cInitial.pathway)}</span></td><td><span class="tone ${cLatest.tone}">${esc(cLatest.pathway)}</span></td></tr></table>` +
      '<p class="muted">Anaemia: Hb &lt; 130 g/L (male) / 120 g/L (female). Iron deficiency: ferritin &lt; 100 µg/L, or TSAT &lt; 20% with ferritin 100–300. Inflammation: CRP &gt; 10 mg/L. "At referral" uses each test\'s earliest result; "latest" its newest.</p>';

    // --- Surgery: the waitlist entry is the ServiceRequest with an elective category; the referral has a referral source
    const srs = only(sr, 'ServiceRequest').filter((s) => !['entered-in-error', 'revoked'].includes(s.status));
    const waitlist = srs.filter((s) => localCode(s.category, 'elective-category') || (s.occurrenceDateTime && !localCode(s.category, 'referral-source')))
      .sort((a, b) => (a.occurrenceDateTime || '').localeCompare(b.occurrenceDateTime || ''));
    // The next booked surgery from today, else the most recent one
    const surgery = waitlist.find((s) => (s.occurrenceDateTime || '').substring(0, 10) >= TODAY) || waitlist[waitlist.length - 1];
    const referral = srs.filter((s) => localCode(s.category, 'referral-source')).sort((a, b) => (b.authoredOn || '').localeCompare(a.authoredOn || ''))[0];
    const surgeryDate = surgery?.occurrenceDateTime?.substring(0, 10);
    if (surgeryDate) {
      const d = L.daysBetween(TODAY, surgeryDate);
      $('pt-t-days').textContent = d >= 0 ? d : `${-d} days ago`;
      $('pt-t-surgery').innerHTML = `${esc(text(surgery.code))} on ${fmtDate(surgeryDate)}<br><span class="muted">${esc(refName(surgery.performer?.[0]))} · ${esc(localCode(surgery.category, 'elective-category')?.display || '')}</span>`;
    } else {
      $('pt-t-days').textContent = '–';
      $('pt-t-surgery').innerHTML = '<span class="muted">No booked surgery (waitlist ServiceRequest) found</span>';
    }

    // --- Episode with the blood management team (days with the team = EpisodeOfCare.period length)
    const eps = only(episodes, 'EpisodeOfCare').filter((e) => e.status !== 'entered-in-error').sort((a, b) => (b.period?.start || '').localeCompare(a.period?.start || ''));
    const ep = eps[0];
    if (ep?.period?.start) {
      const end = ep.period.end?.substring(0, 10) || TODAY;
      const label = { active: 'Being managed', finished: 'Cleared', planned: 'Planned', waitlist: 'Waitlist', onhold: 'On hold', cancelled: 'Cancelled' }[ep.status] || ep.status;
      $('pt-t-episode').textContent = L.daysBetween(ep.period.start.substring(0, 10), end) + ' days';
      $('pt-t-episode-d').innerHTML = `${esc(label)} · referred ${fmtDate(ep.period.start)}${ep.period.end ? ' · cleared ' + fmtDate(ep.period.end) : ''}` +
        (ep.careManager ? `<br><span class="muted">Nurse: ${esc(refName(ep.careManager))}</span>` : '');
    } else {
      $('pt-t-episode').textContent = '–';
      $('pt-t-episode-d').innerHTML = '<span class="muted">No EpisodeOfCare found</span>';
    }

    // --- Treatments
    const mrs = only(meds, 'MedicationRequest').filter((m) => !['entered-in-error', 'cancelled'].includes(m.status))
      .sort((a, b) => (b.authoredOn || '').localeCompare(a.authoredOn || ''));
    const dose = (m) => { const q = m.dosageInstruction?.[0]?.doseAndRate?.[0]?.doseQuantity; return q ? `${q.value} ${q.unit || q.code || ''}` : (m.dosageInstruction?.[0]?.text || ''); };
    const medName = (m) => text(m.medicationCodeableConcept) || m.medicationReference?.display || m.medicationReference?.reference || '';
    $('pt-t-treat').textContent = mrs.length;
    $('pt-t-treat-d').innerHTML = mrs.length ? `Latest: ${esc(medName(mrs[0]).replace(/ injection.*$/, ''))}, ${fmtDate(mrs[0].authoredOn)}` : '<span class="muted">No MedicationRequest recorded</span>';
    $('pt-treatments').innerHTML = mrs.length
      ? '<table><tr><th>Date</th><th>Medication</th><th>Dose</th><th>Status</th></tr>' + mrs.map((m) =>
        `<tr><td>${fmtDate(m.authoredOn)}</td><td>${esc(medName(m))}<br><span class="muted">${esc(refName(m.requester))}</span></td><td>${esc(dose(m))}</td><td>${esc(m.status)}</td></tr>`).join('') + '</table>'
      : '<p class="muted">No treatments recorded.</p>';

    // --- Surgery details, diagnosis, follow-up tasks
    const conds = only(conditions, 'Condition').filter((c) => text(c.verificationStatus) !== 'entered-in-error');
    const owners = ownerDirectory([...(Array.isArray(gpRoles) ? gpRoles : []), ...(Array.isArray(tasks) ? tasks : [])]);
    const openTasks = only(tasks, 'Task').filter((t) => !['completed', 'cancelled', 'entered-in-error', 'rejected', 'failed'].includes(t.status));
    $('pt-other').innerHTML = '<table>' +
      `<tr><th>Surgery</th><td>${surgery ? `${esc(text(surgery.code))}, ${fmtDate(surgeryDate)}<br><span class="muted">${esc(refName(surgery.performer?.[0]))} · ${esc(refName(surgery.requester))}</span>` : '<span class="muted">none found</span>'}</td></tr>` +
      `<tr><th>Referred by</th><td>${referral ? `${esc(localCode(referral.category, 'referral-source').display)}, ${fmtDate(referral.authoredOn)}` : '<span class="muted">no referral found</span>'}</td></tr>` +
      `<tr><th>Recorded diagnosis</th><td>${conds.length ? conds.map((c) => `${esc(text(c.code) || '(no code)')} <span class="muted">${fmtDate(c.recordedDate || c.onsetDateTime)}</span>`).join('<br>') : '<span class="muted">none</span>'}</td></tr>` +
      `<tr><th>Open follow-ups</th><td>${openTasks.length ? openTasks.map((t) => `${esc(text(t.code) || t.description)} <span class="muted">due ${fmtDate(t.restriction?.period?.end || t.executionPeriod?.end)}</span>${ownerHtml(owners.who(t.owner))}`).join('<br>') : '<span class="muted">none</span>'}</td></tr>` +
      '</table>';

    // --- Charts: one test each (one y axis), threshold lines, IV iron dates and the surgery date as markers
    const events = [
      // One line per order; only the earliest is labelled, so several orders close together stay legible
      ...mrs.filter((m) => m.authoredOn).map((m) => m.authoredOn.substring(0, 10)).sort()
        .map((date, i, all) => ({ date, label: i === 0 ? (all.length > 1 ? `IV iron (${all.length})` : 'IV iron') : '', colour: COLOURS.treatment })),
      ...(surgeryDate ? [{ date: surgeryDate, label: 'Surgery', colour: COLOURS.surgery }] : []),
    ];
    const hbT = cLatest.hbThreshold;
    $('pt-hb-sub').textContent = 'g/L · LOINC 718-7 · ' + (hbT ? `anaemia below ${hbT} (${sex})` : 'no sex recorded, so no threshold');
    await trend('pt-hb-chart', series.hb, 'Hb', 'g/L', hbT ? [{ y: hbT, label: `Anaemia < ${hbT} g/L` }] : [], events);
    await trend('pt-ferritin-chart', series.ferritin, 'Ferritin', 'µg/L', [{ y: L.FERRITIN_LOW, label: 'Iron deficiency < 100 µg/L' }], events);
  }

  function trend(el, points, name, unit, thresholds, events) {
    const x = points.map((p) => p.date), y = points.map((p) => p.value);
    const dates = [...x, ...events.map((e) => e.date)].sort();
    const pad = 7 * 86400000;
    const range = dates.length ? [new Date(new Date(dates[0]).getTime() - pad), new Date(new Date(dates[dates.length - 1]).getTime() + pad)] : undefined;
    const ys = [...y, ...thresholds.map((t) => t.y)];
    const yRange = ys.length ? [Math.max(0, Math.min(...ys) * 0.8), Math.max(...ys) * 1.15] : undefined;
    const shapes = [], annotations = [];
    for (const t of thresholds) {
      shapes.push({ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: t.y, y1: t.y, line: { color: COLOURS.threshold, width: 2, dash: 'dash' } });
      annotations.push({ xref: 'paper', x: 0, y: t.y, yanchor: 'bottom', xanchor: 'left', text: t.label, showarrow: false, font: { size: 11, color: COLOURS.threshold } });
    }
    for (const e of events) {
      shapes.push({ type: 'line', yref: 'paper', y0: 0, y1: 1, x0: e.date, x1: e.date, line: { color: e.colour, width: 1, dash: 'dot' } });
      if (e.label) annotations.push({ yref: 'paper', y: 1, x: e.date, yanchor: 'bottom', xanchor: 'left', text: e.label, showarrow: false, font: { size: 11, color: e.colour } });
    }
    const trace = { type: 'scatter', mode: 'lines+markers', name, x, y, line: { color: COLOURS.series, width: 2 }, marker: { color: COLOURS.series, size: 9 },
      hovertemplate: `%{x|%d %b %Y}<br>${name} <b>%{y}</b> ${unit}<extra></extra>` };
    return Plotly.react(el, points.length ? [trace] : [], {
      margin: { t: 28, r: 16, b: 36, l: 48 }, showlegend: false, hovermode: 'closest',
      xaxis: { type: 'date', range, gridcolor: COLOURS.grid }, yaxis: { title: { text: unit }, range: yRange, gridcolor: COLOURS.grid, zeroline: false },
      shapes, annotations: points.length ? annotations : [{ xref: 'paper', yref: 'paper', x: 0.5, y: 0.5, text: `No ${name} results`, showarrow: false }],
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font: { family: 'system-ui, sans-serif', size: 12, color: '#0A2033' },
    }, { displayModeBar: false, responsive: true });
  }

  window.NurseSummary = { show, resize };
})();
