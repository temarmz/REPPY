export const REPPY_WEB_URL = 'https://reppyapp.ru/';
export const LEGACY_WEB_ORIGIN = 'https://temarmz-reppy-fd37.twc1.net';

// Keep demo and development invitations on the same local server, including its port.
export function invitationBaseUrl() {
  if (typeof window !== 'undefined') {
    const { origin, hostname, protocol, pathname } = window.location;
    if ((protocol === 'http:' || protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
      return origin + pathname;
    }
  }
  return REPPY_WEB_URL;
}

export function invitationUrl(token: string) {
  return `${invitationBaseUrl()}#/invite/${encodeURIComponent(token)}`;
}

// Match InvitationToken on iPhone. Only pass the opaque token to the server.
export function extractInvitationToken(value: string): string | null {
  const input = value.trim();
  const tokenPattern = /^[A-Za-z0-9_-]{40,128}$/;
  if (tokenPattern.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.username || url.password) return null;
    if (url.protocol === 'reppy:' && url.hostname === 'invite' && !url.pathname && !url.port) {
      const token = url.searchParams.get('token');
      return token && tokenPattern.test(token) ? token : null;
    }
    const base = url.origin + url.pathname;
    // Already issued invitations remain valid, including the old Pages subdirectory.
    if (base !== REPPY_WEB_URL && base !== LEGACY_WEB_ORIGIN + '/' &&
        base !== 'https://temarmz.github.io/REPPY/' && base !== invitationBaseUrl()) return null;
    const match = /^#\/invite\/([A-Za-z0-9_-]{40,128})$/.exec(url.hash);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}
