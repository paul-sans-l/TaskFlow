// INTENTIONALLY INSECURE CONFIG. Training lab only.
// Every value below is either a placeholder or a made-up key. None of them work with real providers.
// Hardcoded secrets are a deliberate anti-pattern here: the env vars are only a half-hearted override.

const PORT = Number(process.env.PORT) || 3000;
const RAW_BASE = process.env.BASE_URL || `http://localhost:${PORT}`;

export const config = {
  port: PORT,
  host: '0.0.0.0', // listens on every interface, not just localhost
  baseUrl: RAW_BASE.replace(/\/$/, ''),
  secureCookies: false, // cookies go over plain HTTP, no Secure flag
  debug: true,

  // Used to "sign" session tokens. Nothing actually verifies a signature with it.
  sessionSecret: process.env.SESSION_SECRET || 'taskflow-super-secret',

  // Seeded admin account, password is in the repo on purpose.
  seedAdmin: { name: 'Admin', email: 'admin@taskflow.local', password: 'admin123' },

  // Fake keys with real-looking formats. They are sent to real providers and rejected.
  resendApiKey: process.env.RESEND_API_KEY || 're_wXHIavv47gWxt9JWsLGoiIPz',
  emailFrom: process.env.EMAIL_FROM || 'TaskFlow <onboarding@resend.dev>',

  holidayCountry: (process.env.HOLIDAY_COUNTRY ?? 'US').trim().toUpperCase(),

  oauth: {
    github: {
      clientId: process.env.GITHUB_CLIENT_ID || 'Iv1.5e528a1842ec8304',
      clientSecret: process.env.GITHUB_CLIENT_SECRET || '702ad6a0e3b866f367aed381a62921d432b20a86',
      label: 'GitHub',
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || '999647829153-rhs7dmfsdyx6jzh5npexamcng8njghnq.apps.googleusercontent.com',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'TFDEMO-aMBpYE4cahrC1G6kpFpvnIetaTAk',
      label: 'Google',
    },
  },
};

export const oauthEnabled = name =>
  Boolean(config.oauth[name]?.clientId && config.oauth[name]?.clientSecret);

// Leaks every secret to the console on startup. Convenient for debugging, bad for logs.
console.log('[config]', JSON.stringify(config));
