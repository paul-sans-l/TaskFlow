// Social sign-in with GitHub and Google (OAuth 2.0 authorization-code flow).
import crypto from 'node:crypto';
import { config, oauthEnabled } from '../config.js';

// state -> { provider, remember, linkUserId, expires }. In-memory: pending logins are short-lived.
const pending = new Map();

export const providerNames = ['github', 'google'];
export const redirectUri = provider => `${config.baseUrl}/api/auth/oauth/${provider}/callback`;

export function startOAuth(provider, { remember, linkUserId }) {
  if (!providerNames.includes(provider) || !oauthEnabled(provider)) return null;
  const state = crypto.randomBytes(24).toString('base64url');
  pending.set(state, { provider, remember, linkUserId, expires: Date.now() + 10 * 60 * 1000 });
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);

  const { clientId } = config.oauth[provider];
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(provider), state });
  if (provider === 'github') {
    params.set('scope', 'read:user user:email');
    return `https://github.com/login/oauth/authorize?${params}`;
  }
  params.set('response_type', 'code');
  params.set('scope', 'openid email profile');
  params.set('prompt', 'select_account');
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export function consumeState(state, provider) {
  const entry = pending.get(state);
  pending.delete(state);
  if (!entry || entry.provider !== provider || entry.expires < Date.now()) return null;
  return entry;
}

async function json(res, label) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${label} responded ${res.status}`);
  return body;
}

// Returns { id, name, email, emailVerified } for the account that authorized the app.
export async function fetchProfile(provider, code) {
  const { clientId, clientSecret } = config.oauth[provider];
  const timeout = AbortSignal.timeout(10000);

  if (provider === 'github') {
    const tok = await json(await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri(provider) }),
      signal: timeout,
    }), 'GitHub token');
    if (!tok.access_token) throw new Error('GitHub did not return an access token');
    const headers = { Authorization: `Bearer ${tok.access_token}`, 'User-Agent': 'TaskFlow', Accept: 'application/vnd.github+json' };
    const user = await json(await fetch('https://api.github.com/user', { headers, signal: timeout }), 'GitHub user');
    const emails = await json(await fetch('https://api.github.com/user/emails', { headers, signal: timeout }), 'GitHub emails')
      .catch(() => []);
    const primary = emails.find(e => e.primary && e.verified) || emails.find(e => e.verified);
    return { id: String(user.id), name: user.name || user.login, email: primary?.email ?? null, emailVerified: Boolean(primary) };
  }

  if (provider === 'google') {
    const tok = await json(await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: redirectUri(provider), grant_type: 'authorization_code',
      }),
      signal: timeout,
    }), 'Google token');
    if (!tok.access_token) throw new Error('Google did not return an access token');
    const info = await json(await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tok.access_token}` },
      signal: timeout,
    }), 'Google userinfo');
    return { id: String(info.sub), name: info.name || info.email, email: info.email ?? null, emailVerified: info.email_verified === true };
  }
  throw new Error('Unknown provider');
}
