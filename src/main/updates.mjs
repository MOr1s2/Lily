const RELEASE_API = 'https://api.github.com/repos/MOr1s2/Lily/releases/latest';
export const LATEST_RELEASE_PAGE = 'https://github.com/MOr1s2/Lily/releases/latest';

function versionParts(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) throw new Error('无法识别发布版本。');
  return match.slice(1).map(Number);
}

export async function checkUpdate(current, fetcher) {
  const response = await fetcher(RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json' },
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  if ([401, 403, 404].includes(response.status)) return { kind: 'browser' };
  if (!response.ok) throw new Error('无法获取 GitHub 最新发布。');
  const release = await response.json();
  const installed = versionParts(current);
  const latest = versionParts(release.tag_name);
  const difference = latest.map((part, index) => part - installed[index]).find(value => value !== 0);
  return difference > 0 ? { kind: 'newer', version: latest.join('.') } : { kind: 'current' };
}
