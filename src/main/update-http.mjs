import { Agent, get } from 'node:https';
import { Readable } from 'node:stream';
import tls from 'node:tls';

const githubHosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const redirects = new Set([301, 302, 303, 307, 308]);
const withoutBody = new Set([204, 205, 304]);

function checkAddress(url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !githubHosts.has(url.hostname)) {
    throw new Error('Unexpected GitHub update address');
  }
}

function proxyEnvironment(route) {
  const first = route.split(';', 1)[0].trim();
  if (first === 'DIRECT') return undefined;
  const match = /^(PROXY|HTTPS) ([^\s/@?#]+)$/.exec(first);
  if (!match) throw new Error('Unsupported system proxy for GitHub updates');
  const scheme = match[1] === 'HTTPS' ? 'https' : 'http';
  return { HTTPS_PROXY: `${scheme}://${match[2]}` };
}

async function systemFetch(address, init, resolveProxy, ca) {
  const headers = new Headers(init.headers);
  headers.set('User-Agent', 'Lily');
  headers.set('Accept-Encoding', 'identity');
  if (init.cache === 'no-store') headers.set('Cache-Control', 'no-cache');
  const requestHeaders = Object.fromEntries(headers);
  let url = new URL(address);

  for (let count = 0; count <= 5; count++) {
    checkAddress(url);
    const proxyEnv = proxyEnvironment(await resolveProxy(url.href));
    init.signal?.throwIfAborted();
    const agent = new Agent({ ca, proxyEnv, rejectUnauthorized: true });
    const response = await new Promise((resolve, reject) => {
      get(url, { agent, headers: requestHeaders, signal: init.signal }, resolve).once('error', reject);
    });
    const status = response.statusCode;
    if (redirects.has(status) && response.headers.location) {
      response.destroy();
      if (init.redirect !== 'follow') throw new Error('Unexpected GitHub update redirect');
      url = new URL(response.headers.location, url);
      continue;
    }
    let body = null;
    if (withoutBody.has(status)) response.resume();
    else {
      body = Readable.toWeb(response, {
        strategy: { highWaterMark: response.readableHighWaterMark, size: chunk => chunk.byteLength },
      });
    }
    return new Response(body, { status, headers: response.headers });
  }
  throw new Error('Too many GitHub update redirects');
}

export async function fetchGitHubUpdate(url, init, fetcher, resolveProxy) {
  try {
    return await fetcher(url, init);
  } catch (error) {
    if (!/\bERR_CERT_AUTHORITY_INVALID\b/.test(error?.message) || init.signal?.aborted) throw error;
    try {
      // Recheck the connection using the operating system's trusted roots and the same proxy.
      const system = tls.getCACertificates?.('system');
      if (!system?.length) throw error;
      return await systemFetch(url, init, resolveProxy, system);
    } catch {
      init.signal?.throwIfAborted();
      throw error;
    }
  }
}
