# Changelog

Newest first. Versions before 3.4.2 have no notes.

## 4.5.0

- Ready for Edge Add-ons: each release now also has an Edge Add-ons package (just the extension, ready to upload), and SUBMIT-TO-EDGE.md walks through the submission.
- The unpacked extension now has the same ID on every computer (mdinmddplklkmkejhafjilngnlljmlia). Run setup.ps1 once more after updating, because the ID changed. Settings and saved personas in the panel start fresh.
- setup.ps1 can allow both the unpacked ID and the Edge Add-ons ID, so the store version and separate windows work together.
- Store listing text, logo, promo tile and screenshots (made-up sample data) added.

## 4.4.0

- Your admin session never touches disk any more. When you open a user in their own window, the helper keeps the session in memory and hands it to the new window once, through a one-time link on 127.0.0.1. It forgets it right after, or after 15 seconds if the window never asks for it. Before, it sat in a temporary file for about 20 seconds.
- The window now tells you to sign in yourself if it took too long to open.

## 4.3.2

- New icon: two app windows, each with its own user, on dark navy, to show that each user gets a separate session.
- Added a privacy policy (PRIVACY.md) and store listing notes.

## 4.3.1

- The extension now has its own icon (blue square with "SF" and a green dot), shown in the toolbar, the side panel and edge://extensions.

## 4.3.0

- New side panel design. The header is one slim line, and the tabs are Orgs, Activity, Updates and Settings.
- Each org is one compact row: a status dot, the org name, its environment, who you're signed in as, a Users button and a button to go to its tab. An org that isn't signed in gets a small Reload button instead of a large one.
- The note about closing the Login As window and not clicking Log Out is now a tip you can dismiss, and it stays in Settings under How it works. It no longer takes space at the bottom of every screen.
- The field API names switch has a home in Settings, and it's still above the user list too.
- Search filters fold away behind a Filters button that shows how many filters are on.
- User cards are tidier, with their links on one line at the bottom.
- One set of colours, sizes and spacing across the panel, no text smaller than 11 px, and switches you can see in both light and dark mode. The arrow keys move between tabs.

## 4.2.2

- Ticking "Field details on record pages" now shows the API names straight away. Before, you also had to click the Fields button on the page, which was easy to miss.
- The button on record pages now says Show API names or Hide API names.
- Field labels that Salesforce doesn't mark with an API name are now matched by their label text too.

## 4.2.1

- The "Field details on record pages" switch now also shows above the user list, where you see it after picking an org. Before, it was only at the bottom of the org list.
- If you turn on Fields and no field gets a name, the page now says so instead of looking unchanged.
- Release notes now list what changed in that version, taken from this changelog.

## 4.2.0

- Field details on record pages: a Fields button at the bottom left of a Lightning record page puts each field's API name next to its label. Click a name for its type, length, required, help text, picklist values and formula, a Copy button, and whether the signed-in user can read or edit it, with the profile or permission sets that give that access when Salesforce allows the lookup.
- In Login As windows the Fields button is always there, so you see the field access of the user you logged in as. In your own browser it shows only after you tick "Field details on record pages" in the side panel.

## 4.1.3

- The "Login As" helper card no longer shows on a user record in your own admin tab, for example after you click Details. It still shows in the isolated window, where it belongs.

## 4.1.2

- Click a user's profile badge to open that profile in Setup, in a new tab next to your admin tab.
- New Details link on each user opens their user record in Setup, also next to your admin tab.
- Each user card now shows the role, email and manager, and says "No role", "No email" or "No manager" when one isn't set.

## 4.1.1

- Access to this record now checks everything that can give or block access, not only the profile: permission sets and permission set groups (and muting inside a group), the role hierarchy above the owner, queues, nested public groups, All Internal Users, sharing rules, manual shares, teams, account sharing for opportunities, cases and contacts, and the parent record when the object is Controlled by Parent. Each check shows whether it gives access, blocks it or gives nothing.
- The user list is tidier: Login As sits on the right, Compare, Site login and record access are small links under the user, the filters sit in two neat rows, Side by side moved next to the org name, and an empty bar that showed under the filters is gone.

## 4.1.0

- Experience Cloud: external users have a Site button that logs in to their Experience Cloud site as them, in their own window, the same as "Log in to Experience as User" on the Contact. If they belong to several sites, you pick one.
- Personas: click the star next to a user to save them as a persona such as "Sales Rep". In any org, click the persona above the user list to find the matching user (same username without the sandbox suffix first, then profile and role).
- Side by side: pick 2 to 4 users and open them at once, tiled across the screen, on the page you're on. Handy for checking how one record looks to different users.
- Record access: when your admin tab is on a record, each user has a Record access button that says whether they can read, edit or delete it and why (ownership, View All or Modify All, the org-wide default, a sharing rule, a manual share, a team or a group).
- Compare two users: click Compare on one user and then on another to see where their access differs: permission sets, system permissions, object access and field access, with Copy as CSV. It only reads permission settings.
- When Salesforce refuses Login As (for example "Insufficient Privileges" or a frozen user), the new window says why in plain words and offers Try again. If Salesforce keeps reloading instead of finishing Login As, the window retries once by itself before explaining. Errors about the local helper in the side panel now say what to do.
- The README and the side panel now say why this beats Salesforce's own Login As: your admin tab stays signed in as you, even in orgs with "Force relogin after Login-As-User" on. The README also covers the window frame, the user filters and reconnecting a signed-out window.
- The user list has filters for profile, role and internal or external users, and hides integration and automated users by default. In orgs with more than 200 active users, the filters search the whole org.
- When your admin session ends, a Login As window that gets signed out shows a "Reconnect" card instead of a bare login page. The side panel then lists the signed-out user and opens a fresh window as them once your admin tab is signed in again.
- Login As windows now show a coloured frame and a label with the environment, org and user (red and "PRODUCTION" for production), and the window title starts with the user's name, so windows are easy to tell apart.

