// Match InvitationToken on iPhone. Only pass the opaque token to the server.
export function extractInvitationToken(value: string): string | null {
  const input = value.trim();
  const tokenPattern = /^[A-Za-z0-9_-]{40,128}$/;
  if (tokenPattern.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.username || url.password || url.port) return null;
    if (url.protocol === 'reppy:' && url.hostname === 'invite' && !url.pathname) {
      const token = url.searchParams.get('token');
      return token && tokenPattern.test(token) ? token : null;
    }
    const base = url.origin + url.pathname;
    if (base !== 'https://reppyapp.ru/' &&
        base !== 'https://temarmz-reppy-fd37.twc1.net/' &&
        base !== 'https://temarmz.github.io/REPPY/' &&
        !(typeof window !== 'undefined' && base === window.location.origin + window.location.pathname)) return null;
    const match = /^#\/invite\/([A-Za-z0-9_-]{40,128})$/.exec(url.hash);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}
