# Edge Add-ons listing notes

Text to paste into the Microsoft Edge Add-ons submission form. The privacy policy is in [PRIVACY.md](PRIVACY.md).

## Single purpose

Help Salesforce admins find users in their own orgs and log in as them in separate windows, without losing their own admin session.

## Why each permission is needed

| Permission | Why |
| --- | --- |
| `tabs` | Finds the Salesforce tabs you have open so the side panel can list your orgs, and opens or switches to a tab when you click a user or record. |
| `sidePanel` | Shows the extension's interface in the browser side panel. |
| `nativeMessaging` | Talks to the optional helper program on your own computer, which opens each user in a separate browser window. |
| `storage` | Saves your settings, recent users and saved personas on your computer. |
| `cookies` | Reads the Salesforce session cookie of the org you have open, so the extension can call that same org's API on your behalf. |
| `webNavigation` | Finds the frames inside a Salesforce Setup page so the Login As button can be clicked in the right one. |
| `declarativeNetRequest` | In a user's separate window, stops a Salesforce logout from also signing out your admin session. |

## Why each host permission is needed

| Host | Why |
| --- | --- |
| Salesforce domains (`*.salesforce.com`, `*.my.salesforce.com`, `*.force.com`, `*.salesforce-setup.com`, `*.visualforce.com`, `*.vf.force.com`) | Reads the session cookie and calls the Salesforce API of the org you are signed in to, and adds the Login As card and field names to Salesforce pages. |
| `api.github.com` | Checks the project's GitHub releases when you open the Updates tab, to show the latest version and its notes. |

## Content scripts

- `login-as-helper.js` runs on Salesforce pages. It finds the Login As button and shows the Login As card in a user's separate window.
- `field-details.js` runs on Lightning record pages. It shows field API names and details next to field labels when you turn that on.

## Data use answers

- Collects: authentication information (Salesforce session cookie, used only to call the user's own org) and personal information shown in Salesforce (user names, usernames, emails), only to display it in the side panel.
- Not sold, not shared with third parties, not used for anything unrelated to the extension's purpose.
- No remote code. All code ships in the package.
- No analytics or tracking.

## Note for reviewers

Opening a user in a separate window needs a helper program the user installs themselves (Windows, `setup.ps1`). Everything else works without it. Setup steps are in the README.

The Salesforce session is never written to disk. The helper holds it in memory and hands it to the new window once, through a one-time link on 127.0.0.1 with a random 256-bit token, then forgets it (after the first request, or after 15 seconds).
