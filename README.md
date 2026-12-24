# NightBrowse

NightBrowse is a personal browser-interface prototype.

## GitHub Pages preview

The root `index.html` is a static landing page. It accepts a URL or search term and opens it in a new tab (searches use DuckDuckGo).

To publish it:
1. Open the repository's **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Select branch **main** and folder **/(root)**, then save.
4. Wait for GitHub Pages to publish the site.

The address will be:
`https://hellodjshbjhasdguhyashs.github.io/nightbrowse/`

## Important limitation

GitHub Pages cannot run Node.js, Playwright, or Chromium. The remote-browser streaming features (remote tabs, screenshots, remote clicks and typing) need a separate server. This repository's Pages site is only the static frontend preview; it is not yet connected to a remote browser backend.

Do not enter passwords, payment details, or other sensitive information into an experimental remote-browser service. Only deploy and use services in ways permitted by the network or device owner.
