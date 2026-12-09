// The app's settings. Register the app in Meld (see README.md), then put the client ID here.
window.SMART_CONFIG = {
  // From the Meld app registration (launch URI .../pam-service-dashboard/launch.html, redirect URI .../pam-service-dashboard/)
  clientId: 'PUT-YOUR-CLIENT-ID-HERE',
  // A population view: user-level read access. SMART v1 scopes only on Meld; launch.html adds 'launch ' for an EHR launch.
  scope: 'openid fhirUser online_access user/*.read',
};