## 4.0.3

- Searching the user list now also searches Salesforce, so orgs with more than 200 active users can find everyone.
- Removed the old launch page path (`launch.html`, `launch.js`, `launch-redirect.js`, the `/sfsm-launch` redirect and the native host's `handoff` action), unused since 3.5.1, plus the unreferenced `salesforce-bridge.js` and `title.js`. Because the content-script list changed, the next Login As for each user opens a fresh isolated profile once.
- `setup.ps1` now finds Edge in `Program Files (x86)`, picks the browser itself when only one is installed, and explains a missing Node.js.
- README rewritten as a first-time install guide; version history moved here.

## 4.0.0 to 4.0.2

Added the GitHub release workflow and the **Release notes** tab that checks for a newer version, and the side panel now puts the active Salesforce org first.

## 3.6.1

(1) "Open the page I'm on" now follows your active tab live instead of the page captured at scan time. (2) Fixes the logout guard not arming since 3.5.1: the extension now recognises an isolated profile from its host-written sign-in page, and that page waits (up to ~6 s) for the extension to answer before signing in, so the guard is armed before you can reach Log Out. "Logout guard armed" appears in the Activity tab.

## 3.6.0

Adds an **Activity** tab: every Login As (org, user, new/existing profile, page opened), org scans and session problems, user loads, and blocked logouts, with Logins/Problems filters, search, CSV export and Clear. The native host keeps the log in `activity.jsonl` next to `host.log`, so isolated windows and the main profile share one log. Session IDs are never recorded (anything that looks like one is redacted). It keeps roughly the last 1,500 entries.

## 3.5.1

The sign-in step no longer depends on the extension running inside the new profile. The native host writes a small one-time local page that POSTs the admin session to frontdoor and continues to Salesforce's Login As, opens it directly, and deletes it about 20 seconds later (stale ones are also swept on the next launch). Fixes the window that stopped on Salesforce's "URL No Longer Exists" page. The extension is still loaded in that profile for the logout guard.

## 3.5.0

Login As can open the same page your admin tab is on (record, list, Setup page) as the selected user. The "Open the page I'm on" checkbox in the user list controls it. The target user still needs access to that page; otherwise Salesforce shows its normal access message.

## 3.4.9

Isolated profiles are keyed by a fingerprint of the extension's permissions (not its version). If an update changes permissions, Edge disables the extension inside already-existing isolated profiles (nobody can approve the prompt there), so a changed fingerprint opens a fresh profile instead. Profiles created by older versions are abandoned and can be deleted from your profiles folder. In a new profile, click "Not now" on Edge's "Turn off extensions in developer mode" prompt: choosing "Turn off extensions" disables this extension in that profile.

## 3.4.8

Adds a content-script path (`launch-redirect.js`) as a second way to forward the `/sfsm-launch` start page to the launch page, plus console logging in the background service worker for diagnosing a stuck launch.

## 3.4.7

A brand-new isolated profile can open its first tab before the extension has loaded, which showed "ERR_BLOCKED_BY_CLIENT" until you pressed Refresh. The window now starts on a plain `https://<org>/sfsm-launch#...` page and the extension sends that tab to its launch page as soon as it is running. Profiles are per user again (the per-version profiles from 3.4.6 are gone).

## 3.4.6

Isolated profiles are now created per extension version. An existing Edge profile disables the extension when an update adds permissions, which showed up as "ERR_BLOCKED_BY_CLIENT" on the launch page. Old profile folders under your profiles path can be deleted after updating.

## 3.4.5

Isolated profiles share your admin's server-side session (that is how the handoff skips the login page), so logging out in one logged the admin out everywhere. The isolated profile now redirects Salesforce's `/secur/logout.jsp` to a page that offers to close the window instead. Close the window when you are done.

## 3.4.4

Redesigns the side panel: org cards sorted ready-first with environment chips (Sandbox/Developer/Scratch), a one-click "Reload tab & rescan" for stale sessions, user cards with initials avatars and profile chips, a Recent section per org, sticky search (Enter launches when exactly one match), an "Opening…" state, toast confirmations, and light/dark themes.

## 3.4.3

Works like Salesforce Inspector Reloaded's Login As, but in a separate persistent profile instead of incognito: your admin session is handed once to the new isolated profile (private temp file, deleted on read, 2-minute expiry, never on the command line or in logs), signed in via frontdoor, then Salesforce's own `servlet.su` Login As runs for the selected user. Cookies never mix with your normal profile. This replaces the old rule that the SID was never sent to the native host. If the handoff fails it falls back to the normal sign-in + helper flow below.

## 3.4.2

Fixes the helper not finding the Login action: Lightning Setup renders the user record in an iframe, so the helper now runs in all frames (new `webNavigation` permission), also recognises `<input type="button" value="Login">`, and reports how many frames it scanned.

## 3.4.1

Fixed the Login As launch destination. Salesforce Lightning Setup is opened on the org's matching `my.salesforce-setup.com` host instead of sending the Setup route to `my.salesforce.com`, which could redirect to a separate login page.
