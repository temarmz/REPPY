import { extractInvitationToken } from './invitation-link.ts';

const key = 'reppy:pending-student-invitation';
const lifetime = 48 * 60 * 60_000;

type Pending = { token: string; expiresAt: number; owner: string; userId?: string };

function read(): Pending | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const value: Pending = JSON.parse(raw);
    const remaining = value?.expiresAt - Date.now();
    if (typeof value?.token === 'string' && extractInvitationToken(value.token) === value.token
        && typeof value.owner === 'string' && typeof value.expiresAt === 'number'
        && remaining > 0 && remaining <= lifetime) return value;
    localStorage.removeItem(key);
  } catch { /* The original invitation URL works without browser storage. */ }
}

async function ownerHash(token: string, email: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token + ':' + email.trim().toLowerCase()));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// One in-progress registration per browser. Never persist an OTP, email or name here.
// Bind the draft to a specific user as soon as the authenticated preview is available.
export async function rememberInvitation(token: string, expiry: string, email: string, userId?: string) {
  if (!email || extractInvitationToken(token) !== token) return;
  try {
    const owner = await ownerHash(token, email);
    const expiresAt = Math.min(Date.parse(expiry), Date.now() + lifetime);
    if (expiresAt > Date.now() && location.hash === '#/invite/' + token) {
      localStorage.setItem(key, JSON.stringify({ token, expiresAt, owner, userId }));
    }
  } catch { /* Best effort in private browsing. */ }
}

export async function pendingInvitation(userId: string, confirmedEmail: string) {
  const value = read();
  if (!value || !userId || !confirmedEmail || (value.userId && value.userId !== userId)) return;
  try {
    const owner = await ownerHash(value.token, confirmedEmail);
    const current = read();
    if (current?.token === value.token && current.owner === owner && (!current.userId || current.userId === userId)) {
      return value.token;
    }
  } catch { /* A link can still be pasted manually. */ }
}

export function forgetInvitation(token: string) {
  try {
    if (read()?.token === token) localStorage.removeItem(key);
  } catch { /* Best effort when storage is disabled. */ }
}
