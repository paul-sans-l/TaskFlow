// TaskFlow single-page frontend (vanilla JS, no build step)

const STATUSES = [
  ['todo', 'To Do'],
  ['in_progress', 'In Progress'],
  ['review', 'Under Review'],
  ['completed', 'Completed'],
];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const PRIORITIES = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['urgent', 'Urgent'],
];
const PRIORITY_LABEL = Object.fromEntries(PRIORITIES);
const AUTH_PAGES = ['login', 'register', 'forgot', 'reset'];

const app = document.getElementById('app');
const state = { user: null, routeToken: 0, config: { oauth: {}, emailEnabled: false, holidayCountry: null } };

// ---------------------------------------------------------------- utilities

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = name => (name || '?').split(' ').filter(Boolean).map(s => s[0]).join('').slice(0, 2).toUpperCase();

function todayYMD() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function daysUntil(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
}
function fmtDate(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function timeAgo(ts) {
  const date = new Date(String(ts).replace(' ', 'T') + 'Z');
  const s = Math.round((Date.now() - date.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
function describeUA(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
}
function dateBadge(ymd, completed = false) {
  if (!ymd) return '';
  if (completed) return `<span class="date-pill">${fmtDate(ymd)}</span>`;
  const diff = daysUntil(ymd);
  const cls = diff < 0 ? 'overdue' : diff <= 7 ? 'soon' : '';
  const label = diff < 0 ? `Overdue by ${-diff}d` : diff === 0 ? 'Due today' : fmtDate(ymd);
  return `<span class="date-pill ${cls}">${label}</span>`;
}
function passwordHint(pw) {
  if (!pw) return '';
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  const labels = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];
  return `<span class="pw-meter pw-${Math.min(score, 4)}"><i style="width:${(score / 4) * 100}%"></i></span><small class="muted">${labels[Math.min(score, 4)]}</small>`;
}

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.remove(), 3800);
}

function openModal(render) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const close = () => backdrop.remove();
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);
  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.append(modal);
  render(modal, close);
  return { modal, close };
}

// ---------------------------------------------------------------- routing

window.addEventListener('hashchange', route);

async function boot() {
  state.config = await api('GET', '/api/config').catch(() => state.config);
  try {
    const { user } = await api('GET', '/api/auth/me');
    state.user = user;
  } catch {
    state.user = null;
  }
  route();
}

