// Transactional email via Resend (https://resend.com/docs/api-reference/emails/send-email).
// Without RESEND_API_KEY, messages are appended to data/outbox.log so the flows can be
// tested locally. Sending never throws: a mail failure must not break the user's request.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { DATA_DIR } from '../db.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendEmail({ to, subject, text, html }) {
  if (!config.resendApiKey) {
    const entry = `\n--- ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject}\n${text}\n`;
    fs.appendFileSync(path.join(DATA_DIR, 'outbox.log'), entry);
    console.log(`[email:dev] "${subject}" saved to data/outbox.log`);
    return { delivered: false, dev: true };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.emailFrom, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}`);
    return { delivered: true };
  } catch (err) {
    console.error('[email] delivery failed:', err.message);
    return { delivered: false };
  }
}

function layout(title, bodyHtml, cta, link) {
  return `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;background:#f4f6fb;padding:24px">
    <div style="max-width:520px;margin:auto;background:#fff;border-radius:14px;padding:32px;border:1px solid #e2e8f0">
      <div style="font-weight:700;font-size:18px;color:#4f46e5;margin-bottom:18px">TaskFlow</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#0f172a">${esc(title)}</h2>
      <div style="color:#334155;line-height:1.6">${bodyHtml}</div>
      <p style="margin:26px 0"><a href="${esc(link)}" style="background:#4f46e5;color:#fff;padding:11px 18px;border-radius:10px;text-decoration:none;font-weight:600">${esc(cta)}</a></p>
      <p style="color:#94a3b8;font-size:12px">If the button does not work, copy this link into your browser:<br>${esc(link)}</p>
    </div></body></html>`;
}

export const templates = {
  verifyEmail: ({ name, link }) => ({
    subject: 'Confirm your TaskFlow email',
    text: `Hi ${name},\n\nConfirm your email address by opening this link (valid for 48 hours):\n${link}\n\nIf you did not create a TaskFlow account, you can ignore this message.`,
    html: layout('Confirm your email', `<p>Hi ${esc(name)}, please confirm your email address. The link is valid for 48 hours.</p>`, 'Confirm email', link),
  }),
  resetPassword: ({ name, link }) => ({
    subject: 'Reset your TaskFlow password',
    text: `Hi ${name},\n\nUse this link to choose a new password (valid for 1 hour):\n${link}\n\nIf you did not ask for a reset, ignore this message and your password stays the same.`,
    html: layout('Reset your password', `<p>Hi ${esc(name)}, we received a request to reset your password. The link is valid for one hour.</p>`, 'Choose a new password', link),
  }),
  invitation: ({ inviter, project, link }) => ({
    subject: `${inviter} invited you to "${project}" on TaskFlow`,
    text: `${inviter} invited you to the project "${project}" on TaskFlow.\n\nSign in or create an account with this email address to join:\n${link}`,
    html: layout(`Join "${project}"`, `<p>${esc(inviter)} invited you to collaborate on <strong>${esc(project)}</strong>.</p><p>Sign in or create an account with this email address and the project will appear on your dashboard.</p>`, 'Open TaskFlow', link),
  }),
};
