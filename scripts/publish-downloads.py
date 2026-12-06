#!/usr/bin/env python3
"""Publish existing signed site DMGs, then update only their download buttons.
Dry-run by default. Never signs, rebuilds, edits feeds, commits, or pushes.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess
import xml.etree.ElementTree as ET

SITE = Path(__file__).resolve().parents[1]
REPO = 'marklkasdorf-del/marklkasdorf-del.github.io'
APPS = {'wave': 'Wave', 'ltfi': 'LTFI', 'watchdog': 'Watchdog'}


def gh(*args):
    return subprocess.run(['gh', *args], cwd=SITE, text=True, capture_output=True)


def checked(*args):
    result = gh(*args)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or 'GitHub command failed')
    return result.stdout


def plan(slug, html):
    name = APPS[slug]
    feed = ET.fromstring((SITE / 'updates' / f'{slug}.xml').read_bytes())
    item = feed.find('./channel/item')
    version = item.findtext('{http://www.andymatuschak.org/xml-namespaces/sparkle}shortVersionString')
    if not version or not re.fullmatch(r'\d+\.\d+\.\d+(?:[-+][\w.-]+)?', version):
        raise ValueError(f'Invalid {name} feed version')
    filename = f'{name}-{version}.dmg'
    source = SITE / 'downloads' / filename
    enclosure = item.find('enclosure')
    if enclosure is None or enclosure.get('url') != f'https://marklkasdorf-del.github.io/downloads/{filename}':
        raise ValueError(f'{name} feed does not point at the expected local DMG')
    if int(enclosure.get('length', '-1')) != source.stat().st_size:
        raise ValueError(f'{name} feed size differs from the DMG')
    pattern = rf'(<a\b[^>]*\bdata-app-download="{slug}"[^>]*\bhref=")([^"]+)(")'
    if len(re.findall(pattern, html)) != 1:
        raise ValueError(f'Expected one marked {name} download button')
    tag = f'{slug}-v{version}'
    return {'app': name, 'slug': slug, 'version': version, 'tag': tag, 'filename': filename,
            'bytes': source.stat().st_size, 'sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'url': f'https://github.com/{REPO}/releases/download/{tag}/{filename}', 'pattern': pattern}


def verify_asset(release, item):
    asset = next((a for a in release.get('assets', []) if a['name'] == item['filename']), None)
    if asset is None:
        return False
    if asset.get('state') != 'uploaded' or asset.get('size') != item['bytes'] or asset.get('digest') != 'sha256:' + item['sha256']:
        raise ValueError(f"Existing {item['filename']} differs or has no verifiable SHA-256; refusing to overwrite it or reset counts")
    if not release.get('draft') and asset.get('browser_download_url') != item['url']:
        raise ValueError('Unexpected release asset URL')
    return True


def publish(item, target):
    # Draft releases do not necessarily have a resolvable Git tag yet. The CLI
    # finds them by listing releases; then the REST ID endpoint works for both.
    result = gh('release', 'view', item['tag'], '--repo', REPO, '--json', 'databaseId')
    if result.returncode:
        if result.stderr.strip() != 'release not found' and 'HTTP 404' not in result.stderr:
            raise RuntimeError(result.stderr.strip())
        checked('release', 'create', item['tag'], '--repo', REPO, '--draft', '--target', target,
                '--title', f"{item['app']} {item['version']}", '--notes',
                'Public Mac download. The DMG is identical to the signed website update download.')
        database_id = json.loads(checked('release', 'view', item['tag'], '--repo', REPO, '--json', 'databaseId'))['databaseId']
    else:
        database_id = json.loads(result.stdout)['databaseId']
    endpoint = f'repos/{REPO}/releases/{int(database_id)}'
    release = json.loads(checked('api', endpoint))
    if not verify_asset(release, item):
        checked('release', 'upload', item['tag'], str(SITE / 'downloads' / item['filename']), '--repo', REPO)
        release = json.loads(checked('api', endpoint))
        if not verify_asset(release, item):
            raise ValueError('Uploaded asset not found')
    if release.get('draft'):
        checked('release', 'edit', item['tag'], '--repo', REPO, '--draft=false', '--latest=false')
        release = json.loads(checked('api', endpoint))
        if release.get('draft') or not verify_asset(release, item):
            raise ValueError('Published asset URL not yet verified; rerun before changing the button')
    return item['url']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', choices=APPS, action='append', help='Default: all three apps')
    parser.add_argument('--publish', action='store_true', help='Create site-repo releases/upload DMGs and update buttons')
    args = parser.parse_args()
    index = SITE / 'index.html'
    html = index.read_text()
    original = html
    items = [plan(slug, html) for slug in dict.fromkeys(args.app or APPS)]
    print(json.dumps([{k: v for k, v in item.items() if k != 'pattern'} for item in items], indent=2))
    if not args.publish:
        print('Dry run. Pass --publish only when publishing these site downloads is approved.')
        return
    # Only site-repo commits already public can become release targets.
    target = subprocess.check_output(['git', 'rev-parse', 'origin/main'], cwd=SITE, text=True).strip()
    for item in items:
        url = publish(item, target)
        html, changes = re.subn(item['pattern'], lambda m: m[1] + url + m[3], html)
        assert changes == 1
    # Do not overwrite a concurrent site edit, and do not expose half-updated HTML.
    if index.read_text() != original:
        raise RuntimeError('index.html changed while publishing; rerun to update its buttons safely')
    if html != original:
        temporary = SITE / '.index.downloads.tmp'
        temporary.write_text(html)
        temporary.replace(index)
    print('Release assets verified; download buttons updated. Review, test, commit and push the site separately.')


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, OSError, ET.ParseError) as error:
        raise SystemExit(str(error))
