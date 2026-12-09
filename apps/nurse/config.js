// App settings. Edit, commit, and GitHub Pages republishes after the next deploy.
window.NURSE_CONFIG = {
  // Client ID from the Meld registration (launch URI .../nurse/launch.html, redirect URI .../nurse/ with the trailing /)
  clientId: 'PUT-YOUR-CLIENT-ID-HERE',
  // Must be a subset of the scopes registered for the client ID. SMART v1 scopes only on Meld.
  // launch.html adds 'launch' in front for an EHR launch (when the URL has a launch parameter).
  // user/*.read: the worklist searches across patients; patient/*.read: the patient in context.
  scope: 'openid fhirUser online_access patient/*.read user/*.read',
};
