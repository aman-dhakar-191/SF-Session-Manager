# Submitting SF Session Manager to Edge Add-ons

This guide takes you from nothing to a published listing. Every step in it is yours to do: creating the account, filling in the form and pressing Submit.

## What you need

- A Microsoft account (Outlook, Hotmail or any account you use with Microsoft).
- The **Edge Add-ons package** from the latest GitHub release: `SF-Session-Manager-Edge-Store-Vx.y.z.zip`. It holds only the extension, with `manifest.json` at the top of the ZIP, ready to upload. Don't upload the other ZIP (that one is for the helper).
- The text in [STORE-LISTING.md](STORE-LISTING.md) and the images in [store-assets](store-assets).

## 1. Sign up as an Edge extension developer (free)

1. Go to https://partner.microsoft.com/dashboard/microsoftedge/overview and sign in with your Microsoft account.
2. Register for the Microsoft Edge program. Pick an **individual** account unless you publish for a company. There is no fee.
3. Fill in your publisher name. This shows on the listing as the developer, so use the name you want people to see.

## 2. Create the submission

1. In Partner Center, open **Microsoft Edge** and click **Create new extension**.
2. **Packages:** upload `SF-Session-Manager-Edge-Store-Vx.y.z.zip`. Partner Center checks it and reads the name, version and permissions from it.
3. **Availability:** choose **Hidden** for a first test (only people with the link can install it) or **Public**. Leave all markets selected unless you want to limit them.
4. **Properties:**
   - Category: **Developer tools**.
   - Privacy policy: choose that the extension needs one, and paste the privacy policy URL from STORE-LISTING.md.
   - Website and support contact: the GitHub URL from STORE-LISTING.md.
   - Mature content: No.
5. **Store listings** (English):
   - Description: the description from STORE-LISTING.md.
   - Extension store logo: `store-assets/logo-300.png`.
   - Small promotional tile: `store-assets/promo-small-440x280.png`.
   - Screenshots: the five `store-assets/screenshot-*.png` files, in order.
   - Search terms: from STORE-LISTING.md.
   - YouTube video: optional. You can add the demo video once it is on YouTube.
6. **Submit:** in **Notes for certification**, paste this:

   > SF Session Manager is a side panel for Salesforce. To test it, sign in to any Salesforce org in Edge (a free Developer Edition org works: https://developer.salesforce.com/signup), open the side panel from the toolbar icon, and the org and its users appear. Opening a user in a separate window needs an optional helper for Windows that users install themselves from the GitHub page; everything else works without it. Permission reasons and data use are in https://github.com/aman-dhakar-191/SF-Session-Manager/blob/main/STORE-LISTING.md and the privacy policy is at https://github.com/aman-dhakar-191/SF-Session-Manager/blob/main/PRIVACY.md.

7. Press **Publish**. That sends it for review.

## 3. Review

Microsoft reviews every submission by hand. Expect up to about 7 business days; it is often quicker. You get an email when it passes or if they need changes. The fields reviewers look at most closely for this extension are the cookie permission and native messaging, and STORE-LISTING.md answers both.

## 4. After it is approved: the store ID

The store gives the extension its own ID, different from the unpacked copy's ID (`mdinmddplklkmkejhafjilngnlljmlia`). You find it in Partner Center on the extension's overview page, or in `edge://extensions` under SF Session Manager once you install it from the store.

The helper only answers extension IDs listed in its registration. It can list both IDs at once, so the store version and the unpacked copy both work:

- **Quick way, for you now:** run setup again with the store ID added:

  ```powershell
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -ExtensionId <store ID>
  ```

- **Lasting way, for everyone:** put the store ID in `setup.ps1` as `$StoreExtensionId = "<store ID>"` and make a release (or ask Claude to). After that, setup allows the store ID by itself and doesn't ask anything.

## 5. What to tell users about the helper

People who install from the store get the side panel, search, compare, record access and field names straight away. To open users in separate windows they also need the helper:

1. Install Node.js (LTS) from https://nodejs.org.
2. Download `SF-Session-Manager-Vx.y.z.zip` (the full ZIP, not the store package) from the GitHub releases page and unzip it to a folder they keep, for example `C:\Tools\SF-Session-Manager`.
3. Run `setup.ps1` from that folder as the README describes, and restart Edge.

They don't load the unpacked extension in Edge when they use the store version. The helper uses the unpacked copy only inside the separate user windows.

## 6. Publishing updates

For each new version: make the GitHub release as usual, then in Partner Center open the extension, choose **Update**, upload the new `SF-Session-Manager-Edge-Store-Vx.y.z.zip`, and publish. Updates go through review too.

## Good to know

- Installing from the store gives the extension a new ID, so settings, recent users and saved personas from the unpacked version don't carry over.
- The manifest has a fixed `key` so the unpacked copy always has the same ID on every computer. The store package is built without it, because the store sets its own.