async function route() {
  const token = ++state.routeToken;
  const [rawPath, query = ''] = (location.hash.replace(/^#/, '') || '/').split('?');
  const params = new URLSearchParams(query);
  const parts = rawPath.split('/').filter(Boolean);
  const page = parts[0] || '';

  // Verification links work whether or not you are signed in.
  if (page === 'verify') return renderVerify(params.get('token'), token);

  if (!state.user) {
    return renderAuth(AUTH_PAGES.includes(page) ? page : 'login', params);
  }
  if (!page || AUTH_PAGES.includes(page)) {
    location.hash = '#/dashboard';
    return;
  }

  if (page === 'account') {
    const main = shell('account');
    return renderAccount(main, params, token);
  }
  if (page === 'projects' && parts[1]) {
    const main = shell('projects');
    return renderProject(main, parts[1], token);
  }
  if (page === 'projects') {
    const main = shell('projects');
    return renderProjects(main, token);
  }
  const main = shell('dashboard');
  return renderDashboard(main, token);
}

// ---------------------------------------------------------------- auth screens

function socialButtons(remember) {
  const providers = ['github', 'google'].filter(p => state.config.oauth?.[p]);
  if (!providers.length) return '';
  const label = { github: 'Continue with GitHub', google: 'Continue with Google' };
  return `
    <div class="divider"><span>or</span></div>
    <div class="social">
      ${providers.map(p => `<button type="button" class="btn social-btn" data-oauth="${p}">${label[p]}</button>`).join('')}
    </div>`;
}
function wireSocial(root) {
  root.querySelectorAll('[data-oauth]').forEach(btn => btn.addEventListener('click', () => {
    const remember = root.querySelector('#rememberMe')?.checked !== false ? 1 : 0;
    location.href = `/api/auth/oauth/${btn.dataset.oauth}/start?remember=${remember}`;
  }));
}

function authShell(innerHtml) {
  app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-hero">
        <div class="brand big"><span class="logo">✓</span> TaskFlow</div>
        <h1>Plan your projects. Get work done together.</h1>
        <p>Organize personal projects, assign tasks, track progress and collaborate with your team in one clean workspace.</p>
        <ul>
          <li>Kanban boards with drag and drop</li>
          <li>Deadlines, priorities and progress tracking</li>
          <li>Comments, file attachments and a full activity history</li>
          <li>Slack and Teams notifications, calendar sync</li>
        </ul>
      </div>
      <div class="auth-card">${innerHtml}</div>
    </div>`;
  return app.querySelector('.auth-card');
}

function renderAuth(mode, params) {
  const errorParam = params.get('error');
  const errorBanner = errorParam ? `<div class="notice danger">${esc(errorParam)}</div>` : '';

  if (mode === 'login') {
    const card = authShell(`
      <h2>Welcome back</h2>
      <p class="muted">Sign in to open your dashboard.</p>
      ${errorBanner}
      <form id="authForm" class="form">
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
        <div class="row-between">
          <label class="check"><input type="checkbox" id="rememberMe" checked> Keep me signed in</label>
          <a href="#/forgot" class="small">Forgot password?</a>
        </div>
        <div class="error" id="authError"></div>
        <button class="btn primary block" type="submit" id="authSubmit">Sign in</button>
      </form>
      ${socialButtons()}
      <p class="muted center" style="margin-top:14px">New to TaskFlow? <a href="#/register">Create an account</a></p>`);
    wireSocial(card);
    card.querySelector('#authForm').addEventListener('submit', async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      data.remember = card.querySelector('#rememberMe').checked;
      await submitAuth(card, '#authSubmit', '#authError', () => api('POST', '/api/auth/login', data), 'Signing in…', 'Sign in');
    });
    return;
  }

  if (mode === 'register') {
    const card = authShell(`
      <h2>Create your account</h2>
      <p class="muted">Start organizing your work in seconds.</p>
      ${errorBanner}
      <form id="authForm" class="form">
        <label>Full name<input name="name" type="text" required maxlength="80" autocomplete="name"></label>
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <label>Password
          <input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="At least 8 characters">
          <div class="pw-row" id="pwHint"></div>
        </label>
        <label class="check"><input type="checkbox" id="rememberMe" checked> Keep me signed in</label>
        <div class="error" id="authError"></div>
        <button class="btn primary block" type="submit" id="authSubmit">Create account</button>
        <p class="muted small center">We will email you a link to confirm your address.</p>
      </form>
      ${socialButtons()}
      <p class="muted center" style="margin-top:14px">Already have an account? <a href="#/login">Sign in</a></p>`);
    wireSocial(card);
    const pw = card.querySelector('input[name=password]');
    pw.addEventListener('input', () => { card.querySelector('#pwHint').innerHTML = passwordHint(pw.value); });
    card.querySelector('#authForm').addEventListener('submit', async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      data.remember = card.querySelector('#rememberMe').checked;
      await submitAuth(card, '#authSubmit', '#authError', () => api('POST', '/api/auth/register', data), 'Creating account…', 'Create account');
    });
    return;
  }

  if (mode === 'forgot') {
    const card = authShell(`
      <h2>Reset your password</h2>
      <p class="muted">Enter the email you use for TaskFlow and we'll send a reset link.</p>
      <form id="authForm" class="form">
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <div class="error" id="authError"></div>
        <button class="btn primary block" type="submit" id="authSubmit">Send reset link</button>
      </form>
      <p class="muted center" style="margin-top:14px"><a href="#/login">Back to sign in</a></p>`);
    card.querySelector('#authForm').addEventListener('submit', async e => {
      e.preventDefault();
      const email = new FormData(e.target).get('email');
      try {
        const r = await api('POST', '/api/auth/forgot', { email });
        card.querySelector('#authForm').outerHTML = `<div class="notice success">${esc(r.message)}</div>`;
      } catch (err) {
        card.querySelector('#authError').textContent = err.message;
      }
    });
    return;
  }

  if (mode === 'reset') {
    const token = params.get('token');
    if (!token) {
      authShell(`<h2>Link incomplete</h2><div class="notice danger">This reset link is missing its code. Request a new one.</div>
        <p class="center" style="margin-top:14px"><a href="#/forgot">Request a new link</a></p>`);
      return;
    }
    const card = authShell(`
      <h2>Choose a new password</h2>
      <p class="muted">This will also sign you out on all other devices.</p>
      <form id="authForm" class="form">
        <label>New password
          <input name="password" type="password" required minlength="8" autocomplete="new-password">
          <div class="pw-row" id="pwHint"></div>
        </label>
        <label>Confirm password<input name="confirm" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="error" id="authError"></div>
        <button class="btn primary block" type="submit" id="authSubmit">Update password</button>
      </form>`);
    const pw = card.querySelector('input[name=password]');
    pw.addEventListener('input', () => { card.querySelector('#pwHint').innerHTML = passwordHint(pw.value); });
    card.querySelector('#authForm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      if (f.password !== f.confirm) {
        card.querySelector('#authError').textContent = 'The passwords do not match.';
        return;
      }
      try {
        await api('POST', '/api/auth/reset', { token, password: f.password });
        card.innerHTML = `<h2>Password updated</h2><div class="notice success">You can now sign in with your new password.</div>
          <p style="margin-top:14px"><a class="btn primary block" href="#/login">Sign in</a></p>`;
      } catch (err) {
        card.querySelector('#authError').textContent = err.message;
      }
    });
  }
}

async function submitAuth(card, btnSel, errSel, action, busyText, idleText) {
  const btn = card.querySelector(btnSel);
  btn.disabled = true;
  btn.textContent = busyText;
  try {
    const { user } = await action();
    state.user = user;
    location.hash = '#/dashboard';
    route();
  } catch (err) {
    card.querySelector(errSel).textContent = err.message;
    btn.disabled = false;
    btn.textContent = idleText;
  }
}

async function renderVerify(token, routeToken) {
  app.innerHTML = `<div class="center-page"><div class="card narrow" id="verifyCard"><h2>Confirming your email…</h2></div></div>`;
  const card = document.getElementById('verifyCard');
  try {
    if (!token) throw new Error('This confirmation link is missing its code.');
    await api('POST', '/api/auth/verify', { token });
    if (state.user) state.user.email_verified = true;
    if (routeToken !== state.routeToken) return;
    card.innerHTML = `<h2>Email confirmed</h2><div class="notice success">Thanks! Your address is verified.</div>
      <p style="margin-top:16px"><a class="btn primary block" href="${state.user ? '#/dashboard' : '#/login'}">${state.user ? 'Go to dashboard' : 'Sign in'}</a></p>`;
  } catch (err) {
    if (routeToken !== state.routeToken) return;
    card.innerHTML = `<h2>Could not confirm</h2><div class="notice danger">${esc(err.message)}</div>
      <p style="margin-top:16px"><a href="${state.user ? '#/account' : '#/login'}">${state.user ? 'Manage your account' : 'Back to sign in'}</a></p>`;
  }
}

// ---------------------------------------------------------------- app shell

function shell(active) {
  const unverified = state.user && !state.user.email_verified;
  app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand"><span class="logo">✓</span> TaskFlow</div>
        <nav>
          <a href="#/dashboard" class="${active === 'dashboard' ? 'active' : ''}">Dashboard</a>
          <a href="#/projects" class="${active === 'projects' ? 'active' : ''}">Projects</a>
          <a href="#/account" class="${active === 'account' ? 'active' : ''}">Account & security</a>
        </nav>
        <div class="sidebar-foot">
          <a href="#/account" class="user-chip">
            <span class="avatar">${esc(initials(state.user.name))}</span>
            <div style="min-width:0"><strong>${esc(state.user.name)}</strong><small>${esc(state.user.email)}</small></div>
          </a>
          <button class="btn small" id="logout">Sign out</button>
        </div>
      </aside>
      <main class="main">
        ${unverified ? `<div class="notice warn">Confirm your email address to secure your account.
          <button class="link" id="resendVerify">Resend confirmation email</button></div>` : ''}
        <div id="main"><div class="skeleton">Loading…</div></div>
      </main>
    </div>`;
  document.getElementById('logout').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    state.user = null;
    location.hash = '#/login';
    route();
  });
  document.getElementById('resendVerify')?.addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    try {
      await api('POST', '/api/auth/resend-verification');
      toast('Confirmation email sent. Check your inbox.');
    } catch (err) {
      toast(err.message, true);
      e.currentTarget.disabled = false;
    }
  });
  return document.getElementById('main');
}

