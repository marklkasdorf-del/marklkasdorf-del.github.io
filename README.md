# Mark Kasdorf’s site

Static GitHub Pages site: https://marklkasdorf-del.github.io

## Downloads and counts

The three current Download buttons use DMG assets on this repository’s GitHub Releases. Each app version has its own tag, such as `wave-v1.5.0`, `ltfi-v1.6.0`, or `watchdog-v1.0.0`.

The unlisted [stats page](https://marklkasdorf-del.github.io/stats/) shows totals and version counts from GitHub’s public API. It also shows the LTFI repository’s v1.6.0 DMG count separately. No analytics service, cookies, or visitor tracking is used. Responses are cached in sessionStorage for five minutes; unavailable/rate-limited requests show a retry message, with saved counts labeled when available. The page supports the system light/dark setting and has a noindex directive.

These are asset downloads, not unique people. Bots, testing, and direct GitHub asset downloads count too. Downloads before this change cannot be reconstructed. Sparkle continues to use `/downloads/` through the unchanged signed `/updates/*.xml` feeds, so in-app updates do not increase the release counts. The older `Wave.zip` and `LTFI-1.5.0.dmg` remain untouched and unlinked.

## Future app releases

1. Build and sign the app’s DMG using its existing release process. Prepare the signed feeds and site `/downloads/` using the existing `prepare-site-updates.py` process. Review those outputs before publishing.
2. From this site clone, run `python3 scripts/publish-downloads.py --app wave` (or `ltfi` / `watchdog`) to preview the version, byte size, SHA-256 and destination URL. Omitting `--app` previews all three.
3. When publishing that app’s site download is approved, run the same command with `--publish`. It creates a draft release on **this site repo only**, uploads the exact local DMG, verifies GitHub’s SHA-256 digest and size, then publishes the release and updates the marked Download button. Its tag targets the existing public `origin/main` commit. The helper never builds, signs, edits feeds, commits or pushes. An existing identical asset is reused; a differing asset aborts instead of replacing it and losing its count. Rerunning resumes a draft with no asset or an identical completed upload. An incomplete or mismatched existing asset stops for inspection.
4. Review `git diff`, test the buttons and stats locally, then commit and push the site when approved. A new release does not require changes to the stats page: it discovers all matching app-version tags, including paginated older releases.

The release helper lives in the site repo to keep this publishing job confined to one repo. Run it immediately after the existing feed-preparation step; no changes to the app repos are needed. Keep the signed update URLs on `/downloads/`, never on GitHub Releases. The helper requires one `data-app-download="wave"` (or `ltfi` / `watchdog`) marker before the `href` on each download anchor. It preserves `download`, `data-dl`, and other first-open behavior.

## Local verification

Serve the root with `python3 -m http.server 8000 --bind 127.0.0.1`, then open `127.0.0.1:8000` in a browser and check the root page and `/stats/`.

- `python3 -m unittest discover -s tests -p 'test_*.py'`: publisher safety and idempotency checks; no network writes.
- `node tests/download-counter.cjs`: Playwright UI checks using mocked API responses, including multiple versions, pagination, cache expiry, storage failure and rate limits. Requires Playwright with its Chromium browser installed.
- `node tests/download-counter.cjs --live`: additionally checks the real public API, desktop and 390px layouts, then clicks each app Download at both widths and compares the downloaded bytes with the local DMG. **This adds real GitHub asset downloads to the counters.** Set `COUNTER_SHOTS_DIR` to save screenshots outside the public site tree.

The browser checks start and stop their own local server and browser. Use `NODE_PATH` if Playwright is installed outside this repo. No test opens a downloaded app or uses another machine.
