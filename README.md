# DailyUs 🧡

A small daily journal for two: up to 3 photos, a voice note and a few words. It is an installable web app on GitHub Pages, with a Google Apps Script backend that stores everything in **your own Google Drive**.

```
index.html  styles.css  app.js  manifest.json  sw.js  icons/   → GitHub Pages
gas/Code.gs                                                    → Google Apps Script
```

Nothing secret is stored in this repository. The web app URL and passcode are typed into each phone and kept in that browser's `localStorage`.

## 1. Create the Apps Script backend

1. Go to <https://script.google.com> while signed in to the Google account with your Google One storage, then **New project**. Name it `DailyUs`.
2. Replace the contents of `Code.gs` with [`gas/Code.gs`](gas/Code.gs) and save.
3. Make a long random passcode. In PowerShell:
   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object {[char]$_})
   ```
4. Open **Project Settings (⚙) → Script Properties → Add script property**: name `SHARED_SECRET`, value your passcode. Save.
5. Back in the editor, choose the `setup` function and click **Run**. Approve the permissions (Google warns that the app is unverified because it is your own script: **Advanced → Go to DailyUs**). This creates the `DailyUs` folder and the `DailyUs_Index` Sheet.

## 2. Deploy as a Web App

1. **Deploy → New deployment → ⚙ → Web app**.
2. **Execute as:** Me.
3. **Who has access:** Anyone.
4. **Deploy** and copy the URL ending in `/exec`.

"Anyone" means anyone can *call* the URL; every request is rejected without the passcode.

**After changing `Code.gs`:** use **Deploy → Manage deployments → ✏ → Version: New version → Deploy**. This keeps the same URL.

## 3. Publish the app with GitHub Pages

1. Create a new repository on GitHub (for example `dailyus`).
2. From this folder:
   ```bash
   git init
   git add .
   git status          # check that no private files are listed
   git commit -m "DailyUs"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/dailyus.git
   git push -u origin main
   ```
3. In the repository: **Settings → Pages → Build and deployment → Deploy from a branch**, branch `main`, folder `/ (root)`. Save.
4. After a minute the app is at `https://YOUR_USERNAME.github.io/dailyus/`.

On a free GitHub plan, Pages needs a **public** repository. That is fine: the code holds no secrets and none of your photos or notes.

### Keep local config out of Git

Put any local notes, config or passcode files under names covered by [`.gitignore`](.gitignore) (for example `secrets.txt` or `.env`). Never write the passcode or web app URL into a tracked file.

## 4. Install on both phones (Galaxy S22 / S25)

1. Open the GitHub Pages address in **Chrome** or **Samsung Internet**.
2. In the setup screen, paste the `/exec` URL, enter the passcode and choose **Steven** or **Girlfriend**. Send the URL and passcode to each other privately.
3. Install:
   - **Chrome:** ⋮ menu → **Add to Home screen** → **Install**.
   - **Samsung Internet:** ☰ menu → **Add page to → Home screen**.
4. The first time you record, allow microphone access.

## How it works, and limits

- **Private files.** Photos and voice notes are not shared by link. The app downloads them through the script after the passcode check and keeps a copy on the phone, so the first view takes a few seconds and later views are quick.
- **Storage.** Files go to `DailyUs/YYYY-MM/` and count against your Drive storage, including your partner's uploads.
- **Sizes.** Photos are resized to at most 1600 px wide (JPEG, 0.8). Voice notes stop at 5 minutes.
- **Dates.** An entry is filed under the date on the sender's phone.
- **Upload progress** shows the preparation steps, then an animated bar while sending. Apps Script does not allow the browser to measure upload percentage.
- **Offline.** The app opens offline, but sending and loading new entries need a connection. A typed note is kept if the app closes; photos and recordings are not.
- **Deleting or editing an entry** is done in Drive: delete the row in `DailyUs_Index` and move its files to the bin. Photos already viewed stay on a phone until you use **⚙ → Forget this phone**.

## Security notes

- Anyone with both the URL and the passcode can read and add entries. If either leaks, change `SHARED_SECRET` (takes effect at once), then update both phones.
- "Steven" / "Girlfriend" is a label, not a login.
- Reading requests carry the passcode in the URL over HTTPS.
- All `YOUR_USERNAME.github.io` projects share one browser origin, so other sites you publish there could read this app's stored passcode. Only publish code you trust on that account.

## Renaming "Girlfriend"

Change both the `value` and the visible text of that option in `index.html`.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Unexpected reply" or "Could not reach the server" | Check that the URL ends in `/exec` and access is **Anyone**. |
| "Wrong passcode" | Compare with the Script Property; watch for spaces. |
| `SHARED_SECRET is not set` | Add the Script Property (step 1.4). |
| Permission errors | Run `setup` again in the editor and approve. |
| Code changes have no effect | Deploy a **new version** (step 2). |
