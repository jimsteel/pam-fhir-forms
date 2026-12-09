// Practice worklist: a general practice's patients in patient blood management (PAM), with their GP's open tasks.
// Helpers from ../nurse/common.js (PamCommon); Hb thresholds from ../solutions/B1-patient-summary/logic.js (PamLogic).
// GpPractice.show(client) loads (once per practice) and renders; the practice and GP filter live in the URL
// (?practice=<Organization id>&gp=<Practitioner id>|all). Element ids carry a "gp-" prefix.
(function () {
  const { LOCAL, OPEN_TASK, GP_ROLES_QUERY, day, ref, refType, esc, daysBetween, wholeYears, humanName, text, chunks, taskDue,
    localToday, dueBadge, lab, getter, shown, isGpRole, ownerDirectory, ownerHtml } = window.PamCommon;
  const L = window.PamLogic;
  const LOINC = 'http://loinc.org', HB = '718-7', FERRITIN = '2276-4';
  const $ = (id) => document.getElementById(id);
  const statusEl = $('gp-status');
  const params = new URLSearchParams(location.search);
  $('gp-today').value = params.get('today') || localToday();
  const today = () => $('gp-today').value || localToday();
  const subjects = (pids) => pids.map((p) => 'Patient/' + p).join(',');

  // '|' written as %7C: Meld's gateway rejects a raw '|'
  const QUERIES = {
    roles: GP_ROLES_QUERY,
    userRoles: (practitioner) => `PractitionerRole?practitioner=${encodeURIComponent(practitioner)}&_include=PractitionerRole:organization&_count=50`,
    patients: (roleIds) => `Patient?general-practitioner=${roleIds.map((r) => 'PractitionerRole/' + r).join(',')}&_count=200`,
    episodes: (pids) => `EpisodeOfCare?type=${LOCAL}/episode-type%7Cpam&patient=${subjects(pids)}&_count=200`,
    waitlist: (pids) => `ServiceRequest?category=${LOCAL}/elective-category%7C&subject=${subjects(pids)}&_include=ServiceRequest:performer&_count=200`,
    labs: (pids) => `Observation?code=${LOINC}%7C${HB},${LOINC}%7C${FERRITIN}&subject=${subjects(pids)}&_count=500`,
    tasks: (owners) => `Task?owner=${owners.join(',')}&status=${OPEN_TASK.join(',')}&_count=200`,
    done: (owners) => `Task?owner=${owners.join(',')}&status=completed&_count=200`,
  };

  let client = null, get = null, dir = null, user, dataCache = {}, seq = 0;
  const practice = () => $('gp-practice').value;
  // gp filter: a Practitioner id, or '' for the whole practice ('all' in the URL)
  const gpFilter = () => ($('gp-gp').value === 'all' ? '' : $('gp-gp').value);

  // --- Practices and their GPs (from the GP PractitionerRoles) ---------------------------------------------
  async function loadDirectory() {
    const res = await get(QUERIES.roles);
    const byKey = Object.fromEntries(res.map((r) => [`${r.resourceType}/${r.id}`, r]));
    const practices = {};
    for (const role of res.filter(isGpRole)) {
      const orgId = ref(role.organization);
      if (!orgId || refType(role.organization) !== 'Organization') continue;
      const org = byKey[`Organization/${orgId}`];
      const p = (practices[orgId] ??= { id: orgId, name: (org?.name || role.organization.display || orgId).replace(' (synthetic)', ''), gps: [] });
      const pr = byKey[`Practitioner/${ref(role.practitioner)}`];
      p.gps.push({ id: ref(role.practitioner), roleId: role.id, name: pr ? humanName(pr) : (role.practitioner?.display || ref(role.practitioner)) });
    }
    for (const p of Object.values(practices)) p.gps.sort((a, b) => a.name.localeCompare(b.name));
    return { practices, owners: ownerDirectory(res) };
  }

  // The launch's user: a Practitioner with a PractitionerRole at one of the practices (a GP role gives "My patients")
  async function resolveUser(fhirUser) {
    const m = /(?:^|\/)Practitioner\/([^/]+)$/.exec(fhirUser || '');
    if (!m) return null;
    const roles = (await get(QUERIES.userRoles(m[1]))).filter((r) => r.resourceType === 'PractitionerRole' && r.active !== false);
    const atPractice = roles.filter((r) => dir.practices[ref(r.organization)]);
    const role = atPractice.find(isGpRole) || atPractice[0];
    if (!role) return { practitionerId: m[1], practiceId: null, gp: null };
    return { practitionerId: m[1], practiceId: ref(role.organization), gp: isGpRole(role) ? m[1] : null };
  }

  // --- Data for one practice ----------------------------------------------------------------------------
  async function loadPractice(p) {
    const patients = await get(QUERIES.patients(p.gps.map((g) => g.roleId)));
    const pids = [...new Set(patients.filter((r) => r.resourceType === 'Patient').map((r) => r.id))];
    const owners = p.gps.flatMap((g) => [`Practitioner/${g.id}`, `PractitionerRole/${g.roleId}`]);
    const episodes = [], waitlist = [], labs = [];
    const [tasks, done] = await Promise.all([pids.length ? get(QUERIES.tasks(owners)) : [], pids.length ? get(QUERIES.done(owners)) : [],
      ...chunks(pids, 20).map(async (c) => {
        const [e, w, l] = await Promise.all([get(QUERIES.episodes(c)), get(QUERIES.waitlist(c)), get(QUERIES.labs(c))]);
        episodes.push(...e); waitlist.push(...w); labs.push(...l);
      })]);
    return { patients, episodes, waitlist, labs, tasks, done };
  }

  function build(p, data, TODAY, gp) {
    const roleToGp = Object.fromEntries(p.gps.map((g) => [g.roleId, g]));
    const gpOf = (pt) => (pt.generalPractitioner || []).map((r) => (refType(r) === 'PractitionerRole' ? roleToGp[ref(r)] : null)).find(Boolean);
    const rows = [];
    for (const pt of data.patients.filter((r) => r.resourceType === 'Patient')) {
      const g = gpOf(pt);
      if (!g || (gp && g.id !== gp)) continue;
      const ep = data.episodes.filter((e) => e.resourceType === 'EpisodeOfCare' && ref(e.patient) === pt.id && e.status !== 'entered-in-error')
        .sort((a, b) => (b.period?.start || '').localeCompare(a.period?.start || ''))[0];
      if (!ep) continue;
      // Surgery: the next booked waitlist entry from today, else the most recent one (as the patient summary)
      const surgeries = data.waitlist.filter((s) => s.resourceType === 'ServiceRequest' && ref(s.subject) === pt.id && !['entered-in-error', 'revoked'].includes(s.status))
        .map((s) => ({ s, date: day(s.occurrenceDateTime || s.occurrencePeriod?.start) })).filter((x) => x.date).sort((a, b) => a.date.localeCompare(b.date));
      const surgery = surgeries.find((x) => x.date >= TODAY) || surgeries[surgeries.length - 1];
      const latest = (code) => data.labs.filter((o) => o.resourceType === 'Observation' && ref(o.subject) === pt.id && (o.code?.coding || []).some((c) => c.system === LOINC && c.code === code) && o.valueQuantity)
        .map((o) => ({ value: o.valueQuantity.value, date: day(o.effectiveDateTime || o.effectivePeriod?.start || o.issued) })).sort((a, b) => b.date.localeCompare(a.date))[0] || null;
      const tasks = data.tasks.filter((t) => t.resourceType === 'Task' && ref(t.for) === pt.id && OPEN_TASK.includes(t.status))
        .map((t) => { const due = taskDue(t) || null; return { id: t.id, text: t.description || text(t.code), due, status: t.status, daysToDue: due ? daysBetween(TODAY, due) : null, owner: t.owner }; })
        .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
      rows.push({
        patientId: pt.id, name: humanName(pt), sex: pt.gender || '', age: pt.birthDate ? wholeYears(pt.birthDate, TODAY) : null,
        episodeId: ep.id, episodeStatus: ep.status, referred: day(ep.period?.start), cleared: day(ep.period?.end),
        surgeryDate: surgery?.date || null, surgeryText: surgery ? text(surgery.s.code) : '', daysToSurgery: surgery ? daysBetween(TODAY, surgery.date) : null,
        gp: g.id, gpName: g.name, hb: latest(HB), ferritin: latest(FERRITIN), tasks,
      });
    }
    // Open tasks soonest due first, then surgery date (none last), then name
    const firstDue = (r) => (r.tasks.length ? r.tasks[0].due || '9998' : '9999');
    rows.sort((a, b) => firstDue(a).localeCompare(firstDue(b)) || (a.surgeryDate || '9999').localeCompare(b.surgeryDate || '9999') || a.name.localeCompare(b.name));
    // Recently completed: the data has no completion date, so executionPeriod.end, else lastModified, else the due date
    const inList = new Set(rows.map((r) => r.patientId));
    const done = data.done.filter((t) => t.resourceType === 'Task' && t.status === 'completed' && inList.has(ref(t.for)))
      .map((t) => { const completed = day(t.executionPeriod?.end || t.lastModified); return { id: t.id, patientId: ref(t.for), text: t.description || text(t.code), date: completed || taskDue(t), dateIsDue: !completed, owner: t.owner }; })
      .filter((t) => t.date && t.date <= TODAY).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)).slice(0, 10);
    const allTasks = rows.flatMap((r) => r.tasks);
    const tiles = { pam: rows.length, managed: rows.filter((r) => r.episodeStatus === 'active').length, open: allTasks.length, overdue: allTasks.filter((t) => t.daysToDue !== null && t.daysToDue < 0).length };
    return { rows, done, tiles };
  }

  // --- Rendering ----------------------------------------------------------------------------------------
  const patientHref = (pid) => '#patient/' + encodeURIComponent(pid);
  const STATUS = { active: 'Being managed', finished: 'Cleared', planned: 'Planned', waitlist: 'Waitlist', onhold: 'On hold', cancelled: 'Cancelled' };

  function render(p, result) {
    const { rows, done, tiles } = result;
    for (const [k, v] of Object.entries(tiles)) $('gp-t-' + k).textContent = v;
    const names = Object.fromEntries(rows.map((r) => [r.patientId, r.name]));
    $('gp-list').innerHTML = rows.length ? `<tr><th>Patient</th><th>Status</th><th>Surgery</th><th class="num">Days to surgery</th><th>GP</th><th>Latest Hb</th><th>Latest ferritin</th><th>Open practice tasks</th></tr>` +
      rows.map((r) => `<tr data-patient="${esc(r.patientId)}">
        <td><a href="${patientHref(r.patientId)}"><b>${esc(r.name)}</b></a><br><span class="note">${esc(r.sex || 'sex not recorded')}${r.age !== null ? ', ' + r.age : ''}</span></td>
        <td><span class="status-pill ${esc(r.episodeStatus)}">${esc(STATUS[r.episodeStatus] || r.episodeStatus)}</span><br><span class="note">referred ${esc(r.referred)}${r.cleared ? ' · cleared ' + esc(r.cleared) : ''}</span></td>
        <td>${r.surgeryDate ? `${esc(r.surgeryDate)}<br><span class="note">${esc(r.surgeryText)}</span>` : '<span class="note">none booked</span>'}</td>
        <td class="num">${r.daysToSurgery === null ? '–' : r.daysToSurgery >= 0 ? r.daysToSurgery : `${-r.daysToSurgery} d ago`}</td>
        <td>${esc(r.gpName)}</td>
        <td>${lab(r.hb, L.HB_THRESHOLD[r.sex] ?? 120, 'g/L')}</td>
        <td>${lab(r.ferritin, L.FERRITIN_LOW, 'µg/L')}</td>
        <td class="tasks-cell">${r.tasks.length ? r.tasks.map((t) => `<div>${dueBadge(t.daysToDue, t.due)}<br>${esc(t.text)}${ownerHtml(dir.owners.who(t.owner))}</div>`).join('') : '<span class="note">none open</span>'}</td>
      </tr>`).join('') : `<tr><td class="empty">No patients of ${esc(p.name)}${gpFilter() ? ' for this GP' : ''} have a PAM episode.</td></tr>`;
    $('gp-done').innerHTML = done.length ? '<tr><th>Completed</th><th>Patient</th><th>Task</th></tr>' + done.map((t) => `<tr data-patient="${esc(t.patientId)}">
        <td>${esc(t.date)}${t.dateIsDue ? ' <span class="note">(due date)</span>' : ''}</td>
        <td><a href="${patientHref(t.patientId)}">${esc(names[t.patientId] || t.patientId)}</a></td>
        <td>${esc(t.text)}${ownerHtml(dir.owners.who(t.owner))}</td></tr>`).join('') : '<tr><td class="empty">No completed practice tasks.</td></tr>';
    const gpName = p.gps.find((g) => g.id === gpFilter())?.name;
    statusEl.className = 'status';
    statusEl.textContent = `${rows.length} patient${rows.length === 1 ? '' : 's'} · ${gpName ? (user?.gp === gpFilter() ? 'my patients' : gpName + "'s patients") : 'whole practice'} · as of ${today()}`;
    window.GP_PRACTICE = { today: today(), practice: p.id, gp: gpFilter(), ...result };
  }

  function showQueries(p) {
    const roleIds = p ? p.gps.map((g) => g.roleId) : ['<GP role>'];
    const owners = p ? p.gps.flatMap((g) => [`Practitioner/${g.id}`, `PractitionerRole/${g.roleId}`]) : ['<GP>'];
    $('gp-query').textContent = [QUERIES.roles, ...(user ? [QUERIES.userRoles(user.practitionerId)] : []), QUERIES.patients(roleIds),
      QUERIES.episodes(['<each patient>']), QUERIES.waitlist(['<each patient>']), QUERIES.labs(['<each patient>']), QUERIES.tasks(owners), QUERIES.done(owners)]
      .map((q) => shown(client, q)).join('\n');
  }

  // --- Controls and URL state ---------------------------------------------------------------------------
  function fillGpOptions(p, wanted) {
    const sel = $('gp-gp');
    const mine = user?.gp && p?.gps.some((g) => g.id === user.gp);
    const opts = !p ? [['all', 'Whole practice']] : mine
      ? [[user.gp, `My patients (${p.gps.find((g) => g.id === user.gp).name})`], ['all', 'Whole practice']]
      : [['all', 'Whole practice'], ...p.gps.map((g) => [g.id, g.name])];
    sel.innerHTML = opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
    // Default: a GP sees their own patients; everyone else the whole practice
    sel.value = opts.some(([v]) => v === wanted) ? wanted : mine ? user.gp : 'all';
  }

  function writeUrl() {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of [['practice', practice()], ['gp', practice() ? $('gp-gp').value : ''], ['today', $('gp-today').value !== localToday() || q.has('today') ? $('gp-today').value : '']]) {
      if (v) q.set(k, v); else q.delete(k);
    }
    const s = q.toString().replaceAll('%2F', '/').replaceAll('%3A', ':');
    history.replaceState(history.state, '', `${location.pathname}${s ? '?' + s : ''}${location.hash}`);
  }

  async function refresh() {
    const my = ++seq;
    const p = dir.practices[practice()];
    showQueries(p);
    $('gp-title').textContent = p ? `${p.name}: patients in PAM` : 'Choose a practice';
    if (!p) {
      for (const k of ['pam', 'managed', 'open', 'overdue']) $('gp-t-' + k).textContent = '–';
      $('gp-list').innerHTML = '<tr><td class="empty">Choose a practice to see its patients in patient blood management.</td></tr>';
      $('gp-done').innerHTML = '';
      statusEl.className = 'status'; statusEl.textContent = practice() ? `Unknown practice: ${practice()}` : '';
      window.GP_PRACTICE = { today: today(), practice: null, rows: [], done: [], tiles: null };
      return;
    }
    statusEl.className = 'status'; statusEl.textContent = 'Loading…';
    try {
      const data = await (dataCache[p.id] ??= loadPractice(p).catch((e) => { delete dataCache[p.id]; throw e; }));
      if (my !== seq) return;
      render(p, build(p, data, today(), gpFilter()));
    } catch (err) {
      if (my !== seq) return;
      statusEl.className = 'status error';
      statusEl.textContent = 'Could not load: ' + (err?.message || err);
      window.GP_PRACTICE = { today: today(), practice: p.id, error: String(err?.message || err) };
    }
  }

  let loading = null;
  async function init(c) {
    client = c; get = getter(c);
    dir = await loadDirectory();
    const fhirUser = client.getFhirUser?.();
    user = fhirUser ? await resolveUser(fhirUser).catch((e) => { console.warn('fhirUser roles', e); return null; }) : null;
    const sel = $('gp-practice');
    sel.innerHTML = '<option value="">Choose a practice…</option>' + Object.values(dir.practices).sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    // The user's own practice, if the launch says who they are; else ?practice=
    const own = user?.practiceId && dir.practices[user.practiceId];
    const wanted = own ? user.practiceId : params.get('practice') || '';
    if (wanted && !dir.practices[wanted]) sel.insertAdjacentHTML('beforeend', `<option value="${esc(wanted)}">${esc(wanted)} (not a known practice)</option>`);
    sel.value = wanted;
    if (own) { $('gp-practice-label').hidden = true; $('gp-practice-fixed').hidden = false; $('gp-practice-fixed').textContent = dir.practices[wanted].name; }
    fillGpOptions(dir.practices[wanted], params.get('gp'));
    sel.addEventListener('change', () => { fillGpOptions(dir.practices[practice()], ''); writeUrl(); refresh(); });
    $('gp-gp').addEventListener('change', () => { writeUrl(); refresh(); });
    $('gp-today').addEventListener('change', () => { writeUrl(); refresh(); });
    writeUrl();
    for (const id of ['gp-list', 'gp-done']) $(id).addEventListener('click', (ev) => {
      if (ev.target.closest('a')) return;
      const tr = ev.target.closest('tr[data-patient]');
      if (tr) location.hash = patientHref(tr.dataset.patient);
    });
  }

  // Loads once; later calls (back from a summary) keep what is shown
  function show(c) {
    if (!loading) loading = init(c).then(refresh).catch((e) => { loading = null; throw e; });
    return loading;
  }

  window.GpPractice = { show, today, resolveUser: (fhirUser) => resolveUser(fhirUser), queries: QUERIES };
})();
