# General practice app: the practice's patients in patient blood management

**Status: partly verified.** No-login mode is checked headless against the Meld open endpoint by `verify.mjs`
(ALL PASS, 72 checks, output in `verify-output.txt`). For each of the three practices and one GP filter, at two dates,
the tiles, rows and recently completed tasks match values computed in the script from plain FHIR searches. The patient
summary is the nurse app's, navigation and URL state work, and there are no console errors. **The SMART launch from
Meld is untested**: it needs a client registration (`config.js` has the placeholder client ID). Choosing the practice
from the launch's `fhirUser` is checked only by calling the function that does it (`GpPractice.resolveUser`) with
`Practitioner/pam-gp-1` and `Practitioner/pam-nurse-1` against the open endpoint, not through a real login.

## Who it's for

* **A GP** at a practice taking part in the PAM (preoperative anaemia management) process. They see their own
  patients ("My patients") or the whole practice, and the tasks the blood management team has asked the practice to do.
* **A practice manager**, who sees the whole practice and can filter by GP.

## What it shows

* **Practice.** If the launch's `fhirUser` is a Practitioner with a PractitionerRole at a practice, that practice is
  used (shown as text, no picker); a GP then gets "My patients" (the default) and "Whole practice". Otherwise there
  is a practice picker: the Organizations that are the `organization` of a GP PractitionerRole (SNOMED CT 62247001),
  with a GP filter ("Whole practice" or one GP). The choice is kept in the URL: `?practice=pam-practice-wattle&gp=pam-gp-1`
  (`gp=all` = whole practice), so a reload or a shared link keeps it.
* **Tiles:** patients in PAM, being managed (active episode), open practice tasks, practice tasks overdue.
* **Patients in PAM:** the practice's patients (`Patient.generalPractitioner` is one of its GP roles) who have a PAM
  EpisodeOfCare. Each row has status (being managed = active episode, cleared = finished), referral and clearance
  dates, surgery date and procedure, days to surgery, the patient's GP, latest Hb and ferritin (flagged with ↓ and
  colour when below 120/130 g/L (F/M) or 100 µg/L), and the practice's open tasks for that patient (tasks owned by
  the practice's GPs) with due badges: "⚠ Overdue N d", "⏱ Due in N d" (within 7 days), "Due in N d". The badges have
  words and icons, not colour alone. Sort: patients with open tasks first, soonest due; then surgery date.
* **Recently completed practice tasks:** the 10 most recent for those patients. The synthetic data records no
  completion date (no `executionPeriod.end` or `lastModified`), so the due date stands in for it, and says so.
* **Patient summary:** select a patient (name link or anywhere on the row) to open `#patient/<id>`, the same summary
  as the nurse app, with "← Practice list" (or the browser's back button) to return.
* **"The FHIR queries behind this page"** lists every search.

## How the code is shared

On GitHub Pages the app sits at `/pam-fhir-forms/gp-practice/`, next to `/nurse/` and `/solutions/`, and loads:

| File | From | What |
|---|---|---|
| `../nurse/summary.js` | the nurse app | the whole patient summary view; it builds its markup into `<section id="view-patient" data-back="Practice list">` |
| `../nurse/common.js` | the nurse app | helpers (dates, names, due badges, lab cells, FHIR getter) and the task-owner lookup |
| `../nurse/style.css` | the nurse app | palette and layout |
| `../solutions/B1-patient-summary/logic.js` | B1 reference solution | decision rules (used by the summary; Hb thresholds here) |

Its own files: `index.html`, `practice.js` (the practice list), `app.js` (launch and hash routing), `config.js`,
`launch.html`, `verify.mjs`, `verify-output.txt`, `screenshot-*.png`. To make the nurse files reusable, the nurse app
was refactored minimally: its styles moved to `style.css`, shared helpers to `common.js`, and the summary markup into
`summary.js`. The nurse app still passes its own verification.

**Deploying:** `apps/deploy-pages.sh` copies only `nurse` and `pam-service-dashboard` at the moment; `gp-practice`
needs adding to its loop before it is published.

## How to try it

No login (reads the Meld open endpoint):

```
https://jimsteel.github.io/pam-fhir-forms/gp-practice/?server=https://gw.interop.community/QHConnectathon2026/open&practice=pam-practice-wattle&today=2026-10-28
```

* `?fhirServiceUrl=` works as well as `?server=`.
* `&practice=` is `pam-practice-wattle`, `pam-practice-bayview` or `pam-practice-ridgeline` (or leave it out for the
  picker); `&gp=pam-gp-1` filters to one GP.
* `&today=YYYY-MM-DD` fixes "today" for due badges, days to surgery and the summary. The default is the browser's date.

## SMART launch from Meld

Register the app in Meld:

* Launch URI: `https://jimsteel.github.io/pam-fhir-forms/gp-practice/launch.html`
* Redirect URI: `https://jimsteel.github.io/pam-fhir-forms/gp-practice/` (with the trailing slash)
* Scopes: `openid fhirUser online_access patient/*.read user/*.read`, plus `launch` for an EHR launch (`launch.html`
  adds it when the URL has a `launch` parameter). SMART v1: Meld supports no v2 scopes.

Put the client ID into `config.js` in place of `PUT-YOUR-CLIENT-ID-HERE`. Log in as a practitioner whose
PractitionerRole is at one of the practices (e.g. `pam-gp-1`, Dr Nadia Okafor at Wattle Street) to get their practice
and "My patients"; anyone else gets the picker.

## Caveat: the practice filter is cosmetic

With Meld's SMART v1 scopes, `user/*.read` lets the logged-in user read **every** patient on the server. The app
chooses which patients to *show*; it does not and cannot limit what the user can *read*. Anyone with the token can
query any patient, and the practice picker lets any user look at any practice. A real deployment needs the server to
enforce access to the practice's own patients (e.g. compartment- or consent-based authorisation tied to the user's
PractitionerRole), or a different channel altogether, such as secure messaging of the tasks to the practice. Do not
treat this app's filtering as access control.

