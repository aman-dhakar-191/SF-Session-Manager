# SF Session Manager V4.5.0

SF Session Manager is a Microsoft Edge extension for Salesforce **Login As**. Each user you log in as gets their own separate browser profile, so their cookies never mix with your admin tab and you can keep several users open side by side. It works like Salesforce Inspector Reloaded's Login As, but in a persistent window instead of incognito.

**Why not Salesforce's own Login As?** With the built-in button, your own tab turns into the other user, you can only be one user at a time, and in orgs with **Force relogin after Login-As-User** turned on (the default in newer orgs), logging out of that user signs you out of Salesforce completely. With SF Session Manager your admin tab stays signed in as you, each user opens in their own window, and you never have to sign back in to get back to yourself.

It runs on Windows. Google Chrome also works, but Edge is the browser it is tested on.

## Before you start

You need:

- **Windows 10 or 11** with **Microsoft Edge**.
- **Node.js (LTS)** from [nodejs.org](https://nodejs.org). Accept the defaults while installing. To check it, open PowerShell and run `node --version`; it should print a version number.
- A Salesforce user that is allowed to log in as other users. In Setup, **Login Access Policies** must have **Administrators Can Log in as Any User** turned on, and your profile needs the **Manage Users** permission.

## First-time install

Plan for about ten minutes. Each step only needs doing once.

### 1. Download and unzip

1. Open the [latest release](https://github.com/aman-dhakar-191/SF-Session-Manager/releases/latest) and download `SF-Session-Manager-Vx.y.z.zip` under **Assets**.
2. Open PowerShell (press Start, type `PowerShell`, press Enter) and run this, replacing `Vx.y.z` with the version you downloaded:

```powershell
Expand-Archive "$env:USERPROFILE\Downloads\SF-Session-Manager-Vx.y.z.zip" `
  -DestinationPath "C:\Tools\SF-Session-Manager" -Force
```

You should now have `C:\Tools\SF-Session-Manager\extension`, `native-host` and `setup.ps1`. Keep the folder where it is: the next steps point Edge at it.

### 2. Load the extension in Edge

1. In Edge, go to `edge://extensions`.
2. Turn on **Developer mode** (bottom left).
3. Click **Load unpacked** and pick `C:\Tools\SF-Session-Manager\extension`.
4. SF Session Manager now shows in the list. Its ID is always `mdinmddplklkmkejhafjilngnlljmlia`, so setup already knows it.

### 3. Connect the extension to Windows

The extension opens new browser windows through a small helper on your computer. `setup.ps1` registers that helper. In PowerShell, run:

```powershell
cd C:\Tools\SF-Session-Manager
Unblock-File .\setup.ps1
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

When it asks for an Edge Add-ons ID, just press Enter (you loaded the unpacked folder). If you installed SF Session Manager from Edge Add-ons instead, paste the ID shown under it in `edge://extensions`. If both Edge and Chrome are installed it also asks which one to use; pick Edge. It ends with **Setup complete**.

### 4. Restart Edge

Close every Edge window, including any in the system tray, and open Edge again. The helper is only picked up after a full restart.

### 5. Log in as someone

1. Open your Salesforce org and sign in as your admin user as usual.
2. Click the SF Session Manager icon in the toolbar (pin it from the puzzle-piece menu if you don't see it). The side panel opens and lists the orgs open in your tabs.
3. Pick your org, find a user, and click **Login As**.
4. A new window opens already signed in as that user. The first time, Edge may ask whether to **Turn off extensions in developer mode**: click **Not now**, or the extension stops working in that window.

Tick **Open the page I'm on** to open the same record or page you're on as that user.

## Everyday use

- **Close the window** when you're done with a user. Don't use Salesforce's **Log Out** there: the new window shares your admin session, so logging out would sign your admin tab out too. The extension blocks that button and offers to close the window instead.
- Each user keeps their own window profile, so opening the same user again is quick.
- Each window has a coloured frame and a label with the org and user. Red with **PRODUCTION** means you're working in production.
- **Compare**: click it on one user and then another to see where their access differs. **Copy as CSV** puts it on the clipboard.
- **User details**: each user shows their role, email and manager. Click the profile badge to open that profile in Setup, or Details to open the user record, in a new tab next to your admin tab.
- **Field details on record pages**: Lightning record pages show each field's API name next to its label, with a Show or Hide API names button at the bottom left. Click one for its type, help text, picklist values, formula and whether the signed-in user can read or edit it. It's always on in Login As windows; in your own browser, tick "Field details on record pages" in the side panel.
- **Access to this record**: when your admin tab is on a record, this shows whether a user can read, edit or delete it, and goes through each thing that could give or block access: object permissions from the profile, permission sets and permission set groups (including muting), View All and Modify All, the org-wide default, ownership and queues, the role hierarchy, sharing rules, manual shares, teams, the account for opportunities, cases and contacts, and the parent record for objects that are Controlled by Parent (a Quote's Opportunity, for example).
- **Side by side…**: tick 2 to 4 users to open them at once, tiled across the screen, on the page you're on.
- **Personas**: click the star next to a user to save them (for example "Sales Rep"). In any other org, click the persona above the list to find the matching user.
- **Site**: external users get a Site button that logs in to their Experience Cloud site as them. The coloured frame and the signed-out card don't show on site pages (`*.my.site.com` or your own domain), because the extension only runs on Salesforce's own domains.
- Use the **profile**, **role** and **type** menus under the search box to narrow the user list. Integration and automated users are hidden unless you untick **Hide integration users**.
- The **Activity** tab lists every Login As, scan and problem, with search and CSV export.
- The **Updates** tab tells you when a newer version is out. The **Settings** tab has the switch for field API names on record pages.

## Updating

1. Download the new ZIP and run the same `Expand-Archive` command from step 1. It overwrites the old files.
2. In `edge://extensions`, click **Reload** on SF Session Manager and accept any new permission prompt.
3. Close any open Login As windows so they pick up the new version.

You don't need to run `setup.ps1` again unless you moved the folder. Exception: when updating from a version before 4.5.0, run it once more, because the extension's ID changed to a fixed one in 4.5.0.

## Troubleshooting

- **"Specified native messaging host not found"** or nothing happens on Login As: `setup.ps1` hasn't run, or it ran before 4.5.0. Run step 3 again, then restart Edge.
- **The org shows a session problem**: click **Reload tab & rescan** on its card. If it persists, sign in to that org again in your normal tab.
- **The new window asks you to sign in**: your admin session couldn't be handed over. Sign in as your admin there; the helper on the user's Setup page then offers **Find Salesforce Login action**, which clicks Salesforce's own Login button for you.
- **A user isn't in the list**: the list shows the first 200 active users. Type 2 or more letters, or pick a filter, to search every active user in the org. Integration users are hidden until you untick **Hide integration users**.
- **A Login As window shows "Signed out"**: your admin session ended (it timed out or you logged out in your admin tab). Don't sign in on that page, because the window would then be you, not the user. Sign in to the org again in your admin tab if needed, open the side panel and click **Reconnect** on the signed-out user.
- **Logs**: `%LOCALAPPDATA%\SFSessionManager\logs` holds `host.log` and `activity.jsonl`.

## How your admin session is handled

When you click Login As, the extension reads your admin session cookie for that org and passes it to the local helper. The helper keeps the session in memory only and serves a one-time sign-in page from `127.0.0.1`, at a random 256-bit link that works once. The new window opens that link; the helper then forgets the session, or after 15 seconds if the window never asks for it. Nothing is written to disk. That page posts the session to Salesforce's `frontdoor.jsp` and then runs Salesforce's own Login As (`servlet.su`). The session never appears in a URL, on a command line or in the logs, and anything in the activity log that looks like a session ID is redacted.

Isolated profiles live in `%LOCALAPPDATA%\SFSessionManager\Profiles`, one folder per user. When an update changes the extension's permissions, new folders are created and the old ones can be deleted.

## Uninstall

1. Remove the extension in `edge://extensions`.
2. Delete `C:\Tools\SF-Session-Manager` and `%LOCALAPPDATA%\SFSessionManager`.
3. Remove the helper registration:

```powershell
Remove-Item "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.sf_session_manager" -ErrorAction SilentlyContinue
Remove-Item "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.sf_session_manager" -ErrorAction SilentlyContinue
```

## Publishing a release (maintainer)

On GitHub, open **Actions → Create release → Run workflow**, select `main`, and choose `patch`, `minor` or `major`. The workflow bumps the version in `extension/manifest.json` and this README's title, commits and tags it, and attaches the ZIP to a new release. Add notes to [CHANGELOG.md](CHANGELOG.md) before you run it.

## Privacy

SF Session Manager has no server and sends nothing to the developer. Read the [privacy policy](PRIVACY.md).
