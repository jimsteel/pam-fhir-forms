// Helpers shared by the nurse app (worklist.js, summary.js) and apps/gp-practice (loaded as ../nurse/common.js).
// The worklist helpers are B2's, unchanged; the task-owner helpers are new (GP-owned follow-ups).
(function () {
  const LOCAL = 'https://jimsteel.github.io/pam-fhir-forms/CodeSystem';
  const SCT = 'http://snomed.info/sct', GP_ROLE = '62247001'; // SNOMED CT: General practitioner
  const OPEN_TASK = ['requested', 'received', 'accepted', 'ready', 'in-progress', 'on-hold'];

  const day = (s) => (s || '').slice(0, 10);
  const ref = (r) => (r?.reference || '').split('/').pop();
  const refType = (r) => (r?.reference || '').split('/').slice(-2, -1)[0];
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  // Whole years, birthday-exact (floor(days / 365.25) is a year short on some birthdays)
  const wholeYears = (b, d) => { const [by, bm = 1, bd = 1] = b.split('-').map(Number), [y, m, dd] = d.split('-').map(Number); return y - by - (m < bm || (m === bm && dd < bd) ? 1 : 0); };
  const humanName = (r) => { const n = r?.name?.[0]; return n ? [...(n.prefix || []), ...(n.given || []), n.family].filter(Boolean).join(' ') : (r?.id || ''); };
  const text = (cc) => cc?.text || cc?.coding?.[0]?.display || cc?.coding?.[0]?.code || '';
  const chunks = (xs, n) => xs.reduce((a, x, i) => (i % n ? a[a.length - 1].push(x) : a.push([x]), a), []);
  const taskDue = (t) => day(t.restriction?.period?.end || t.executionPeriod?.end || t.restriction?.period?.start);
  const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

  // Due status with an icon and words, not colour alone
  function dueBadge(daysToDue, due) {
    if (daysToDue === null) return '<span class="note">no due date</span>';
    if (daysToDue < 0) return `<span class="badge overdue">&#9888; Overdue ${-daysToDue} d</span> <span class="note">${esc(due)}</span>`;
    if (daysToDue <= 7) return `<span class="badge soon">&#9201; Due ${daysToDue === 0 ? 'today' : 'in ' + daysToDue + ' d'}</span> <span class="note">${esc(due)}</span>`;
    return `<span class="badge ok">Due in ${daysToDue} d</span> <span class="note">${esc(due)}</span>`;
  }
  // Latest lab value, flagged below the threshold with an arrow as well as colour
  const lab = (v, thr, unit) => v ? `<span class="${v.value < thr ? 'low' : ''}">${esc(v.value)}${v.value < thr ? ' &#8595;' : ''}</span> <span class="note">${unit} · ${esc(v.date)}</span>` : '–';

  // A FHIR getter for a fhirclient Client: all pages, flat. The SMART launcher's proxy (launch.smarthealthit.org)
  // collapses '//' in a query string, so each system's scheme is sent encoded. Meld accepts it either way.
  const getter = (client) => (q) => client.request(q.replaceAll('://', '%3A%2F%2F'), { pageLimit: 0, flat: true });
  // How a query is shown in the "FHIR queries" panels
  const shown = (client, q) => `GET ${client.state.serverUrl}/${q.replaceAll('%7C', '|')}`;

  // --- Who owns a Task: a GP, or someone else (the blood management team) ---------------------------------
  // GP = the owner is a Practitioner with a PractitionerRole coded SNOMED CT 62247001 "General practitioner"
  // (or the owner is such a PractitionerRole). Not "isn't a care manager": a nurse can own a task without being
  // the care manager of any active episode, and a GP's role is what the data actually records.
  // '|' as %7C: Meld rejects a raw '|'. (PractitionerRole.code is searched as "role" in R4.)
  const GP_ROLES_QUERY = `PractitionerRole?role=${SCT}%7C${GP_ROLE}&_include=PractitionerRole:practitioner&_include=PractitionerRole:organization&_count=200`;
  const isGpRole = (r) => r?.resourceType === 'PractitionerRole' && (r.code || []).some((cc) => (cc.coding || []).some((c) => c.system === SCT && c.code === GP_ROLE));

  // resources: any mix of Practitioner, PractitionerRole, Organization. Returns a directory of owners.
  function ownerDirectory(resources) {
    const byKey = {}, gpRoleOf = {};
    for (const r of resources || []) if (r?.resourceType) byKey[`${r.resourceType}/${r.id}`] = r;
    for (const r of Object.values(byKey)) if (isGpRole(r)) (gpRoleOf[ref(r.practitioner)] ??= r);
    return {
      // ownerRef: Task.owner. -> { key, name, gp, practice } (practice: the GP role's organization name)
      who(ownerRef) {
        if (!ownerRef?.reference && !ownerRef?.display) return null;
        const type = refType(ownerRef), id = ref(ownerRef), r = byKey[`${type}/${id}`];
        let role = null, name;
        if (type === 'Practitioner') { role = gpRoleOf[id] || null; name = r ? humanName(r) : ''; }
        else if (type === 'PractitionerRole' && isGpRole(r)) { role = r; name = r.practitioner?.display || humanName(byKey[`Practitioner/${ref(r.practitioner)}`]); }
        else name = typeof r?.name === 'string' ? r.name : r ? humanName(r) : '';
        const org = role && byKey[`Organization/${ref(role.organization)}`];
        return {
          key: ownerRef.reference || '', name: name || ownerRef.display || ownerRef.reference, gp: !!role,
          practice: (org?.name || role?.organization?.display || '').replace(' (synthetic)', ''),
        };
      },
    };
  }
  // " · Dr Nadia Okafor (GP)" or " · Megan Hart", in a span.owner (verify.mjs strips it to compare with B1/B2)
  const ownerHtml = (o) => !o ? '' : o.gp
    ? `<span class="owner"${o.practice ? ` title="GP at ${esc(o.practice)}"` : ''}> · <span class="who-gp">${esc(o.name)}</span> (GP)</span>`
    : `<span class="owner"> · ${esc(o.name)}</span>`;

  window.PamCommon = {
    LOCAL, SCT, GP_ROLE, OPEN_TASK, GP_ROLES_QUERY,
    day, ref, refType, esc, daysBetween, wholeYears, humanName, text, chunks, taskDue, localToday,
    dueBadge, lab, getter, shown, isGpRole, ownerDirectory, ownerHtml,
  };
})();