// ---------------------------------------------------------------- account

async function renderAccount(main, params, token) {
  const [acct, sessions] = await Promise.all([api('GET', '/api/account'), api('GET', '/api/account/sessions')]);
  if (token !== state.routeToken) return;

  const linkedMsg = params.get('linked');
  const errMsg = params.get('error');
  const providers = ['github', 'google'];
  const providerLabel = { github: 'GitHub', google: 'Google' };

  main.innerHTML = `
    <header class="page-head">
      <div>
        <h1>Account & security</h1>
        <p class="muted">Manage your profile, sign-in methods, devices and integrations.</p>
      </div>
    </header>
    ${linkedMsg ? `<div class="notice success">${providerLabel[linkedMsg] || 'Account'} connected.</div>` : ''}
    ${errMsg ? `<div class="notice danger">${esc(errMsg)}</div>` : ''}

    <section class="grid-2 account-grid">
      <div class="card">
        <div class="card-head"><h3>Profile</h3></div>
        <form id="profileForm" class="form">
          <label>Full name<input name="name" type="text" required maxlength="80" value="${esc(acct.user.name)}"></label>
          <label>Email
            <input type="email" value="${esc(acct.user.email)}" disabled>
          </label>
          <div class="row-between">
            ${acct.user.email_verified
              ? '<span class="tag owner">✓ Email confirmed</span>'
              : '<span class="tag warn">Email not confirmed</span> <button type="button" class="link" id="resendVerify2">Resend email</button>'}
            <button class="btn primary" type="submit">Save profile</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-head"><h3>Password</h3><small>${acct.hasPassword ? 'Change your password' : 'Set a password'}</small></div>
        <form id="passwordForm" class="form">
          ${acct.hasPassword ? `<label>Current password<input name="current_password" type="password" required autocomplete="current-password"></label>` : `<p class="muted small">You signed in with a social account. Set a password to also sign in with your email.</p>`}
          <label>New password
            <input name="new_password" type="password" required minlength="8" autocomplete="new-password">
            <div class="pw-row" id="pwHint2"></div>
          </label>
          <div class="row-between">
            <span class="muted small">Other devices will be signed out.</span>
            <button class="btn primary" type="submit">${acct.hasPassword ? 'Update password' : 'Set password'}</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-head"><h3>Connected sign-in methods</h3></div>
        <ul class="list">
          ${providers.map(p => {
            const enabled = acct.providers ? acct.providers[p] : state.config.oauth?.[p];
            const linked = acct.linked.includes(p);
            return `<li>
              <div class="grow-col"><span class="title">${providerLabel[p]}</span>
                <div class="muted small">${linked ? 'Connected' : enabled ? 'Not connected' : 'Not set up on this server'}</div></div>
              ${linked
                ? `<button class="btn small danger" data-unlink="${p}">Disconnect</button>`
                : enabled ? `<a class="btn small" href="/api/auth/oauth/${p}/start?remember=1">Connect</a>` : ''}
            </li>`;
          }).join('')}
          <li>
            <div class="grow-col"><span class="title">Email & password</span>
              <div class="muted small">${acct.hasPassword ? 'Enabled' : 'Not set'}</div></div>
          </li>
        </ul>
      </div>

      <div class="card">
        <div class="card-head"><h3>Calendar sync</h3><small>Read-only feed</small></div>
        <p class="muted small" style="margin-bottom:12px">Add this link as a calendar in Google Calendar (Other calendars → From URL), Apple Calendar or Outlook to see every task deadline and project deadline. Anyone with the link can read these dates, so keep it private.</p>
        ${acct.calendarUrl
          ? `<div class="copy-row"><input id="calUrl" readonly value="${esc(acct.calendarUrl)}"><button class="btn small" id="copyCal">Copy</button></div>
             <button class="link danger" id="regenCal" style="margin-top:10px">Generate a new link (old one stops working)</button>`
          : `<button class="btn primary small" id="regenCal">Create calendar link</button>`}
      </div>
    </section>

    <section class="card" style="margin-top:20px">
      <div class="card-head"><h3>Signed-in devices</h3>
        <button class="btn small" id="revokeOthers">Sign out all other devices</button></div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Device</th><th>IP address</th><th>Last active</th><th>Signed in</th><th></th></tr></thead>
        <tbody>
          ${sessions.map(s => `<tr>
            <td>${esc(describeUA(s.user_agent))} ${s.current ? '<span class="tag owner">This device</span>' : ''}</td>
            <td class="muted">${esc(s.ip || '—')}</td>
            <td class="muted">${timeAgo(new Date(s.last_seen).toISOString().slice(0, 19).replace('T', ' '))}</td>
            <td class="muted">${new Date(s.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</td>
            <td style="text-align:right"><button class="link danger" data-revoke="${esc(s.id)}">${s.current ? 'Sign out' : 'Revoke'}</button></td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </section>`;

  main.querySelector('#profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = new FormData(e.target).get('name');
    try {
      const r = await api('PATCH', '/api/account', { name });
      state.user.name = r.user.name;
      toast('Profile saved');
      route();
    } catch (err) { toast(err.message, true); }
  });

  const pwInput = main.querySelector('input[name=new_password]');
  pwInput.addEventListener('input', () => { main.querySelector('#pwHint2').innerHTML = passwordHint(pwInput.value); });
  main.querySelector('#passwordForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      await api('POST', '/api/account/password', body);
      e.target.reset();
      toast('Password updated. Other devices were signed out.');
      route();
    } catch (err) { toast(err.message, true); }
  });

  const resend = async () => {
    try { await api('POST', '/api/auth/resend-verification'); toast('Confirmation email sent.'); }
    catch (err) { toast(err.message, true); }
  };
  main.querySelector('#resendVerify2')?.addEventListener('click', resend);

  main.querySelectorAll('[data-unlink]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm(`Disconnect ${providerLabel[btn.dataset.unlink]}? You can reconnect it later.`)) return;
    try {
      await api('DELETE', `/api/account/oauth/${btn.dataset.unlink}`);
      toast('Disconnected');
      route();
    } catch (err) { toast(err.message, true); }
  }));

  main.querySelector('#regenCal').addEventListener('click', async () => {
    if (acct.calendarUrl && !confirm('Create a new link? The current one will stop working.')) return;
    try { await api('POST', '/api/account/calendar-token'); toast('Calendar link ready'); route(); }
    catch (err) { toast(err.message, true); }
  });
  main.querySelector('#copyCal')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(acct.calendarUrl); toast('Link copied'); }
    catch { main.querySelector('#calUrl').select(); toast('Select the link and copy it'); }
  });

  main.querySelectorAll('[data-revoke]').forEach(btn => btn.addEventListener('click', async () => {
    const current = btn.textContent.trim() === 'Sign out';
    if (current) {
      await api('POST', '/api/auth/logout').catch(() => {});
      state.user = null;
      location.hash = '#/login';
      return route();
    }
    try {
      await api('DELETE', `/api/account/sessions/${encodeURIComponent(btn.dataset.revoke)}`);
      toast('Device signed out');
      route();
    } catch (err) { toast(err.message, true); }
  }));

  main.querySelector('#revokeOthers').addEventListener('click', async () => {
    if (!confirm('Sign out every other device?')) return;
    try { await api('POST', '/api/account/sessions/revoke-others'); toast('Other devices signed out'); route(); }
    catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- dashboard

const statCard = (label, value, sub, cls = '') => `
  <div class="stat ${cls}"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;

const emptyBlock = (title, text) => `<div class="empty"><strong>${title}</strong>${text}</div>`;

async function renderDashboard(main, token) {
  const d = await api('GET', '/api/dashboard');
  if (token !== state.routeToken) return;
  const s = d.stats;
  const deadlines = [
    ...d.upcomingTasks.map(t => ({ title: t.title, date: t.due_date, href: `#/projects/${t.project_id}`, sub: `${t.project_name} · ${STATUS_LABEL[t.status]}`, kind: 'task' })),
    ...d.upcomingProjects.map(p => ({ title: p.name, date: p.deadline, href: `#/projects/${p.id}`, sub: 'Project deadline', kind: 'project' })),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);

  main.innerHTML = `
    <header class="page-head">
      <div>
        <h1>Good ${greeting()}, ${esc(state.user.name.split(' ')[0])}</h1>
        <p class="muted">Here's what's happening across your projects.</p>
      </div>
      <div class="head-actions">
        <button class="btn primary" id="newProject">+ New project</button>
      </div>
    </header>

    <section class="stats">
      ${statCard('Active projects', s.projects, `${s.projects === 1 ? 'project' : 'projects'} you belong to`)}
      ${statCard('Open tasks', s.openTasks, `${s.myOpenTasks} assigned to you`)}
      ${statCard('Overdue tasks', s.overdue, s.overdue ? 'Needs attention' : 'Nothing past due', s.overdue ? 'danger' : 'success')}
      ${statCard('Overall completion', `${s.completionRate}%`, `${s.completedTasks} of ${s.totalTasks} tasks done`)}
    </section>

    <section class="grid-2">
      <div class="card">
        <div class="card-head"><h3>Ongoing projects</h3><a href="#/projects">View all →</a></div>
        ${d.projects.length ? `<ul class="list">${d.projects.slice(0, 6).map(p => `
          <li>
            <div class="grow-col">
              <a class="title" href="#/projects/${p.id}">${esc(p.name)}</a>
              <div class="progress ${p.progress === 100 ? 'success' : ''}" style="margin-top:8px"><span style="width:${p.progress}%"></span></div>
            </div>
            <span class="muted small" style="min-width:42px;text-align:right">${p.progress}%</span>
          </li>`).join('')}</ul>`
          : emptyBlock('No projects yet', 'Create your first project to start organizing work.')}
      </div>

      <div class="card">
        <div class="card-head"><h3>Overdue tasks</h3><small>${d.overdueTasks.length} total</small></div>
        ${d.overdueTasks.length ? `<ul class="list">${d.overdueTasks.map(t => `
          <li>
            <div class="grow-col">
              <a class="title" href="#/projects/${t.project_id}">${esc(t.title)}</a>
              <div class="muted small">${esc(t.project_name)} · ${STATUS_LABEL[t.status]}</div>
            </div>
            ${dateBadge(t.due_date)}
          </li>`).join('')}</ul>`
          : emptyBlock('Nothing overdue', 'Great work — no tasks are past their due date.')}
      </div>

      <div class="card">
        <div class="card-head"><h3>Upcoming deadlines</h3><small>Next 14 days</small></div>
        ${deadlines.length ? `<ul class="list">${deadlines.map(x => `
          <li>
            <div class="grow-col">
              <a class="title" href="${x.href}">${esc(x.title)}</a>
              <div class="muted small">${esc(x.sub)}</div>
            </div>
            ${dateBadge(x.date)}
          </li>`).join('')}</ul>`
          : emptyBlock('No deadlines coming up', 'Tasks and projects due in the next two weeks will show here.')}
      </div>

      <div class="card">
        <div class="card-head"><h3>Progress by project</h3></div>
        ${d.projects.length ? `<ul class="list">${d.projects.map(p => `
          <li style="display:block">
            <div style="display:flex;justify-content:space-between;margin-bottom:6px">
              <span class="title" style="font-weight:600">${esc(p.name)}</span>
              <span class="muted small">${p.done_count}/${p.task_count} tasks</span>
            </div>
            <div class="progress ${p.progress === 100 ? 'success' : ''}"><span style="width:${p.progress}%"></span></div>
          </li>`).join('')}</ul>`
          : emptyBlock('No progress to show yet', 'Add tasks to a project to see completion here.')}
      </div>

      ${state.config.holidayCountry ? `
      <div class="card">
        <div class="card-head"><h3>Public holidays</h3><small>Next 30 days · ${esc(state.config.holidayCountry)}</small></div>
        ${d.holidays.length ? `<ul class="list">${d.holidays.map(h => `
          <li><div class="grow-col"><span class="title">${esc(h.name)}</span></div>
            <span class="date-pill">${fmtDate(h.date)}</span></li>`).join('')}</ul>`
          : emptyBlock('No public holidays', 'None in the next 30 days — or the holiday service is unavailable right now.')}
      </div>` : ''}
    </section>`;

  document.getElementById('newProject').addEventListener('click', () => openProjectModal());
}

// ---------------------------------------------------------------- projects list

async function renderProjects(main, token) {
  const projects = await api('GET', '/api/projects');
  if (token !== state.routeToken) return;
  main.innerHTML = `
    <header class="page-head">
      <div>
        <h1>Projects</h1>
        <p class="muted">${projects.length} ${projects.length === 1 ? 'project' : 'projects'} in your workspace</p>
      </div>
      <div class="head-actions"><button class="btn primary" id="newProject">+ New project</button></div>
    </header>
    ${projects.length ? `<div class="project-grid">${projects.map(p => `
      <a class="card project-card" href="#/projects/${p.id}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
          <h3>${esc(p.name)}</h3>
          <span class="tag ${p.role === 'owner' ? 'owner' : ''}">${p.role === 'owner' ? 'Owner' : 'Member'}</span>
        </div>
        <p>${esc(p.description) || '<span class="muted">No description</span>'}</p>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:6px" class="muted">
            <span>Progress</span><span>${p.progress}%</span>
          </div>
          <div class="progress ${p.progress === 100 ? 'success' : ''}"><span style="width:${p.progress}%"></span></div>
        </div>
        <div class="foot">
          <span>${p.deadline ? `Due ${fmtDate(p.deadline)}` : 'No deadline'}</span>
          <span>${p.task_count} tasks · ${p.member_count} ${p.member_count === 1 ? 'member' : 'members'}</span>
        </div>
      </a>`).join('')}</div>`
      : `<div class="card">${emptyBlock('No projects yet', 'Create a project, add a description and deadline, then invite your team.')}</div>`}`;
  document.getElementById('newProject').addEventListener('click', () => openProjectModal());
}

function openProjectModal(project = null) {
  const editing = !!project;
  openModal((modal, close) => {
    modal.innerHTML = `
      <div class="modal-head"><h2>${editing ? 'Edit project' : 'New project'}</h2><button class="icon-btn" data-close>✕</button></div>
      <form class="form" id="projectForm">
        <label>Project name<input name="name" type="text" required maxlength="120" value="${esc(project?.name)}" placeholder="e.g. Website redesign"></label>
        <label>Description<textarea name="description" rows="3" maxlength="2000" placeholder="What is this project about?">${esc(project?.description)}</textarea></label>
        <label>Deadline<input name="deadline" type="date" value="${esc(project?.deadline)}"></label>
        <div class="error" id="projectError"></div>
        <div class="modal-actions">
          ${editing ? '<button type="button" class="btn danger" id="deleteProject">Delete project</button>' : ''}
          <span class="grow"></span>
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">${editing ? 'Save changes' : 'Create project'}</button>
        </div>
      </form>`;
    modal.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    modal.querySelector('#projectForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      body.deadline = body.deadline || null;
      try {
        const saved = editing
          ? await api('PATCH', `/api/projects/${project.id}`, body)
          : await api('POST', '/api/projects', body);
        close();
        toast(editing ? 'Project updated' : 'Project created');
        location.hash = `#/projects/${saved.id}`;
        if (editing) route();
      } catch (err) {
        modal.querySelector('#projectError').textContent = err.message;
      }
    });
    modal.querySelector('#deleteProject')?.addEventListener('click', async () => {
      if (!confirm(`Delete "${project.name}" and all of its tasks and files? This cannot be undone.`)) return;
      try {
        await api('DELETE', `/api/projects/${project.id}`);
        close();
        toast('Project deleted');
        location.hash = '#/projects';
        route();
      } catch (err) {
        toast(err.message, true);
      }
    });
    modal.querySelector('input[name=name]').focus();
  });
}

// ---------------------------------------------------------------- project page

function taskCard(t, today) {
  const overdue = t.status !== 'completed' && t.due_date && t.due_date < today;
  return `
    <article class="task p-${t.priority}" draggable="true" data-id="${t.id}">
      <div class="task-top">
        <span class="badge pri-${t.priority}">${PRIORITY_LABEL[t.priority]}</span>
        ${t.due_date ? `<span class="due ${overdue ? 'overdue' : ''}">${overdue ? 'Overdue · ' : ''}${fmtDate(t.due_date)}</span>` : ''}
      </div>
      <h4>${t.title}</h4>
      <div class="progress ${t.progress === 100 ? 'success' : ''}"><span style="width:${t.progress}%"></span></div>
      <div class="task-foot">
        <span>${t.progress}%</span>
        <span>💬 ${t.comment_count}</span>
        <span>📎 ${t.attachment_count}</span>
        <span class="avatar sm ${t.assignee_name ? '' : 'muted-av'}" title="${esc(t.assignee_name || 'Unassigned')}">${t.assignee_name ? esc(initials(t.assignee_name)) : '–'}</span>
      </div>
    </article>`;
}

function boardColumn([key, label], tasks, today) {
  const list = tasks.filter(t => t.status === key);
  return `
    <section class="column" data-status="${key}">
      <header><span class="dot d-${key}"></span>${label}<span class="count">${list.length}</span>
        <button class="icon-btn add" data-add="${key}" title="Add task to ${esc(label)}">+</button></header>
      <div class="col-body">
        ${list.map(t => taskCard(t, today)).join('') || '<div class="col-empty">Drop tasks here</div>'}
      </div>
    </section>`;
}

async function renderProject(main, id, token) {
  let p, tasks, activity;
  try {
    [p, tasks, activity] = await Promise.all([
      api('GET', `/api/projects/${id}`),
      api('GET', `/api/projects/${id}/tasks`),
      api('GET', `/api/projects/${id}/activity`),
    ]);
  } catch (err) {
    if (token !== state.routeToken) return;
    main.innerHTML = `<div class="card">${emptyBlock('Project unavailable', esc(err.message))}
      <p style="text-align:center;margin-top:12px"><a href="#/projects">Back to projects</a></p></div>`;
    return;
  }
  if (token !== state.routeToken) return;

  const isOwner = p.role === 'owner';
  const today = todayYMD();
  const ctx = { projectId: p.id, members: p.members, isOwner, onChange: () => route() };

  main.innerHTML = `
    <header class="page-head">
      <div>
        <a href="#/projects" class="small muted">← All projects</a>
        <h1 style="margin-top:6px">${esc(p.name)}</h1>
        <p class="muted" style="max-width:680px">${p.description || 'No description yet.'}</p>
        <div class="meta">
          <span>Deadline: <strong style="color:var(--text)">${p.deadline ? fmtDate(p.deadline) : 'None'}</strong></span>
          ${p.deadline ? dateBadge(p.deadline, p.progress === 100) : ''}
          <span>${p.progress}% complete</span>
          <span>${p.done_count}/${p.task_count} tasks done</span>
          <span>${p.overdue_count} overdue</span>
        </div>
      </div>
      <div class="head-actions">
        ${isOwner ? '<button class="btn" id="editProject">Edit project</button>' : ''}
        <button class="btn primary" id="newTask">+ New task</button>
      </div>
    </header>

    <div class="project-layout">
      <div class="board">${STATUSES.map(s => boardColumn(s, tasks, today)).join('')}</div>

      <aside class="side">
        <div class="card">
          <div class="card-head">
            <h3>Team · ${p.members.length}</h3>
            <button class="btn small" id="inviteBtn">Invite</button>
          </div>
          <div class="members-list">
            ${p.members.map(m => `
              <div class="member">
                <span class="avatar sm">${esc(initials(m.name))}</span>
                <div class="grow-col">
                  <span class="name">${esc(m.name)}${m.id === state.user.id ? ' <span class="muted small">(you)</span>' : ''}</span>
                  <span class="email">${esc(m.email)}</span>
                </div>
                ${m.role === 'owner' ? '<span class="tag owner">Owner</span>' : ''}
                ${isOwner && m.role !== 'owner' ? `<button class="link danger" data-remove-member="${m.id}">Remove</button>` : ''}
                ${!isOwner && m.id === state.user.id ? `<button class="link danger" data-remove-member="${m.id}">Leave</button>` : ''}
              </div>`).join('')}
          </div>
          ${p.invitations.length ? `
            <div style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px">
              <div class="muted small" style="margin-bottom:6px">Pending invitations</div>
              ${p.invitations.map(i => `
                <div class="member">
                  <span class="avatar sm muted-av">✉</span>
                  <div class="grow-col"><span class="email" style="font-size:13px">${esc(i.email)}</span></div>
                  ${isOwner ? `<button class="link danger" data-cancel-invite="${i.id}">Cancel</button>` : '<span class="muted small">Pending</span>'}
                </div>`).join('')}
            </div>` : ''}
        </div>

        <div class="card">
          <div class="card-head"><h3>Integrations</h3>
            <small>${p.webhook_configured ? '<span class="tag owner">Chat connected</span>' : 'Not connected'}</small></div>
          ${isOwner ? `
            <p class="muted small" style="margin-bottom:10px">Post task changes, comments, uploads and new members to a Slack, Discord, Microsoft Teams or Zapier channel using an incoming webhook URL.</p>
            <form id="webhookForm" class="form" style="gap:10px">
              <label>Webhook URL<input name="webhook_url" type="url" placeholder="https://hooks.slack.com/services/…" value="${esc(p.webhook_url || '')}"></label>
              <div class="row-between">
                <button type="button" class="btn small" id="testHook" ${p.webhook_configured ? '' : 'disabled'}>Send test</button>
                <button type="submit" class="btn primary small">Save</button>
              </div>
            </form>`
            : `<p class="muted small">Chat notifications are ${p.webhook_configured ? 'connected' : 'not connected'}. Only the project owner can change this.</p>`}
        </div>

        <div class="card">
          <div class="card-head"><h3>Activity</h3><small>Latest changes</small></div>
          ${activity.length ? `<ul class="feed">${activity.map(a => `
            <li>
              <span class="dot-ico"></span>
              <div>
                <div class="txt"><strong>${esc(a.user_name || 'Someone')}</strong> ${esc(a.detail)}</div>
                <time>${timeAgo(a.created_at)}</time>
              </div>
            </li>`).join('')}</ul>`
            : '<p class="muted small">No activity yet.</p>'}
        </div>
      </aside>
    </div>`;

  // Project actions
  document.getElementById('newTask').addEventListener('click', () => openTaskModal({ ...ctx, status: 'todo' }));
  document.getElementById('editProject')?.addEventListener('click', () => openProjectModal(p));
  document.getElementById('inviteBtn').addEventListener('click', () => openInviteModal(p));

  main.querySelectorAll('[data-add]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    openTaskModal({ ...ctx, status: btn.dataset.add });
  }));

  main.querySelector('#webhookForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const webhook_url = new FormData(e.target).get('webhook_url').trim();
    try {
      await api('PATCH', `/api/projects/${p.id}/integrations`, { webhook_url });
      toast(webhook_url ? 'Chat webhook saved' : 'Chat webhook removed');
      route();
    } catch (err) { toast(err.message, true); }
  });
  main.querySelector('#testHook')?.addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    try {
      await api('POST', `/api/projects/${p.id}/integrations/test`);
      toast('Test message sent to your channel');
    } catch (err) { toast(err.message, true); }
    e.currentTarget.disabled = false;
  });

  main.querySelectorAll('[data-remove-member]').forEach(btn => btn.addEventListener('click', async () => {
    const uid = Number(btn.dataset.removeMember);
    const self = uid === state.user.id;
    if (!confirm(self ? 'Leave this project?' : 'Remove this member? Their assigned tasks will become unassigned.')) return;
    try {
      await api('DELETE', `/api/projects/${p.id}/members/${uid}`);
      toast(self ? 'You left the project' : 'Member removed');
      if (self) location.hash = '#/projects'; else route();
    } catch (err) { toast(err.message, true); }
  }));

  main.querySelectorAll('[data-cancel-invite]').forEach(btn => btn.addEventListener('click', async () => {
    try {
      await api('DELETE', `/api/projects/${p.id}/invitations/${btn.dataset.cancelInvite}`);
      toast('Invitation cancelled');
      route();
    } catch (err) { toast(err.message, true); }
  }));

  // Board: click to open, drag to move
  main.querySelectorAll('.task').forEach(el => {
    el.addEventListener('click', () => openTaskModal({ ...ctx, id: Number(el.dataset.id) }));
    el.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', el.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  });

  main.querySelectorAll('.column').forEach(col => {
    col.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      col.classList.add('over');
    });
    col.addEventListener('dragleave', e => {
      if (!col.contains(e.relatedTarget)) col.classList.remove('over');
    });
    col.addEventListener('drop', async e => {
      e.preventDefault();
      col.classList.remove('over');
      const taskId = e.dataTransfer.getData('text/plain');
      const card = main.querySelector(`.task[data-id="${taskId}"]`);
      if (!card || card.closest('.column') === col) return;
      try {
        await api('PATCH', `/api/tasks/${taskId}`, { status: col.dataset.status });
        toast(`Moved to ${STATUS_LABEL[col.dataset.status]}`);
        route();
      } catch (err) {
        toast(err.message, true);
      }
    });
  });
}

