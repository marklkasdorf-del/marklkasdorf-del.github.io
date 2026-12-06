'use strict';
(() => {
  const owner = 'marklkasdorf-del';
  const siteRepo = `${owner}.github.io`;
  const ttl = 5 * 60 * 1000;
  const format = new Intl.NumberFormat();
  const apps = [{slug: 'wave', name: 'Wave'}, {slug: 'ltfi', name: 'LTFI'}, {slug: 'watchdog', name: 'Watchdog'}];
  const status = document.querySelector('#status');
  const refresh = document.querySelector('#refresh');
  const retry = 'Counts unavailable. Please try again in a bit.';

  async function getReleases(repo) {
    const key = `download-counts:v1:${owner}/${repo}`;
    let cached;
    try {
      const value = JSON.parse(sessionStorage.getItem(key));
      if (value && Array.isArray(value.releases) && Number.isFinite(value.at)) cached = value;
    } catch (_) { /* Counts still load when storage is unavailable. */ }
    if (cached && Date.now() >= cached.at && Date.now() - cached.at < ttl) return {...cached, saved: true};
    try {
      const releases = [];
      // Fetch every page so old versions keep contributing to app totals.
      for (let page = 1; ; page++) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        let batch;
        try {
          const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=100&page=${page}`, {
            headers: {Accept: 'application/vnd.github+json'}, signal: controller.signal
          });
          if (!response.ok) throw new Error(`GitHub ${response.status}`);
          batch = await response.json();
          if (!Array.isArray(batch)) throw new Error('Invalid release list');
        } finally { clearTimeout(timeout); }
        releases.push(...batch.filter(r => r && !r.draft));
        if (batch.length < 100) break;
      }
      const value = {at: Date.now(), releases};
      try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* No tracking or cookies. */ }
      return {...value, saved: false};
    } catch (_) {
      if (cached) return {...cached, stale: true};
      throw new Error(retry);
    }
  }

  function assets(release) { return Array.isArray(release.assets) ? release.assets : []; }
  function count(asset) { return Number.isSafeInteger(asset.download_count) && asset.download_count >= 0 ? asset.download_count : null; }
  function versions(releases, app) {
    return releases.flatMap(release => {
      const prefix = `${app.slug}-v`;
      if (typeof release.tag_name !== 'string' || !release.tag_name.startsWith(prefix)) return [];
      const version = release.tag_name.slice(prefix.length);
      if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) return [];
      const asset = assets(release).find(a => a.name === `${app.name}-${version}.dmg` && a.state === 'uploaded');
      if (!asset || count(asset) === null) return [];
      return [{version, tag: release.tag_name, count: count(asset)}];
    }).sort((a, b) => b.version.localeCompare(a.version, undefined, {numeric: true}));
  }

  function renderApps(result) {
    for (const app of apps) {
      const card = document.querySelector(`[data-app="${app.slug}"]`);
      const rows = versions(result.releases, app);
      card.querySelector('.total').textContent = format.format(rows.reduce((sum, row) => sum + row.count, 0));
      const list = card.querySelector('.versions');
      list.replaceChildren();
      for (const row of rows) {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.href = `https://github.com/${owner}/${siteRepo}/releases/tag/${encodeURIComponent(row.tag)}`;
        link.textContent = `v${row.version}`;
        const value = document.createElement('span');
        value.textContent = format.format(row.count);
        li.append(link, value); list.append(li);
      }
      if (!rows.length) {
        const li = document.createElement('li'); li.className = 'empty';
        li.textContent = 'No published DMG versions yet.'; list.append(li);
      }
    }
    const time = new Date(result.at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
    status.textContent = result.stale ? `Saved counts from ${time}. Please try again in a bit.` : `${result.saved ? 'Cached' : 'Updated'} at ${time}.`;
  }

  async function load() {
    refresh.disabled = true;
    await Promise.all([
      getReleases(siteRepo).then(renderApps).catch(() => { status.textContent = retry; }),
      getReleases('ltfi').then(result => {
        const release = result.releases.find(r => r.tag_name === 'v1.6.0');
        const asset = release && assets(release).find(a => a.name === 'LTFI-1.6.0.dmg' && a.state === 'uploaded');
        document.querySelector('#ltfi-repo-count').textContent = asset && count(asset) !== null ? format.format(count(asset)) : '—';
        document.querySelector('#ltfi-repo-status').textContent = result.stale ? 'Saved count. Please try again in a bit.' : (!asset ? 'Release asset unavailable.' : '');
      }).catch(() => { document.querySelector('#ltfi-repo-status').textContent = retry; })
    ]);
    refresh.disabled = false;
  }
  refresh.addEventListener('click', load);
  load();
})();
