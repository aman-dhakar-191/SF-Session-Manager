# Privacy policy for SF Session Manager

Last updated: 15 December 2026 (session handoff kept in memory only)

SF Session Manager is a browser extension for Salesforce admins. It helps you find users in your own Salesforce orgs and log in as them in separate windows. This page explains what data it touches, where that data goes and what stays on your computer.

## The short version

- The extension has no server of its own. Nothing is sent to the developer or to any other company.
- There are no analytics, no tracking and no ads.
- Your Salesforce data only goes between your browser and your own Salesforce orgs.
- Anything the extension keeps is stored on your own computer, and you can delete it.

## What the extension reads

**Your Salesforce session cookie.** When you have a Salesforce org open in a tab, the extension reads that org's session cookie (`sid`). It uses it to call the Salesforce API of that same org, the same way the Salesforce website does. The cookie is only sent back to that org's own Salesforce address.

**Data from your Salesforce org.** Using that session, the extension asks your org for things the side panel shows you: the org's name and ID, users (name, username, email, profile, role, manager, active status), permission sets and groups, sharing settings for a record you check, field details for a record page, and Experience Cloud sites. It only reads what your own Salesforce account is allowed to see. It does not change records or settings in your org.

**The Salesforce page you are on.** On Salesforce pages, the extension adds small tools to the page: the Login As card in a separate user window and the field name labels on record pages. To do that it reads the page's field labels and buttons in your browser.

## Where data goes

- **Your Salesforce orgs.** All Salesforce API calls go to the org you are signed in to, on Salesforce's own domains.
- **GitHub, only when you open the Updates tab.** The extension asks GitHub's public API for the latest release of this project, so it can show you release notes. No Salesforce data is included. GitHub sees the request like any other web request from your computer.
- **The local helper, only if you install it.** See below.

Nothing else. The extension never sends data to the developer or to third parties.

## What is stored in your browser

The extension keeps a few things in the browser's local extension storage:

- Your settings, such as whether field names are shown and whether integration users are hidden.
- The last few users you opened in each org (their Salesforce IDs, up to four per org).
- Personas you save yourself (a label you choose plus the user's name, username, profile and role).
- Details of the user window that is currently open, so the Login As tools know which user it is for.

These stay until you remove them in the extension or uninstall it.

## The optional helper program (Windows)

Opening a user in their own window needs a small helper program on your computer. You install it yourself with `setup.ps1`, and it only runs on your machine. The extension talks to it through the browser's native messaging, never over the internet.

When you open a user in their own window:

- The extension passes your admin session to the helper so the new window can sign in. The helper keeps it in memory only and never writes it to disk or to a log. It hands it to the new window once, through a one-time link that only works on your own computer (127.0.0.1) and only for that window's first request. The helper then forgets it straight away, or after 15 seconds if the window never asks for it.
- The helper creates a separate browser profile for that org and user under `%LOCALAPPDATA%\SFSessionManager\Profiles`. That profile holds normal browser data for the window (such as cookies) and a small file with the org ID, user ID, username, name and org address.
- The helper writes logs under `%LOCALAPPDATA%\SFSessionManager\Logs`: a technical log of launches and errors, and the activity list you see in the Activity tab (org, user name, username and what happened). Anything that looks like a session ID is removed before it is saved. The activity list is kept to about the last 1,500 entries.

You can clear the activity list with the Clear button in the Activity tab. You can delete the profiles and logs at any time by deleting the `SFSessionManager` folder.

## Your choices

- Uninstall the extension to remove everything it stored in the browser.
- Delete `%LOCALAPPDATA%\SFSessionManager` to remove the helper's profiles and logs.
- Don't install the helper if you don't need separate user windows. The rest of the extension works without it.

## Changes

If this policy changes, the new version will be published in this file in the project's GitHub repository, with a new date at the top.

## Contact

Questions or concerns? Open an issue at https://github.com/aman-dhakar-191/SF-Session-Manager/issues.