function openInviteModal(project) {
  openModal((modal, close) => {
    modal.innerHTML = `
      <div class="modal-head"><h2>Invite people</h2><button class="icon-btn" data-close>✕</button></div>
      <p class="muted">Existing TaskFlow users are added right away. For anyone else, an invitation is saved and an email is sent; the project appears once they sign up with that address.</p>
      <form class="form" id="inviteForm">
        <label>Email address<input name="email" type="email" required placeholder="colleague@example.com"></label>
        <div class="error" id="inviteError"></div>
        <div class="modal-actions"><span class="grow"></span>
          <button type="button" class="btn" data-close>Close</button>
          <button type="submit" class="btn primary">Send invite</button>
        </div>
      </form>`;
    modal.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    modal.querySelector('input').focus();
    modal.querySelector('#inviteForm').addEventListener('submit', async e => {
      e.preventDefault();
      const { email } = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api('POST', `/api/projects/${project.id}/members`, { email });
        close();
        toast(r.status === 'added' ? 'Member added to the project' : `Invitation sent to ${email}`);
        route();
      } catch (err) {
        modal.querySelector('#inviteError').textContent = err.message;
      }
    });
  });
}

// ---------------------------------------------------------------- task modal (create + details)

function openTaskModal(opts) {
  const { id = null, projectId, members, isOwner, onChange, status = 'todo' } = opts;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const close = () => backdrop.remove();
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);

  const draw = async () => {
    const t = id
      ? await api('GET', `/api/tasks/${id}`)
      : { title: '', description: '', status, priority: 'medium', assignee_id: null, progress: 0, due_date: null, comments: [], attachments: [], created_by: state.user.id };
    const canDelete = !!id && (t.created_by === state.user.id || isOwner);

    backdrop.innerHTML = '';
    const modal = document.createElement('div');
    modal.className = `modal ${id ? 'wide' : ''}`;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `
      <div class="modal-head"><h2>${id ? 'Task details' : 'New task'}</h2><button class="icon-btn" data-close>✕</button></div>
      <div class="${id ? 'modal-split' : ''}">
        <section>
          <form id="taskForm" class="form">
            <label>Title<input name="title" type="text" required maxlength="200" value="${esc(t.title)}" placeholder="What needs to be done?"></label>
            <label>Description<textarea name="description" rows="${id ? 5 : 3}" maxlength="5000" placeholder="Add details, links or acceptance criteria">${t.description}</textarea></label>
            <div class="row2">
              <label>Status<select name="status">${STATUSES.map(([k, l]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
              <label>Priority<select name="priority">${PRIORITIES.map(([k, l]) => `<option value="${k}" ${t.priority === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
            </div>
            <div class="row2">
              <label>Assignee<select name="assignee_id"><option value="">Unassigned</option>${members.map(m => `<option value="${m.id}" ${t.assignee_id === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
              <label>Due date<input type="date" name="due_date" value="${esc(t.due_date || '')}"></label>
            </div>
            <label>Progress <span class="muted" style="font-weight:600">— <output id="progOut">${t.progress}%</output></span>
              <input type="range" name="progress" min="0" max="100" step="5" value="${t.progress}"></label>
            <div class="error" id="taskError"></div>
            <div class="modal-actions">
              ${canDelete ? '<button type="button" class="btn danger" id="deleteTask">Delete</button>' : ''}
              <span class="grow"></span>
              <button type="button" class="btn" data-close>Cancel</button>
              <button type="submit" class="btn primary">${id ? 'Save changes' : 'Create task'}</button>
            </div>
          </form>
          ${id ? `<p class="muted small" style="margin-top:12px">Created ${t.creator_name ? `by ${esc(t.creator_name)} ` : ''}· last updated ${timeAgo(t.updated_at)}</p>` : ''}
        </section>
        ${id ? `<section>${discussion(t, isOwner)}</section>` : ''}
      </div>`;
    backdrop.append(modal);

    modal.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    const progress = modal.querySelector('input[name=progress]');
    progress.addEventListener('input', () => { modal.querySelector('#progOut').textContent = `${progress.value}%`; });

    modal.querySelector('#taskForm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const body = {
        title: f.title,
        description: f.description,
        status: f.status,
        priority: f.priority,
        assignee_id: f.assignee_id || null,
        due_date: f.due_date || null,
        progress: Number(f.progress),
      };
      try {
        if (id) await api('PATCH', `/api/tasks/${id}`, body);
        else await api('POST', `/api/projects/${projectId}/tasks`, body);
        close();
        toast(id ? 'Task saved' : 'Task created');
        onChange();
      } catch (err) {
        modal.querySelector('#taskError').textContent = err.message;
      }
    });

    modal.querySelector('#deleteTask')?.addEventListener('click', async () => {
      if (!confirm('Delete this task and its files?')) return;
      try {
        await api('DELETE', `/api/tasks/${id}`);
        close();
        toast('Task deleted');
        onChange();
      } catch (err) { toast(err.message, true); }
    });

    if (!id) return;

    modal.querySelector('#commentForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = new FormData(e.target).get('body').trim();
      if (!body) return;
      try {
        await api('POST', `/api/tasks/${id}/comments`, { body });
        toast('Comment posted');
        draw();
      } catch (err) { toast(err.message, true); }
    });

    modal.querySelectorAll('[data-del-comment]').forEach(b => b.addEventListener('click', async () => {
      try {
        await api('DELETE', `/api/comments/${b.dataset.delComment}`);
        draw();
      } catch (err) { toast(err.message, true); }
    }));

    modal.querySelector('#uploadForm').addEventListener('submit', async e => {
      e.preventDefault();
      const input = e.target.querySelector('input[type=file]');
      if (!input.files.length) return toast('Choose a file first', true);
      const fd = new FormData();
      fd.append('file', input.files[0]);
      try {
        await api('POST', `/api/tasks/${id}/attachments`, fd);
        toast('File uploaded');
        draw();
      } catch (err) { toast(err.message, true); }
    });

    modal.querySelectorAll('[data-del-file]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Remove this file?')) return;
      try {
        await api('DELETE', `/api/attachments/${b.dataset.delFile}`);
        draw();
      } catch (err) { toast(err.message, true); }
    }));
  };

  function discussion(t, owner) {
    return `
      <div class="block">
        <h3>Comments <span class="count-pill">${t.comments.length}</span></h3>
        <div class="comments">
          ${t.comments.map(c => `
            <div class="comment">
              <span class="avatar sm">${esc(initials(c.author_name))}</span>
              <div style="flex:1;min-width:0">
                <div class="c-head">
                  <strong>${esc(c.author_name)}</strong>
                  <span class="muted small">${timeAgo(c.created_at)}</span>
                  ${c.user_id === state.user.id || owner ? `<button class="link danger" data-del-comment="${c.id}">Delete</button>` : ''}
                </div>
                <p>${c.body}</p>
              </div>
            </div>`).join('') || '<p class="muted small">No comments yet. Start the conversation.</p>'}
        </div>
        <form id="commentForm" class="comment-form">
          <textarea name="body" rows="2" maxlength="2000" required placeholder="Write a comment…"></textarea>
          <button class="btn primary small" type="submit">Post comment</button>
        </form>
      </div>
      <div class="block">
        <h3>Attachments <span class="count-pill">${t.attachments.length}</span></h3>
        <ul class="files">
          ${t.attachments.map(a => `
            <li>
              <a href="/api/attachments/${a.id}" title="Download">${esc(a.original_name)}</a>
              <small class="muted">${fmtSize(a.size)} · ${esc(a.uploader_name)} · ${timeAgo(a.created_at)}</small>
              ${a.user_id === state.user.id || owner ? `<button class="link danger" data-del-file="${a.id}">Remove</button>` : ''}
            </li>`).join('') || '<li class="muted small">No files attached.</li>'}
        </ul>
        <form id="uploadForm" class="upload">
          <input type="file" name="file" required>
          <button class="btn small" type="submit">Upload</button>
        </form>
        <p class="muted small" style="margin-top:6px">Maximum file size: 10 MB.</p>
      </div>`;
  }

  draw().catch(err => { toast(err.message, true); close(); });
}

// ---------------------------------------------------------------- start

boot();
