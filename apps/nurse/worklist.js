// Worklist view: ported from solutions/B2-worklist/index.html (inline there). The derivation is unchanged;
// element ids carry a "wl-" prefix and each row links to #patient/<id>. New: each follow-up shows its owner
// ("· Dr Nadia Okafor (GP)"); which task is shown is still B2's choice. Helpers from common.js (PamCommon).
// NurseWorklist.show(client) loads once (all searches), then re-renders from the cache.
(function () {
  const { LOCAL, OPEN_TASK, GP_ROLES_QUERY, day, ref, refType, esc, daysBetween, wholeYears, humanName, text, chunks, taskDue,
    localToday, dueBadge, lab, getter, shown, ownerDirectory, ownerHtml } = window.PamCommon;
  const LOINC = 'http://loinc.org', HB = '718-7', FERRITIN = '2276-4';
  const $ = (id) => document.getElementById(id);
  const statusEl = $('wl-status');

  $('wl-today').value = new URLSearchParams(location.search).get('today') || localToday();

  // '|' written as %7C: Meld's gateway rejects a raw '|'
  const QUERIES = {
    episodes: `EpisodeOfCare?status=active&type=${LOCAL}/episode-type%7Cpam&_include=EpisodeOfCare:patient&_include=EpisodeOfCare:care-manager&_include=EpisodeOfCare:incoming-referral&_count=200`,
    tasks: `Task?status=${OPEN_TASK.join(',')}&_include=Task:patient&_include=Task:owner&_count=200`,
    waitlist: (pids) => `ServiceRequest?category=${LOCAL}/elective-category%7C&subject=${pids.map((p) => 'Patient/' + p).join(',')}&_include=ServiceRequest:performer&_count=200`,
    labs: (pids) => `Observation?code=${LOINC}%7C${HB},${LOINC}%7C${FERRITIN}&subject=${pids.map((p) => 'Patient/' + p).join(',')}&_count=500`,
    // New (not in B2): GP roles, to tell a GP-owned follow-up from the team's
    gpRoles: GP_ROLES_QUERY,
  };
  const patientHref = (pid) => '#patient/' + encodeURIComponent(pid);

  async function fetchAll(client) {
    const get = getter(client);
    // The GP roles only annotate owners: if that search fails the worklist still loads (owners then show without "(GP)")
    const [episodeBundle, taskBundle, gpRoles] = await Promise.all([get(QUERIES.episodes), get(QUERIES.tasks),
      get(QUERIES.gpRoles).catch((e) => { console.warn(QUERIES.gpRoles, e); return []; })]);
    const pids = [...new Set(episodeBundle.filter((r) => r.resourceType === 'EpisodeOfCare').map((e) => ref(e.patient)))];
    const waitlist = [], labs = [];
    for (const c of chunks(pids, 20)) {
      const [w, l] = await Promise.all([get(QUERIES.waitlist(c)), get(QUERIES.labs(c))]);
      waitlist.push(...w); labs.push(...l);
    }
    return { episodeBundle, taskBundle, waitlist, labs, gpRoles };
  }

  function build(data, today) {
    const byKey = {};
    for (const r of [...data.episodeBundle, ...data.taskBundle, ...data.waitlist]) byKey[`${r.resourceType}/${r.id}`] = r;
    const episodes = data.episodeBundle.filter((r) => r.resourceType === 'EpisodeOfCare');
    const tasks = data.taskBundle.filter((r) => r.resourceType === 'Task' && OPEN_TASK.includes(r.status));
    const waitlistByPatient = {};
    data.waitlist.filter((r) => r.resourceType === 'ServiceRequest').forEach((s) => (waitlistByPatient[ref(s.subject)] ??= []).push(s));
    const latest = {};
    data.labs.filter((o) => o.resourceType === 'Observation' && o.valueQuantity && !['entered-in-error', 'cancelled'].includes(o.status)).forEach((o) => {
      const code = (o.code?.coding || []).find((c) => c.system === LOINC)?.code, pid = ref(o.subject);
      const d = day(o.effectiveDateTime || o.effectivePeriod?.start || o.issued);
      const cur = (latest[pid] ??= {})[code];
      if (!cur || d > cur.date) latest[pid][code] = { date: d, value: o.valueQuantity.value };
    });

    const owners = ownerDirectory([...data.gpRoles, ...data.taskBundle]);
    const usedTasks = new Set();
    const rows = episodes.map((e) => {
      const pid = ref(e.patient), patient = byKey[`Patient/${pid}`];
      const referral = (e.referralRequest || []).map((r) => byKey[`ServiceRequest/${ref(r)}`]).find(Boolean);
      // Surgery: the waitlist entry the referral points at, else the patient's active waitlist entry with the soonest date
      const linked = (referral?.supportingInfo || []).map((r) => (waitlistByPatient[pid] || []).find((s) => s.id === ref(r))).find(Boolean);
      const candidates = (waitlistByPatient[pid] || []).filter((s) => s.status === 'active')
        .sort((a, b) => (a.occurrenceDateTime || '9999').localeCompare(b.occurrenceDateTime || '9999'));
      const surgery = linked || candidates[0];
      const surgeryDate = day(surgery?.occurrenceDateTime || surgery?.occurrencePeriod?.start);
      const unit = surgery?.performer?.map((p) => byKey[`Organization/${ref(p)}`]).find(Boolean);
      const epTasks = tasks.filter((t) => (refType(t.focus) === 'EpisodeOfCare' && ref(t.focus) === e.id) ||
        (refType(t.focus) !== 'EpisodeOfCare' && ref(t.for) === pid)).sort((a, b) => (taskDue(a) || '9999').localeCompare(taskDue(b) || '9999'));
      epTasks.forEach((t) => usedTasks.add(t.id));
      const next = epTasks[0];
      const due = next ? taskDue(next) : null;
      const manager = byKey[`Practitioner/${ref(e.careManager)}`];
      const age = patient?.birthDate ? wholeYears(patient.birthDate, today) : null;
      return {
        episodeId: e.id, patientId: pid, name: humanName(patient), sex: patient?.gender || '', age,
        manager: manager ? humanName(manager) : '', managerId: ref(e.careManager),
        referred: day(e.period?.start), daysWithTeam: e.period?.start ? daysBetween(day(e.period.start), today) : null,
        surgeryDate, daysToSurgery: surgeryDate ? daysBetween(today, surgeryDate) : null,
        procedure: text(surgery?.code), unit: unit?.name?.replace(' (synthetic)', '') || '', category: text(surgery?.category?.[0]),
        task: next ? { id: next.id, text: next.description || text(next.code), due, status: next.status, daysToDue: due ? daysBetween(today, due) : null, owner: owners.who(next.owner) } : null,
        otherTasks: epTasks.length - (next ? 1 : 0),
        hb: latest[pid]?.[HB], ferritin: latest[pid]?.[FERRITIN],
      };
    });
    const orphans = tasks.filter((t) => !usedTasks.has(t.id)).map((t) => ({
      id: t.id, patientId: ref(t.for), name: humanName(data.taskBundle.find((r) => r.resourceType === 'Patient' && r.id === ref(t.for))),
      text: t.description || text(t.code), due: taskDue(t), status: t.status, focus: t.focus?.reference || '',
      owner: humanName(data.taskBundle.find((r) => r.resourceType === 'Practitioner' && r.id === ref(t.owner))), ownerInfo: owners.who(t.owner),
    }));
    return { rows, orphans };
  }

  let cache = null, loading = null;
  const today = () => $('wl-today').value || localToday();

  function render() {
    if (!cache) return;
    const t = today();
    const { rows, orphans } = build(cache, t);
    const managerSel = $('wl-manager');
    if (managerSel.options.length === 1) {
      [...new Map(rows.filter((r) => r.managerId).map((r) => [r.managerId, r.manager])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
        .forEach(([id, name]) => managerSel.add(new Option(name, id)));
    }
    const manager = managerSel.value, show = $('wl-show').value, sortBy = $('wl-sort').value;
    let view = rows.filter((r) => !manager || r.managerId === manager);
    const isDue = (r) => r.task && r.task.daysToDue !== null && r.task.daysToDue <= 7;
    // Tiles describe the selected care manager's caseload (all of it, regardless of "Show")
    $('wl-t-managed').textContent = view.length;
    $('wl-t-overdue').textContent = view.filter((r) => r.task?.daysToDue < 0).length;
    $('wl-t-soon').textContent = view.filter((r) => r.task && r.task.daysToDue >= 0 && r.task.daysToDue <= 7).length;
    $('wl-t-surgery').textContent = view.filter((r) => r.daysToSurgery !== null && r.daysToSurgery >= 0 && r.daysToSurgery <= 14).length;
    $('wl-t-noplan').textContent = view.filter((r) => !r.task).length;
    if (show === 'due') view = view.filter(isDue);
    const key = sortBy === 'due' ? (r) => r.task?.due || '9999' : (r) => r.surgeryDate || '9999';
    view.sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));

    $('wl-worklist').innerHTML =
      '<tr><th>Surgery</th><th>Patient</th><th>Procedure · unit</th><th>Cat.</th><th>Referred</th><th>Care manager</th><th>Latest Hb</th><th>Latest ferritin</th><th>Follow-up</th></tr>' +
      (view.length ? view.map((r) => `<tr data-episode="${esc(r.episodeId)}" data-patient="${esc(r.patientId)}">
        <td>${r.surgeryDate ? `<b>${esc(r.surgeryDate)}</b><br>${r.daysToSurgery < 0 ? `<span class="badge overdue">&#9888; ${-r.daysToSurgery} d ago</span>` : r.daysToSurgery <= 14 ? `<span class="badge soon">in ${r.daysToSurgery} d</span>` : `<span class="note">in ${r.daysToSurgery} d</span>`}` : '<span class="note">not booked</span>'}</td>
        <td><a href="${esc(patientHref(r.patientId))}"><b>${esc(r.name)}</b></a><br><span class="note">${esc(r.sex)}${r.age !== null ? ', ' + r.age : ''} · ${esc(r.patientId)}</span></td>
        <td>${esc(r.procedure) || '–'}<br><span class="note">${esc(r.unit)}</span></td>
        <td>${esc(r.category.replace('Category ', '')) || '–'}</td>
        <td>${esc(r.referred) || '–'}<br><span class="note">${r.daysWithTeam ?? '–'} d with team</span></td>
        <td>${esc(r.manager) || '–'}</td>
        <td>${lab(r.hb, r.sex === 'male' ? 130 : 120, 'g/L')}</td>
        <td>${lab(r.ferritin, 100, 'µg/L')}</td>
        <td>${r.task ? `${dueBadge(r.task.daysToDue, r.task.due)}<br>${esc(r.task.text)}${ownerHtml(r.task.owner)}${r.otherTasks ? ` <span class="note">(+${r.otherTasks} more)</span>` : ''}` : '<span class="badge soon">&#9888; No follow-up planned</span>'}</td>
      </tr>`).join('') : '<tr><td colspan="9" class="note">Nothing to show.</td></tr>');

    $('wl-orphans-card').hidden = !orphans.length;
    $('wl-orphans').innerHTML = '<tr><th>Due</th><th>Patient</th><th>Task</th><th>Owner</th><th>Focus</th></tr>' +
      orphans.sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999')).map((o) => `<tr data-patient="${esc(o.patientId)}"><td>${dueBadge(o.due ? daysBetween(t, o.due) : null, o.due)}</td>
        <td><a href="${esc(patientHref(o.patientId))}">${esc(o.name)}</a> <span class="note">${esc(o.patientId)}</span></td><td>${esc(o.text)} <span class="note">${esc(o.status)}</span></td><td>${esc(o.owner)}${o.ownerInfo?.gp ? '<span class="owner"> (GP)</span>' : ''}</td><td class="note">${esc(o.focus)}</td></tr>`).join('');
    statusEl.className = 'status';
    statusEl.textContent = `As of ${t} · ${rows.length} active episodes, ${rows.filter((r) => r.task).length + orphans.length} open follow-ups read`;
    window.NURSE_WORKLIST = { today: t, rows, view, orphans };
  }

  // A click anywhere on a row opens that patient (the name link is the keyboard / screen reader route)
  for (const id of ['wl-worklist', 'wl-orphans']) {
    $(id).addEventListener('click', (ev) => {
      if (ev.target.closest('a') || window.getSelection()?.toString()) return;
      const tr = ev.target.closest('tr[data-patient]');
      if (tr) location.hash = patientHref(tr.dataset.patient);
    });
  }
  for (const id of ['wl-manager', 'wl-show', 'wl-sort', 'wl-today']) $(id).addEventListener('change', render);

  function show(client) {
    if (!loading) {
      $('wl-query').textContent = [QUERIES.episodes, QUERIES.tasks, QUERIES.waitlist(['<each patient>']), QUERIES.labs(['<each patient>']), QUERIES.gpRoles]
        .map((q) => shown(client, q)).join('\n');
      loading = fetchAll(client).then((data) => { cache = data; render(); }).catch((e) => {
        statusEl.className = 'status error'; statusEl.textContent = 'Could not load the worklist: ' + e.message;
        loading = null; // try again next time the worklist is shown
      });
    }
    return loading;
  }

  window.NurseWorklist = { show, today };
})();
