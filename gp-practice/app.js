// General practice app: one page, two views, hash routing (as the nurse app).
//   #  (or no hash)      the practice's PAM patients (GpPractice, practice.js)
//   #patient/<id>       that patient's summary (NurseSummary, ../nurse/summary.js: the nurse app's summary)
// Launch: SMART (launch.html -> FHIR.oauth2.ready() here), or no login: ?server=<FHIR base> (or ?fhirServiceUrl=),
// &practice=<Organization id>, &gp=<Practitioner id>|all, &today=YYYY-MM-DD.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = window.PamCommon.esc;
  const TITLE = document.title;
  const params = new URLSearchParams(location.search);
  const openServer = params.get('server') || params.get('fhirServiceUrl');

  const clientPromise = openServer ? Promise.resolve(FHIR.client(openServer)) : FHIR.oauth2.ready();
  let client = null, listScroll = 0, current = null;

  function failed(e) {
    $('app-message').innerHTML = '<div class="card"><p class="error">' + esc(e?.message || e) + '</p></div>';
  }

  function route() {
    const m = location.hash.match(/^#patient\/(.+)$/);
    const wl = $('view-worklist'), pt = $('view-patient');
    if (m) {
      const pid = decodeURIComponent(m[1]);
      if (current === 'list') listScroll = window.scrollY;
      wl.hidden = true; pt.hidden = false;
      if (current !== 'patient:' + pid) window.scrollTo(0, 0);
      if (current) $('pt-back').focus({ preventScroll: true });
      current = 'patient:' + pid;
      NurseSummary.show(client, pid, GpPractice.today());
    } else {
      pt.hidden = true; wl.hidden = false;
      document.title = TITLE;
      const wasPatient = current?.startsWith('patient:');
      current = 'list';
      if (wasPatient) $('gp-title').focus({ preventScroll: true });
      GpPractice.show(client).then(() => { if (wasPatient) window.scrollTo(0, listScroll); }, failed);
    }
  }

  clientPromise.then((c) => {
    client = c;
    const user = client.getFhirUser?.();
    $('app-source').textContent = client.state.serverUrl + (user ? ` · ${user}` : openServer ? ' · open endpoint (no login)' : '');
    window.addEventListener('hashchange', route);
    route();
  }).catch((e) => {
    $('app-source').textContent = 'Not launched';
    $('app-message').innerHTML = '<div class="card"><p class="error">Not launched. Launch this app from the sandbox (Meld), or add ' +
      '<code>?server=&lt;FHIR base URL&gt;</code> to read an open endpoint without logging in, optionally with <code>&amp;practice=&lt;Organization id&gt;</code>.</p>' +
      '<p class="note">For example <code>?server=https://gw.interop.community/QHConnectathon2026/open&amp;practice=pam-practice-wattle&amp;today=2026-10-28</code>. (' + esc(e.message) + ')</p></div>';
  });
})();
