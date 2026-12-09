# Nurse app: blood management worklist and patient summary

**Status: partly verified.** No-login mode is checked headless against the Meld open endpoint by `verify.mjs`
(ALL PASS, 150 checks, output in `verify-output.txt`). The tiles, rows, tables and charts match the two reference solutions it
combines, the navigation works and there are no console errors. The SMART launch **from Meld** is untested because it
needs a client registration (`config.js` still has the placeholder client ID). The same SMART code path was tried once,
by hand, with the public SMART launcher (launch.smarthealthit.org, a different FHIR server with no PAM data). That
EHR launch with a patient selected opened on that patient's summary.

## What it is, and who it's for

One SMART on FHIR app for the **blood management (PBM) nurse** running the preoperative anaemia service. It has two
views on one page:

* **Worklist** (`#`): every patient being managed (active PAM EpisodeOfCare), soonest surgery first, with procedure,
  unit, category, days with the team, care manager, latest Hb and ferritin, and the next open follow-up Task with its
  due status (overdue / due within 7 days / later) and its owner, e.g. "· Dr Nadia Okafor (GP)" for a GP-owned
  task or "· Priya Rao" for the team's. The status is shown with an icon and text, not colour alone. It has
  tiles and filters for care manager, "due only", sort order and "today". Select a patient (the name link, or anywhere
  on the row) to open their summary.
* **Patient summary** (`#patient/<id>`): pathway classification from the latest results, days to surgery, days with
  the team, treatments, Hb and ferritin charts with thresholds, IV iron and surgery markers, pathology, the
  classification at referral and latest, surgery, diagnoses and open follow-ups (each with its owner, as above).
  "← Worklist" goes back, and so does
  the browser's back button.

