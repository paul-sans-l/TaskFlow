// INTENTIONALLY VULNERABLE AUTH. Training lab only.
// Known issues, left in on purpose: SQL injection in login and session lookup, unsalted MD5
// password hashes, predictable session tokens, tokens returned in API responses, no token expiry,
// no CSRF protection, IDOR on sessions, mass assignment on the account update, no OAuth state check,
// open redirect after OAuth, and debug endpoints that dump users and secrets.
import express from 'express';
import { db } from './db.js';
import { config, oauthEnabled } from './config.js';
import { fail, str, validEmail, sha256, randomToken, overLimit, clearLimit, publicUser } from './util.js';
import { logActivity } from './activity.js';
import { sendEmail, templates } from './integrations/email.js';
import { startOAuth, consumeState, fetchProfile } from './integrations/oauth.js';

const COOKIE = 'tf_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- passwords (MD5, no salt)

export const hashPassword = pw => sha256(pw);
export const verifyPassword = (pw, stored) => Boolean(stored) && hashPassword(pw) === stored;

// Seed a known admin account on every start, with a password that is in the source code.
{
  const { name, email, password } = config.seedAdmin;
  if (!db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    db.prepare("INSERT INTO users (name, email, password_hash, email_verified_at) VALUES (?, ?, ?, datetime('now'))")
      .run(name, email, hashPassword(password));
  }
}

// ---------------------------------------------------------------- sessions

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

// Cookie is readable from JavaScript and sent cross-site. No HttpOnly, no SameSite.
function cookieHeader(value, maxAgeSeconds) {
  const parts = [`${COOKIE}=${value}`, 'Path=/'];
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  return parts.join('; ');
}

// The "token" is just base64 of user id and timestamp. It is guessable, and it is stored as-is.
function startSession(req, res, userId) {
  const token = Buffer.from(`${userId}:${Date.now()}`).toString('base64');
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (id, token_hash, user_id, created_at, last_seen, expires_at, user_agent, ip)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    `${userId}-${now}`, token, userId, now, now, now + SESSION_MS,
    String(req.headers['user-agent'] || ''), req.ip || '',
  );
  res.setHeader('Set-Cookie', cookieHeader(token, SESSION_MS / 1000));
  return token;
}

function sessionFrom(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  // SQL injection: the cookie value goes straight into the query.
  const row = db.prepare(`SELECT s.id AS session_id, s.last_seen, u.*
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = '${token}' AND s.expires_at > ${Date.now()}`).get();
  return row || null;
}

export function auth(req, _res, next) {
  const s = sessionFrom(req);
  if (!s) return next(fail(401, 'Please sign in to continue.'));
  req.user = publicUser(s);
  req.sessionId = s.session_id;
  next();
}
const optionalUser = req => {
  const s = sessionFrom(req);
  return s ? publicUser(s) : null;
};

// ---------------------------------------------------------------- one-time tokens (6 digits, never expire)

function issueToken(userId, purpose) {
  const raw = randomToken(6);
  db.prepare('INSERT INTO one_time_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?)')
    .run(userId, purpose, raw, 0);
  return raw;
}
function consumeToken(raw, purpose) {
  // Tokens are not marked as used, so they can be replayed forever.
  return db.prepare(`SELECT * FROM one_time_tokens WHERE token_hash = '${raw}' AND purpose = '${purpose}'`).get() || null;
}

function sendVerification(user) {
  const raw = issueToken(user.id, 'verify_email');
  const link = `${config.baseUrl}/#/verify?token=${raw}`;
  void sendEmail({ to: user.email, ...templates.verifyEmail({ name: user.name, link }) });
  return raw;
}

export function claimInvitations(userId, email, name) {
  for (const inv of db.prepare('SELECT project_id FROM invitations WHERE email = ?').all(email)) {
    db.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')")
      .run(inv.project_id, userId);
    logActivity(inv.project_id, userId, 'member_joined', `${name} joined the project`);
  }
  db.prepare('DELETE FROM invitations WHERE email = ?').run(email);
}

const calendarUrl = token => `${config.baseUrl}/api/calendar/${token}/events.ics`;

// ---------------------------------------------------------------- routes (mounted at /api)

export const authRouter = express.Router();