## Verification

`node apps/gp-practice/verify.mjs` (from the repo root; Playwright comes from `decks/node_modules`). It serves a
virtual root mirroring Pages (`/gp-practice/`, `/nurse/`, `/solutions/`), runs headless Chromium against the Meld open
endpoint, blocks any non-GET request, and checks:

1. **Lists against plain FHIR.** For Wattle Street, Bayview and Ridgeline (whole practice) and Wattle Street with
   `gp=pam-gp-1`, at today 2026-10-06 and 2026-10-28: tiles, patient order, every row (status, surgery date, days to
   surgery, GP, latest Hb/ferritin with flags, due-badge text of each open task) and the recently completed list.
   The expected values are computed in the script from different, plain searches: the chained
   `Patient?general-practitioner:PractitionerRole.organization=Organization/<practice>` (or
   `…:PractitionerRole.practitioner=Practitioner/<gp>`), and per patient `EpisodeOfCare?patient=`,
   `ServiceRequest?subject=`, `Observation?subject=&code=`, `Task?patient=`, filtered in the script. The app instead
   searches `Patient?general-practitioner=PractitionerRole/<roles>` and the practice's tasks by `owner`.
   (Wattle at 2026-10-28: 19 patients, 4 being managed, 7 open practice tasks, 1 overdue.)
2. **Summary** for pam-034 and pam-040: the same text as in the nurse app (all sections, the queries panel), and a
   GP-owned follow-up shows its owner.
3. **Navigation and URL state:** with no `?practice=` the picker lists exactly the Organizations of GP roles (on Meld
   this includes three practices from other test data, not just the three PAM ones); choosing a practice and a GP in
   the page writes `?practice=&gp=&today=`, and a reload restores the same list; row link and row click open the
   summary; "← Practice list" returns with the URL state kept; back/forward; a reload on a summary stays there;
   `?fhirServiceUrl=` works; the queries panel lists the searches.
4. **The launch's user:** `resolveUser('Practitioner/pam-gp-1')` gives Wattle Street and "My patients";
   `Practitioner/pam-nurse-1` and `Patient/pam-001` give no practice (the picker).
5. **"Not launched"** without a server or session; **no JS errors** in the app.

## Known limitations

* Patients are found by `Patient.generalPractitioner` pointing at a GP's **PractitionerRole** (as the synthetic data
  does). A patient whose `generalPractitioner` is the Practitioner or the Organization directly isn't listed.
* "Recently completed" uses the due date as the completion date (the data has none).
* With a GP filter, the open tasks are still those owned by any of the practice's GPs, for that GP's patients (in the
  data a patient's tasks are owned by their own GP).
