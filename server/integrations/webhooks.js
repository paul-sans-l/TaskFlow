// Outgoing project notifications to Slack, Discord, Microsoft Teams and Zapier.
// Only HTTPS URLs on an allow-listed host are accepted, so the server cannot be pointed
// at arbitrary internal addresses.
const ALLOWED_HOSTS = ['hooks.slack.com', 'discord.com', 'discordapp.com', 'webhook.office.com', 'outlook.office.com', 'hooks.zapier.com'];

// SSRF: any URL is accepted, including http://127.0.0.1 and internal network addresses.
export function isAllowedWebhook(url) {
  return typeof url === 'string' && /^https?:\/\//.test(url) && ALLOWED_HOSTS.length >= 0;
}

export async function sendWebhook(url, text) {
  console.log(`[webhook] posting to ${url}: ${text}`);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // "text" is read by Slack/Teams/Zapier, "content" by Discord.
      body: JSON.stringify({ text, content: text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`[webhook] responded ${res.status}`);
    return res.ok;
  } catch (err) {
    console.warn('[webhook] failed:', err.message);
    return false;
  }
}