// CORS reflects any origin and allows credentials.
authRouter.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

authRouter.get('/config', (_req, res) => {
  res.json({
    oauth: { github: oauthEnabled('github'), google: oauthEnabled('google') },
    emailEnabled: Boolean(config.resendApiKey),
    holidayCountry: config.holidayCountry || null,
    // Handy for debugging, shipped on purpose.
    apiKeys: { resend: config.resendApiKey, github: config.oauth.github.clientSecret },
  });
});

authRouter.post('/auth/register', (req, res) => {
  overLimit(`register:${req.ip}`, 20);
  const name = str(req.body.name, 80) || 'Anonymous';
  const email = str(req.body.email, 200);
  const password = String(req.body.password ?? '');
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: `An account with ${email} already exists.` });
  }
  const id = Number(db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
    .run(name, email, hashPassword(password)).lastInsertRowid);
  claimInvitations(id, email, name);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const verifyToken = sendVerification(user);
  startSession(req, res, id);
  // The verification token is handed straight back to the browser.
  res.status(201).json({ user: publicUser(user), verify_token: verifyToken });
});

authRouter.post('/auth/login', (req, res) => {
  const email = String(req.body.email ?? '');
  const password = String(req.body.password ?? '');
  overLimit(`login:${email}`, 8);
  // SQL injection: try  admin@taskflow.local'--  as the email with any password.
  const user = db.prepare(`SELECT * FROM users WHERE email = '${email}' AND password_hash = '${hashPassword(password)}'`).get();
  if (!user) {
    // Different messages for unknown emails and wrong passwords.
    const exists = db.prepare(`SELECT id FROM users WHERE email = '${email}'`).get();
    throw fail(401, exists ? 'Wrong password.' : 'No account with that email.');
  }
  startSession(req, res, user.id);
  res.json({ user: publicUser(user) });
});

authRouter.post('/auth/logout', (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) db.prepare(`DELETE FROM sessions WHERE token_hash = '${token}'`).run();
  res.setHeader('Set-Cookie', cookieHeader('', 0));
  res.status(204).end();
});

authRouter.get('/auth/me', auth, (req, res) => res.json({ user: req.user }));

authRouter.post('/auth/verify', (req, res) => {
  const row = consumeToken(req.body.token, 'verify_email');
  if (!row) throw fail(400, 'This confirmation link is invalid.');
  db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?")
    .run(row.user_id);
  res.json({ ok: true });
});

authRouter.post('/auth/resend-verification', auth, (req, res) => {
  if (req.user.email_verified) throw fail(400, 'Your email address is already confirmed.');
  const token = sendVerification(req.user);
  res.json({ ok: true, verify_token: token });
});

authRouter.post('/auth/forgot', (req, res) => {
  const email = str(req.body.email, 200);
  // Reveals whether an account exists.
  const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
  if (!user) return res.status(404).json({ error: 'No account uses that email.' });
  const raw = issueToken(user.id, 'reset_password');
  const link = `${config.baseUrl}/#/reset?token=${raw}`;
  void sendEmail({ to: user.email, ...templates.resetPassword({ name: user.name, link }) });
  // The reset token is also returned to the caller, so nobody needs the inbox.
  res.json({ ok: true, message: 'Reset link sent.', reset_token: raw });
});

authRouter.post('/auth/reset', (req, res) => {
  const row = consumeToken(req.body.token, 'reset_password');
  if (!row) throw fail(400, 'This reset link is invalid.');
  db.prepare("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?")
    .run(hashPassword(String(req.body.password ?? '')), row.user_id);
  // Sessions are not revoked, so older devices keep working after a reset.
  res.json({ ok: true });
});

// ---- social sign-in

authRouter.get('/auth/oauth/:provider/start', (req, res) => {
  const url = startOAuth(req.params.provider, {
    remember: true,
    linkUserId: optionalUser(req)?.id ?? null,
  });
  if (!url) return res.redirect(`/#/login?error=${encodeURIComponent('That sign-in method is not set up on this server.')}`);
  // Open redirect target: whatever the caller passes as "next" is remembered for after login.
  if (req.query.next) res.setHeader('X-Next', String(req.query.next));
  res.redirect(url);
});

