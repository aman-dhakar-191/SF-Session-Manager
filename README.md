# SF Session Manager V4.0.2

## Install and update from a release

To publish a release, open **Actions → Create release → Run workflow** on GitHub, select `main`, and choose `patch`, `minor`, or `major`. The workflow updates the extension and README versions, pushes a version commit and tag, and attaches the ZIP to the GitHub release.

Download `SF-Session-Manager-Vx.y.z.zip` from the GitHub release and extract it to `C:\Tools\SF-Session-Manager`. Replace `Vx.y.z` in the command with the version you downloaded:

```powershell
Expand-Archive "$env:USERPROFILE\Downloads\SF-Session-Manager-Vx.y.z.zip" `
  -DestinationPath "C:\Tools\SF-Session-Manager" -Force
```

Use the same command for both the initial install and updates. For a first install, load the `extension` folder as an unpacked extension in `edge://extensions`, then run `setup.ps1` to register the native host. For updates, reload the extension in `edge://extensions` and close any already-open isolated profile windows; do not rerun `setup.ps1` when keeping the same install folder.

The **Release notes** tab checks GitHub for the latest release and shows its notes. If a newer version is available, **Get vX.Y.Z on GitHub** opens its release page so you can download the ZIP and use the extraction command above. Approve the `api.github.com` permission when Edge prompts; the extension cannot install or reload its own source.

V3.6.1: (1) "Open the page I'm on" now follows your active tab live instead of the page captured at scan time. (2) Fixes the logout guard not arming since 3.5.1: the extension now recognises an isolated profile from its host-written sign-in page, and that page waits (up to ~6 s) for the extension to answer before signing in, so the guard is armed before you can reach Log Out. "Logout guard armed" appears in the Activity tab.

# SF Session Manager V3.6.0

V3.6.0 adds an **Activity** tab: every Login As (org, user, new/existing profile, page opened), org scans and session problems, user loads, and blocked logouts, with Logins/Problems filters, search, CSV export and Clear. The native host keeps the log in `activity.jsonl` next to `host.log`, so isolated windows and the main profile share one log. Session IDs are never recorded (anything that looks like one is redacted). It keeps roughly the last 1,500 entries.

# SF Session Manager V3.5.1

V3.5.1: the sign-in step no longer depends on the extension running inside the new profile. The native host writes a small one-time local page that POSTs the admin session to frontdoor and continues to Salesforce's Login As, opens it directly, and deletes it about 20 seconds later (stale ones are also swept on the next launch). Fixes the window that stopped on Salesforce's "URL No Longer Exists" page. The extension is still loaded in that profile for the logout guard.

# SF Session Manager V3.5.0

V3.5.0: Login As can open the same page your admin tab is on (record, list, Setup page) as the selected user. The "Open the page I'm on" checkbox in the user list controls it. The target user still needs access to that page; otherwise Salesforce shows its normal access message.

# SF Session Manager V3.4.9

V3.4.9: isolated profiles are keyed by a fingerprint of the extension's permissions (not its version). If an update changes permissions, Edge disables the extension inside already-existing isolated profiles (nobody can approve the prompt there), so a changed fingerprint opens a fresh profile instead. Profiles created by older versions are abandoned and can be deleted from your profiles folder. In a new profile, click "Not now" on Edge's "Turn off extensions in developer mode" prompt: choosing "Turn off extensions" disables this extension in that profile.

# SF Session Manager V3.4.8

V3.4.8: adds a content-script path (`launch-redirect.js`) as a second way to forward the `/sfsm-launch` start page to the launch page, plus console logging in the background service worker for diagnosing a stuck launch.

# SF Session Manager V3.4.7

V3.4.7: a brand-new isolated profile can open its first tab before the extension has loaded, which showed "ERR_BLOCKED_BY_CLIENT" until you pressed Refresh. The window now starts on a plain `https://<org>/sfsm-launch#...` page and the extension sends that tab to its launch page as soon as it is running. Profiles are per user again (the per-version profiles from 3.4.6 are gone).

# SF Session Manager V3.4.6

V3.4.6: isolated profiles are now created per extension version. An existing Edge profile disables the extension when an update adds permissions, which showed up as "ERR_BLOCKED_BY_CLIENT" on the launch page. Old profile folders under your profiles path can be deleted after updating.

# SF Session Manager V3.4.5

V3.4.5: isolated profiles share your admin's server-side session (that is how the handoff skips the login page), so logging out in one logged the admin out everywhere. The isolated profile now redirects Salesforce's `/secur/logout.jsp` to a page that offers to close the window instead. Close the window when you are done.

# SF Session Manager V3.4.4

V3.4.4 redesigns the side panel: org cards sorted ready-first with environment chips (Sandbox/Developer/Scratch), a one-click "Reload tab & rescan" for stale sessions, user cards with initials avatars and profile chips, a Recent section per org, sticky search (Enter launches when exactly one match), an "Opening…" state, toast confirmations, and light/dark themes.

# SF Session Manager V3.4.3

V3.4.3 works like Salesforce Inspector Reloaded's Login As, but in a separate persistent profile instead of incognito: your admin session is handed once to the new isolated profile (private temp file, deleted on read, 2-minute expiry, never on the command line or in logs), signed in via frontdoor, then Salesforce's own `servlet.su` Login As runs for the selected user. Cookies never mix with your normal profile. This replaces the old rule that the SID was never sent to the native host. If the handoff fails it falls back to the normal sign-in + helper flow below.

# V3.4.2 notes

V3.4.2 fixes the helper not finding the Login action: Lightning Setup renders the user record in an iframe, so the helper now runs in all frames (new `webNavigation` permission), also recognises `<input type="button" value="Login">`, and reports how many frames it scanned. V3.4.1 fixed the Login As launch destination. Salesforce Lightning Setup is opened on the org's matching `my.salesforce-setup.com` host instead of sending the Setup route to `my.salesforce.com`, which could redirect to a separate login page.

## Login As workflow

1. Search active users in the discovered Salesforce org.
2. Click **Login As** beside the selected user.
3. The selected user's persistent isolated Edge profile opens the Setup user-record route on the org's `my.salesforce-setup.com` host.
4. If the profile is new, sign in as your administrator in that profile and allow Salesforce to finish loading.
5. The SF Session Manager helper should appear on the selected user's Setup record. Click **Find Salesforce Login action**.
6. The helper clicks the official Salesforce Login action only when exactly one matching action is found. Otherwise it asks you to use the visible Salesforce action manually.

## Requirements and limits

- The administrator must have permission to log in as other users, and the org must allow it.
- A new isolated profile requires its own administrator sign-in. No SID is copied from the original Edge profile.
- The original profile's SID is used only for org/user discovery; it is never sent to the native host, copied, logged, or persisted.
- The Setup route and helper are UI-dependent and must be tested against the org's Salesforce UI version.

## Update

Extract over `C:\Tools\SF-Session-Manager`, then reload the extension at `edge://extensions` (accept the new permission prompt), and close any already-open isolated profile windows so they reload the updated extension. The native host is already registered to that folder, so do not rerun `setup.ps1` if you keep the same folder.
