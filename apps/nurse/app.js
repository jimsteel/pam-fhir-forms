// Blood management nurse app: one page, two views, hash routing.
//   #  (or no hash)      worklist (NurseWorklist, from B2)
//   #patient/<id>       that patient's summary (NurseSummary, from B1)
// Launch: SMART (launch.html -> FHIR.oauth2.ready() here, once; both views share the client), or no login:
//   ?server=<FHIR base> (or ?fhirServiceUrl=), optional &patientId=<id> to start on that patient, &today=YYYY-MM-DD.
// An EHR launch with a patient in context opens that patient's summary, on first load only (no hash yet).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const params = new URLSearchParams(location.search);
  const openServer = params.get('server') || params.get('fhirServiceUrl');
  // A reload or back/forward into the page keeps the view it was on, even the worklist at '#'
  const freshNavigation = (performance.getEntriesByType?.('navigation')?.[0]?.type || 'navigate') === 'navigate';

  const clientPromise = openServer ? Promise.resolve(FHIR.client(openServer)) : FHIR.oauth2.ready();
  let client = null, worklistScroll = 0, current = null;

  function route() {
    const m = location.hash.match(/^#patient\/(.+)$/);
    const wl = $('view-worklist'), pt = $('view-patient');
    if (m) {
      const pid = decodeURIComponent(m[1]);
      if (current === 'worklist') worklistScroll = window.scrollY;
      wl.hidden = true; pt.hidden = false;
      if (current !== 'patient:' + pid) window.scrollTo(0, 0);
      // Moving between views: put keyboard / screen reader focus at the top of the new view (not on first load)
      if (current) $('pt-back').focus({ preventScroll: true });
      current = 'patient:' + pid;
      NurseSummary.show(client, pid, NurseWorklist.today());
    } else {
      pt.hidden = true; wl.hidden = false;
      document.title = 'Worklist · Blood management nurse';
      const wasPatient = current?.startsWith('patient:');
      current = 'worklist';
      if (wasPatient) $('wl-title').focus({ preventScroll: true });
      NurseWorklist.show(client).then(() => { if (wasPatient) window.scrollTo(0, worklistScroll); });
    }
  }

  clientPromise.then((c) => {
    client = c;
    const user = client.getFhirUser?.();
    $('app-source').textContent = client.state.serverUrl + (user ? ` · ${user}` : openServer ? ' · open endpoint (no login)' : '');
    // Where to start: ?patientId= (no-login mode) or the EHR launch's patient in context
    const startPid = openServer ? params.get('patientId') : client.patient?.id;
    if (startPid && freshNavigation && !location.hash.replace('#', '')) {
      history.replaceState(history.state, '', '#patient/' + encodeURIComponent(startPid));
    }
    window.addEventListener('hashchange', route);
    route();
  }).catch((e) => {
    $('app-source').textContent = 'Not launched';
    $('app-message').innerHTML = '<div class="card"><p class="error">Not launched. Launch this app from the sandbox (Meld), or add ' +
      '<code>?server=&lt;FHIR base URL&gt;</code> to read an open endpoint without logging in, optionally with <code>&amp;patientId=&lt;id&gt;</code>.</p>' +
      '<p class="note">For example <code>?server=https://gw.interop.community/QHConnectathon2026/open&amp;today=2026-10-06</code>. (' + esc(e.message) + ')</p></div>';
  });
})();