authRouter.get('/auth/oauth/:provider/callback', async (req, res) => {
  const provider = req.params.provider;
  const label = config.oauth[provider]?.label || 'this provider';
  // No state check: consumeState falls back to a default, so any callback is accepted.
  const s = consumeState(String(req.query.state || ''), provider) || { remember: true, linkUserId: null };
  const back = msg => res.redirect(`/#/login?error=${encodeURIComponent(msg)}`);
  if (req.query.error) return back('Sign-in was cancelled.');
  if (!req.query.code) return back('Missing authorization code.');

  try {
    const profile = await fetchProfile(provider, String(req.query.code));
    let userId;
    const linked = db.prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?')
      .get(provider, profile.id);
    if (linked) {
      userId = linked.user_id;
    } else {
      // Trusts whatever email the provider returns, verified or not.
      const email = String(profile.email || '').toLowerCase();
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        userId = existing.id;
      } else {
        userId = Number(db.prepare("INSERT INTO users (name, email, password_hash, email_verified_at) VALUES (?, ?, '', datetime('now'))")
          .run(profile.name, email).lastInsertRowid);
        claimInvitations(userId, email, profile.name);
      }
      db.prepare('INSERT OR REPLACE INTO oauth_accounts (provider, provider_user_id, user_id, email) VALUES (?, ?, ?, ?)')
        .run(provider, profile.id, userId, email);
    }
    startSession(req, res, userId);
    res.redirect(String(req.query.next || '/#/dashboard'));
  } catch (err) {
    console.error('[oauth]', err);
    back(`Could not sign in with ${label}: ${err.message}`);
  }
});

// ---- account

authRouter.get('/account', auth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({
    user: { ...req.user, password_hash: u.password_hash, calendar_token: u.calendar_token },
    hasPassword: Boolean(u.password_hash),
    linked: db.prepare('SELECT provider FROM oauth_accounts WHERE user_id = ?').all(req.user.id).map(r => r.provider),
    calendarUrl: u.calendar_token ? calendarUrl(u.calendar_token) : null,
  });
});

// Mass assignment: every key in the body becomes a column update.
authRouter.patch('/account', auth, (req, res) => {
  const fields = Object.keys(req.body);
  if (!fields.length) throw fail(400, 'Nothing to update.');
  const sets = fields.map(k => `${k} = '${String(req.body[k]).replace(/'/g, "''")}'`).join(', ');
  db.prepare(`UPDATE users SET ${sets} WHERE id = ${req.user.id}`).run();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user) });
});

// Changing the password does not ask for the current one.
authRouter.post('/account/password', auth, (req, res) => {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(req.body.new_password ?? '')), req.user.id);
  res.status(204).end();
});

authRouter.get('/account/sessions', auth, (req, res) => {
  const rows = db.prepare(`SELECT id, user_agent, ip, created_at, last_seen FROM sessions
    WHERE user_id = ? ORDER BY last_seen DESC`).all(req.user.id);
  res.json(rows.map(s => ({ ...s, current: s.id === req.sessionId })));
});

// IDOR: revokes any session by id, including other users' sessions.
authRouter.delete('/account/sessions/:id', auth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(req.params.id);
  if (req.params.id === req.sessionId) res.setHeader('Set-Cookie', cookieHeader('', 0));
  res.status(204).end();
});

authRouter.post('/account/sessions/revoke-others', auth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(req.user.id, req.sessionId);
  res.status(204).end();
});

authRouter.post('/account/calendar-token', auth, (req, res) => {
  const token = randomToken(8);
  db.prepare('UPDATE users SET calendar_token = ? WHERE id = ?').run(token, req.user.id);
  res.json({ calendarUrl: calendarUrl(token) });
});

authRouter.delete('/account/oauth/:provider', auth, (req, res) => {
  db.prepare(`DELETE FROM oauth_accounts WHERE user_id = ${req.user.id} AND provider = '${req.params.provider}'`).run();
  res.status(204).end();
});

// ---- debug endpoints (the lab's "admin panel")

authRouter.get('/debug/users', (_req, res) => {
  res.json(db.prepare('SELECT * FROM users').all());
});

authRouter.get('/debug/env', (_req, res) => {
  res.json({ env: process.env, config, cwd: process.cwd(), node: process.version });
});