Both views keep their panels showing the FHIR queries behind them ("How the list is derived from FHIR" and "The FHIR
queries behind this page").

## Which solutions it combines, and how the code is shared

| View | Source | How |
|---|---|---|
| Worklist | `solutions/B2-worklist/index.html` (inline script) | Ported into `worklist.js`. Same queries and the same derivation; ids prefixed `wl-`; rows link to the summary |
| Patient summary, UI | `solutions/B1-patient-summary/app.js` | Ported into `summary.js`. Takes the patient id from the route, not the launch context; ids prefixed `pt-` |
| Patient summary, decision rules | `solutions/B1-patient-summary/logic.js` | **Loaded, not copied:** `<script src="../solutions/B1-patient-summary/logic.js">` |
| Shared helpers, task owners | new: `common.js` (`window.PamCommon`) | B2's helpers (dates, names, due badges, lab cells, the FHIR getter) plus the owner lookup |

`summary.js`, `common.js` and `style.css` are also used by `apps/gp-practice` (`../nurse/summary.js` etc.).
`summary.js` builds the summary view's markup into an empty `<section id="view-patient" data-back="Worklist">`,
so the two apps show the same summary without copying its HTML; `data-back` sets the back link's text.

**Who owns a follow-up.** A task's owner counts as a GP when it is a Practitioner with a PractitionerRole coded
SNOMED CT 62247001 (General practitioner), or such a PractitionerRole itself. The GP roles come from one extra
search (`PractitionerRole?role=http://snomed.info/sct|62247001&_include=…`); names come from `_include=Task:owner`.
This was chosen over "the owner isn't a care manager": a nurse can own a task without being the care manager of an
active episode, and the GP role is what the data records. If the role search fails, owners still show, without
"(GP)". Which task is shown is unchanged from B2.

`logic.js` is loaded by relative path, so the published site must keep `nurse/` and `solutions/` side by side, as
`apps/deploy-pages.sh` does (`/pam-fhir-forms/nurse/` and `/pam-fhir-forms/solutions/`). Opened straight from the
repository folder, `apps/nurse/../solutions/` doesn't exist, so serve the Pages layout instead (as `verify.mjs` does).

Files: `index.html` (both views), `style.css` (B1's and B2's navy/teal palette), `app.js` (launch and hash
routing), `worklist.js`, `summary.js`, `common.js`, `config.js` (client ID and scopes), `launch.html`, `verify.mjs`,
`verify-output.txt`, `screenshot-*.png`. Plain HTML/JS with no build step. It uses the same CDN libraries as the
sources: fhirclient 2.6.3 and Plotly 4.1.2 (cartesian).

## How to try it

No login (reads the Meld open endpoint):

```
https://jimsteel.github.io/pam-fhir-forms/nurse/?server=https://gw.interop.community/QHConnectathon2026/open&today=2026-10-28
```

* `?fhirServiceUrl=` works as well as `?server=`.
* `&patientId=pam-demo` starts on that patient's summary.
* `&today=YYYY-MM-DD` fixes "today" for both views: due dates, days to surgery and days with the team. The default is
  the browser's date. The synthetic data was generated for 6 Oct 2026; by today's date most follow-ups are overdue.
  You can also change the date in the worklist's "Today" field, and the summary uses that date too.

Locally, from the repo root, serve a folder that mirrors the Pages layout, or just run `node apps/nurse/verify.mjs`.

## SMART launch from Meld

Register the app in Meld:

* Launch URI: `https://jimsteel.github.io/pam-fhir-forms/nurse/launch.html`
* Redirect URI: `https://jimsteel.github.io/pam-fhir-forms/nurse/` (with the trailing slash)
* Scopes: `launch openid fhirUser online_access patient/*.read user/*.read` (SMART v1; Meld supports no v2 scopes)

Put the client ID into `config.js` in place of `PUT-YOUR-CLIENT-ID-HERE`. `launch.html` asks for the scopes above
when the URL has a `launch` parameter (EHR launch), and the same scopes without `launch` otherwise. `user/*.read` is
needed because the worklist searches across patients. The summary reads any patient by id.

What happens after the launch:

* The page completes the launch once (`FHIR.oauth2.ready()`), and both views use that client.
* **EHR launch with a patient in context:** the app opens on that patient's summary. This happens only on a fresh
  load with no `#…` in the URL; a reload or back/forward keeps the current view. "← Worklist" goes to the worklist.
* **Launch without a patient:** the app opens on the worklist.

## Verification

`node apps/nurse/verify.mjs` (from the repo root; Playwright comes from `decks/node_modules`). It serves a virtual
root where `/nurse/` is `apps/nurse` and `/solutions/` is `solutions`. It runs headless Chromium against the Meld
open endpoint, read-only (any non-GET request is blocked), and checks:

1. **Worklist** against the original B2 at `today` 2026-10-06 and 2026-10-28, with the same `?server=`. The tiles,
   every row's text (patients, order, surgery, labs, due badges), the patient id order, the "other open follow-ups"
   table, the care-manager options and the status line must be identical. They must also be identical with the "due
   only, sorted by due" filter, and with one care manager selected. The owner annotation (`span.owner`) is stripped
   for this comparison, and checked separately: each shown follow-up's owner must equal the name and GP flag
   computed in the script from plain reads (`Task/<id>`, `Practitioner/<id>`, `PractitionerRole?practitioner=`).
   At both dates, 1 of the 8 shown next follow-ups is GP-owned.
2. **Summary** against the original B1 (`?fhirServiceUrl=…&patientId=…`) for pam-demo, pam-001, pam-004, pam-008,
   pam-012 and pam-034, at today 2026-10-28. The header, the four tiles, the pathology, classification, treatments
   and surgery/diagnosis/follow-up tables, the queries panel and the chart data must be identical (less the owner
   annotations and the two owner queries, which are checked to be there). Each open follow-up's owner is checked
   against plain reads as above; pam-034's GP-owned follow-up shows "· Dr Liam Brennan (GP)".
3. **Navigation**: clicking a row link and clicking elsewhere in a row both open that patient's summary.
   "← Worklist" returns to the worklist. The browser's back button works. `?server=…&patientId=` and
   `?fhirServiceUrl=…&patientId=` start on the summary. A reload on the worklist stays there. With no server and no
   session, the app shows a "Not launched" message.
4. **No JS errors or console errors** in the nurse app.

## Differences from the originals

* **`?today=` in the summary.** B1 in no-login mode loses `?today=`. Its `FHIR.oauth2.init({fhirServiceUrl})`
  redirects to `./?state=…`, which drops the query string, so B1 falls back to the browser's date. This app keeps
  `?today=`. To compare like with like, `verify.mjs` sets B1's browser clock to the same date.
* One header ("Blood management nurse") covers both views. B1's patient line (name, sex, age, born, id) is the
  summary view's heading.
* "Today" is shared: the summary uses the worklist's date (from `?today=` or the Today field).
* Patient ids in the summary's queries are URL-encoded. This makes no difference for the ids in the data.
* Each worklist row links to the patient (B2's rows don't link anywhere), and so do the rows of "Other open
  follow-ups".
* Follow-ups show their owner (worklist next-task cell and the summary's open follow-ups; the worklist's "Other open
  follow-ups" Owner column gains "(GP)"). To name owners, the summary's Task search adds `_include=Task:owner`, and
  both views run the GP-role search; both appear in the queries panels.
