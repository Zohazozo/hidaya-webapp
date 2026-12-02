# Hidaya

Hidaya is an app-like website for exchanging useful supplies with a community. Organization accounts can donate or receive. Individual accounts can receive supplies and post needs.

The project runs in a web browser, so it can be opened on a laptop or phone. It is also a Progressive Web App (PWA): once hosted on HTTPS, supported browsers can add it to the home screen. It does not need an App Store release.

## What works

- Create an individual or organization account and sign in with a password.
- Individual accounts can post needs and request surplus listings, but cannot donate supplies.
- Organization accounts can post surplus, post needs, and offer supplies to meet a need.
- Preview a few live organization offers before signing up; use colored category buttons to start finding supplies.
- Browse recently added offers, offers in the city on your profile, community needs, and recommended matches.
- Create, search, filter, save, and close supply or need listings.
- Send a quantity request or offer with a message.
- Accept or decline requests, message participants, arrange a public pickup, and mark a transfer complete.
- Track request status and conversations in the inbox; see Ripple progress, streaks, and badges on the profile.
- Browse registered organizations and filter the directory to accounts that identify as nonprofits.
- Search nearby public places after pressing **Find public places with my location** and granting browser permission.
- Store accounts, listings, requests, and messages in a database. Local runs use SQLite; hosted deployments can use PostgreSQL.

There are no seeded users, listings, or invented nonprofit records. The public preview and organization directory only show information from accounts that have actually registered in this running database. Organization types are self-declared and are not independently verified.

## Open it on Windows

1. Download and extract the hidaya-webapp.zip file.
2. In VS Code, select **File → Open Folder…** and choose the extracted hidaya-webapp folder. Open the folder itself, not the ZIP file.
3. In VS Code, select **Terminal → New Terminal**. The terminal should be in the hidaya-webapp folder.
4. Check that Python is available:

   `powershell
   py --version
   `

   Use Python 3.11 or newer for this project.

5. Create a private Python environment and install the app packages:

   `powershell
   py -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   `

   If py selects an older Python version, use the version selector, for example `py -3.12 -m venv .venv`.

6. Start the app:

   `powershell
   .\.venv\Scripts\python.exe app.py
   `

7. Open **http://127.0.0.1:5000** in your browser. The app keeps running while that terminal is open. Press **Ctrl+C** in the terminal to stop it.

The local database and generated development secret are created in instance/ the first time the app starts. That folder is intentionally excluded from GitHub. Deleting it removes local accounts and listings. PostgreSQL's driver is only installed on non-Windows systems because the local Windows version uses SQLite.

To try both account roles, register an organization in your normal browser window and post a supply. Open an Incognito window or a second browser, register an individual account, and request the supply. The two browser sessions use the same local database, so you can switch windows to accept the request and arrange pickup.

## Use the location feature safely

Hidaya does not continuously track location. The browser asks for location only after a user presses the nearby places button. That one-time location is sent to the Hidaya server, which asks OpenStreetMap for named public venues around it. Hidaya does not store the coordinates in its database. If permission is declined or the search is unavailable, the participants can enter a public place manually.

Location permission works on localhost during development and on HTTPS when hosted. The app suggests parks, cafes, libraries, and community centers; the people arranging the transfer still need to confirm the place is open, staffed, and appropriate. Hidaya does not verify users, listings, or venues and does not supervise exchanges.

## Put the project on GitHub

1. Sign in to GitHub and create a new **empty** repository named hidaya-webapp. Do not add a README or license there; this folder already contains a README.
2. In VS Code's terminal, check that it is in the hidaya-webapp folder, then run:

   `powershell
   git init -b main
   git add .
   git status
   git commit -m "Build Hidaya community exchange app"
   git remote add origin https://github.com/YOUR-USERNAME/hidaya-webapp.git
   git push -u origin main
   `

3. Replace YOUR-USERNAME with your GitHub username. GitHub may open a browser window to authenticate.

For later updates, save your files and run:

`powershell
git add .
git commit -m "Describe your update"
git push
`

If this folder already has an origin remote, update it with `git remote set-url origin https://github.com/YOUR-USERNAME/hidaya-webapp.git` instead of running `git remote add origin` again.

## Give Hidaya a shareable web address

Pushing code to GitHub saves and shares the source code. It does not by itself run the app or create a public app URL. To give people a web address, deploy this Python app to a web host and connect it to PostgreSQL so all visitors use the same database.

One deployment path is Render:

1. Create a PostgreSQL database and a Python web service in the same region.
2. Connect the web service to the GitHub repository.
3. Use `pip install -r requirements.txt` as the build command and `gunicorn app:app` as the start command.
4. Add these environment variables to the web service:
   - `DATABASE_URL`: the database's internal connection URL.
   - `HIDAYA_SECRET_KEY`: a long random secret. Generate one locally with `py -c "import secrets; print(secrets.token_urlsafe(48))"` and paste the result into the host's environment settings.
   - `HIDAYA_COOKIE_SECURE`: `true`.
5. Deploy. The host will provide an HTTPS address that you can share. Connect a custom domain later if you want a branded URL.

The attached local SQLite database is not shared with the deployed site. A hosted PostgreSQL database is what lets separate visitors see the same listings and conversations. Hosting and database plans may have costs; check the host's current pricing before deploying.

## Important prototype limits

Organization type and name are self-declared. This version does not verify an organization's identity, verify email addresses, moderate posts, or provide a staffed safety team. The account rule prevents individual accounts from posting donations, but it cannot stop someone from falsely choosing an organization account. Do not treat an organization as verified unless a separate review process confirms it.

This is a working MVP, not a finished public service. Before using it for real exchanges, add organization review, report/block tools, email verification and recovery, database migrations, and a privacy/legal review. Meet in public places and do not post private addresses or sensitive information.

## Main project files

- app.py — Flask server, database models, account permissions, requests, conversations, and location lookup.
- templates/index.html — the app shell and welcome screen.
- static/css/app.css — responsive blue-and-white design.
- static/js/app.js — browser interactions and API requests.
- static/manifest.webmanifest and static/sw.js — installable PWA shell. The service worker caches only static app files, never account or listing data.
