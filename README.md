# NightBrowse — complete starter project

This is a standalone starter project for a school software-engineering assessment. It contains:

- Express application server
- Playwright 1.66 and Chromium running inside GitHub Codespaces
- Remote browser screenshot display with mouse, keyboard and scroll input
- Multiple tabs and navigation
- SearXNG JSON search integration
- Persistent bookmarks and browsing history
- A manual Security Lab to record teacher-approved observations from the managed ChromeOS device
- Optional screenshot evidence upload and JSON report export
- Unit tests and a Playwright UI smoke test

## Important scope note

The Playwright browser runs in GitHub Codespaces. It does **not** use the Chrome extension installed on the separate school Chromebook. The Security Lab therefore records what you manually observe on the teacher-provided ChromeOS device. The Playwright UI test checks NightBrowse itself, not the school's filtering extension.

This project does not disable, bypass, conceal activity from, or change the school's filtering software. Use only websites and test cases your teacher has approved. Do not change Chromebook settings or enable Developer Mode.

## Where to put the files

The website used for the project is **GitHub**: https://github.com

1. Sign in to GitHub and create a **private** repository, for example `nightbrowse-school-project`.
2. Open the repository and choose **Code → Codespaces → Create codespace on main**.
3. When the Codespaces editor opens, upload `nightbrowse-starter.zip` into the repository root using the Explorer's **Upload Files** action (or drag the ZIP into the Explorer).
4. Open the Codespaces terminal and run:

   ```bash
   unzip -q nightbrowse-starter.zip
   cp -a nightbrowse-starter/. .
   rm -rf nightbrowse-starter
   ```

   The project files, including the hidden `.devcontainer` directory, should now be at the repository root. The ZIP may remain in the root; it is ignored by Git only if you remove it, so delete it after extraction:

   ```bash
   rm -f nightbrowse-starter.zip
   ```

5. Rebuild the Codespace so it reads `.devcontainer/devcontainer.json`: open the Command Palette (`Ctrl+Shift+P`) and run **Codespaces: Rebuild Container**. The configured Node.js 22 container installs npm dependencies and Chromium during creation.
6. After the rebuild, open a new terminal. Verify:

   ```bash
   node --version
   npm --version
   ```

   Node should be version 22 or later.

If your school account does not allow you to create private repositories or Codespaces, ask your teacher which GitHub organisation/repository you should use. Do not make the repository public to work around a restriction.

## Configure NightBrowse secrets

In the Codespaces terminal:

```bash
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Copy the first random value into `NIGHTBROWSE_ACCESS_TOKEN` and the second into `SESSION_SECRET` in `.env`. Use different values. Keep `.env private; it is already excluded by `.gitignore`.

Set `SEARXNG_URL` to the base address of the SearXNG instance your teacher has approved, for example `https://search.school.example`. If you do not have an approved SearXNG instance yet, leave it blank; browsing still works, but search shows a configuration message.

Set `NIGHTBROWSE_ALLOWED_HOSTS` to the exact hostnames your teacher has approved for the remote Codespaces browser, separated by commas. The example allows only `example.com` and its subdomains. There are no wildcard entries. Add supporting content hosts only when your teacher approves them. Do not add a blocked school site as a way to get around the Chromebook filter; testing of the school filter is recorded manually in the Security Lab.

The SearXNG administrator must enable JSON search output. NightBrowse calls `/search?q=...&format=json` from the server, not from browser JavaScript.

## Start the app

```bash
npm run check
npm test
npm start
```

The terminal prints a local address. In Codespaces, open the **Ports** tab and open port `3000`. Keep its visibility **Private**. Do not set it to Public because NightBrowse controls a remote browser.

Sign in using the value you put in `NIGHTBROWSE_ACCESS_TOKEN`.

## Run the NightBrowse UI smoke test

Leave `npm start` running. Open a second terminal and run:

```bash
npm run test:ui
```

This launches a separate automated Playwright test browser in Codespaces and verifies that NightBrowse can sign in, create a tab, and open the Security Lab panel. It does not test the teacher's ChromeOS extension.

## Use the Security Lab with the school Chromebook

1. Open NightBrowse from its private Codespaces URL in the teacher-provided ChromeOS device.
2. Open a second Chrome tab on that same device.
3. Visit only a website and category your teacher has explicitly approved for the exercise.
4. Observe the real filtering result in the managed Chrome browser. Do not alter policies, settings, extensions, proxies or certificates.
5. Return to the NightBrowse tab and open **Security Lab**.
6. Enter the website, category, expected policy result, observed result and teacher approval reference.
7. Add a redacted screenshot if useful. The upload accepts PNG, JPEG or WebP files up to 5 MB.
8. Select **Save observation**. Export the report JSON when finished.

The report marks an observation as `match`, `mismatch` or `inconclusive`. This is a comparison of what you entered; it is not a claim that NightBrowse automatically inspected the school's extension.

## Project file map

```text
nightbrowse-starter/
├── .devcontainer/
│   └── devcontainer.json       # Codespaces Node 22 setup and private port 3000
├── .env.example                # Safe environment-variable template
├── .gitignore                  # Excludes secrets and local data
├── .nvmrc                      # Node.js major version
├── README.md                   # This guide
├── package.json                # Dependencies and commands
├── server.js                   # Express, Playwright, WebSocket and API
├── lib/
│   ├── security-lab.js          # Manual observation validation
│   ├── store.js                 # JSON persistence
│   └── url-policy.js            # Public URL checks and address parsing
├── public/
│   ├── app.js                   # Browser interface and interactions
│   ├── index.html               # Application markup
│   └── styles.css               # Application styling
├── tests/
│   ├── ui-smoke.mjs             # Playwright UI test (requires app running)
│   └── unit.test.js             # Unit tests
└── data/
    └── .gitkeep                 # Local database/evidence folder placeholder
```

## Where NightBrowse stores data

- Bookmarks and browsing history: `data/state.json`
- Security Lab screenshots: `data/evidence/`
- Security Lab observations: `data/state.json`

These files are local to the Codespace and are not committed to Git. Back them up securely if your assessment requires keeping evidence. Redact names, email addresses, IP addresses, student IDs and other private information from screenshots before uploading.

## Troubleshooting

**`npm start` says the token or session secret is too short**: configure both values in `.env`; each must be at least 32 characters and must be different.

**Chromium is missing**: run `npx playwright install --with-deps chromium` in the Codespaces terminal.

**Search fails**: check `SEARXNG_URL` and ask the SearXNG administrator whether JSON output is enabled. An instance that disables JSON can return HTTP 403.

**The NightBrowse browser cannot open a local school intranet hostname**: the browser runner has a safety guard that blocks local/private destinations by default. Do not remove the guard. Ask the teacher to approve a safe test method. The Security Lab's manual observation feature does not need the Codespaces browser to reach the school website.

**The forwarded app cannot be reached**: verify that `npm start` is still running and open port 3000 from the Codespaces Ports panel. Do not expose it publicly.

## Known limitations

- This is an educational single-user development scaffold, not a production multi-user browser service.
- The default Express session store is in-memory and resets when the process restarts.
- The screenshot display updates about twice per second; it is not a full remote-desktop video stream.
- Some websites may behave differently because service workers are blocked in this secure default browser context.
- The remote Chromium browser is restricted to the teacher-approved `NIGHTBROWSE_ALLOWED_HOSTS` list and blocks local/private destinations. The URL guard checks HTTP(S) destinations and DNS results, but defence in depth still requires network egress controls. Do not expose this service publicly.
- The Security Lab observations are manually recorded from the real managed browser. They are not direct telemetry from the school's filter.
