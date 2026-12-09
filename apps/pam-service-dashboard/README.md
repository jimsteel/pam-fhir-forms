# PAM service dashboard

One SMART on FHIR population dashboard for the preoperative anaemia (patient blood management) service. It is for
**service and programme managers and clinical leads** who want to see how the service is running: how many patients
are referred and cleared, where referrals come from, what treatment they get, whether their haemoglobin and ferritin
improve, and who the patients are. All data on the Connectathon server is synthetic.

It brings together the Strand B reference solutions into one app, with one login, one filter bar and five tabs:

| Tab | Measures | From solution |
|---|---|---|
| Headline numbers | PAM 6, 7, 8 / 8a | [B3 KPI tiles](../../solutions/B3-kpi-tiles/) |
| Referrals over time | PAM 9, 10, 11 | [B4 referrals](../../solutions/B4-referrals/) |
| Referral profile | PAM 12, 13, 14 | [B5 referral profile](../../solutions/B5-referral-profile/) |
| Outcomes | PAM 15, 16 | [B6 outcomes](../../solutions/B6-outcomes/) |
| Demographics | PAM 17, 18, 19 | [B7 demographics](../../solutions/B7-demographics/) |
| Filter bar (all tabs) | PAM 20 | [B8 filters](../../solutions/B8-filters/) |

Plain HTML and JavaScript, no build step: fhirclient 2.6.3 and Plotly 4.1.2 (the full bundle, for the map).

## Run it

- **Without login** (open endpoint, read-only):
  <https://jimsteel.github.io/pam-fhir-forms/pam-service-dashboard/?server=https://gw.interop.community/QHConnectathon2026/open>
  (`?fhirServiceUrl=` works too). Add `&today=2026-12-09` to fix "today" (the timeframe presets and "median days so far").
- **From the Meld sandbox** (SMART launch): register the app in Meld with
  - Launch URI: `https://jimsteel.github.io/pam-fhir-forms/pam-service-dashboard/launch.html`
  - Redirect URI: `https://jimsteel.github.io/pam-fhir-forms/pam-service-dashboard/`
  - Scopes: `launch openid fhirUser online_access user/*.read` (Meld supports SMART v1 scopes only)
  - then put the client id Meld gives you in [`config.js`](config.js) (it ships with the placeholder `PUT-YOUR-CLIENT-ID-HERE`).
  A standalone launch (`launch.html?iss=<FHIR base>`) asks for the same scopes without `launch`.
- **Locally**: serve the repo's `apps/` and `solutions/` side by side as GitHub Pages does
  (`apps/deploy-pages.sh` already publishes this folder), since the app loads `../solutions/...`.

The filters are in the query string (`?directorate=surgical&from=2025-07-01&to=2026-06-30`) and the tab in the hash
(`#tab=outcomes`), so any view can be bookmarked or shared. Each tab has a "FHIR queries behind this" panel and a table
for every chart.

## How the code is shared with the solutions

Loaded directly from `../solutions/` (unchanged):

- `B8-filters/pam-filters.js`: the filter bar, the URL state, the cohort (two ServiceRequest searches joined on the patient), `searchScoped`.
- `B3-kpi-tiles/calc.js` (`PamKpi`): the Headline numbers, from `PamKpi.QUERIES` and `PamKpi.kpis()`.
- `B5-referral-profile/calc.js` (`PamReferrals`): the Referral profile, from `PamReferrals.QUERIES` and `PamReferrals.profile()`.
- `B7-demographics/qld-postcode-centroids.js`: the postcode lookup for the map.

B4, B6 and B7 had their logic inline in their pages; it is ported unchanged into `views/referrals.js`,
`views/outcomes.js` and `views/demographics.js`. `app.js` is the shell: the SMART launch (`FHIR.oauth2.ready()` once),
the filter bar, the tabs, and one memoised `search()` so that a query is fetched once per page load: switching tabs or
going back to an earlier filter set doesn't refetch, and patients are cached by id. A tab is drawn when it is shown;
charts in a tab that was hidden are resized when it is shown.

## How the filters apply on each tab

The filter bar is the same as B8 (directorate, unit, waitlist category, referral source, timeframe) and replaces the
tabs' own timeframe selectors. The **cohort** is B8's: patients with a referral to blood management that matches the
referral source and timeframe (by the referral date) **and** a surgical waitlist entry that matches unit, directorate
and category.

**With "All time" and no other filter, every tab shows exactly the original solution's "All" numbers.** Each tab says
how the filters apply in a line at its top:

- **Headline numbers (B3):** no filter: every PAM episode. Any filter: only episodes and education sessions of cohort
  patients. The timeframe also picks episodes by their start (= the referral date) and sessions by their date, as B3 did.
- **Referrals over time (B4):** referrals (PAM 9, 11 and the referral side of PAM 10) are the referrals that match the
  referral-source and timeframe filters, for patients in the cohort. Waitlisted cases (PAM 10) are all surgical waitlist
  entries, not only PAM patients, so they follow unit, directorate and category but **not** referral source. The
  timeframe sets the quarters shown (from its start, or the first referral, to its end or today) and only dates inside it
  count; with no timeframe the quarters span the first to the last referral, as B4 "All". A referral's category and
  diagnosis still come from all the patient's waitlist entries and Conditions.
- **Referral profile (B5):** only the referrals that match the referral-source and timeframe filters, for patients in
  the cohort. Unit and treatment are looked up as in B5.
- **Outcomes (B6):** no filter: every patient with an IV iron order or a PAM episode, as B6 with "All". Any filter: only
  patients in the cohort. The timeframe is therefore the **referral** date; B6's own timeframe was the treatment date
  and is gone. B6's patient-group and initial/post-method selectors stay on the tab.
- **Demographics (B7):** always the cohort, as B7 (which already used the B8 filters). With no filter that is every
  referred patient who has a waitlist entry, so a test patient with a referral but no waitlist entry is not counted.

## Verification

`node apps/pam-service-dashboard/verify.mjs` (Playwright from `decks/`, headless Chromium, read-only against the open
endpoint). The last run's output is in [`verify-output.txt`](verify-output.txt); screenshots `screenshot-<tab>.png`.

1. **Unfiltered vs the originals**: each tab against the original solution page opened with the same `?server=` and
   `?today=`: B3 tiles and table, B4 every series per quarter, B5 every bar, B6 every patient-group × method
   combination (patients, summary by test and sex), B7 the whole summary.
2. **Filtered**, four filter sets (`directorate=surgical`, `category=2&source=surgeon`, FY 2025–26, gynaecology
   since 1 July 2026): every tab against numbers recomputed in the script from plain FHIR searches with no code
   shared with the app; Demographics also against the original B7 page with the same filters.
3. **URL state and caching**: filters and tab survive a reload; a filter change keeps `#tab`; across tab switches and
   filter changes no FHIR URL is fetched twice and the page never reloads. **SMART**: a launch through
   `launch.html?iss=…&launch=…` against a local mock authorisation server (which proxies the FHIR reads to the open
   endpoint) makes one authorize and one token request, with the scope `launch openid fhirUser online_access user/*.read`
   and the client id from `config.js`, and none after tab switches and a reload. No JS or console errors on any page.

**Not verified:** a real SMART launch from Meld. It needs a client registration (and the client id in `config.js`);
the flow is tested only against the mock authorisation server.
