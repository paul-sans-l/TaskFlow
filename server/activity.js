import { db } from './db.js';
import { sendWebhook } from './integrations/webhooks.js';

// Activity types that are also posted to the project's Slack/Discord/Teams webhook.
const NOTIFY = new Set([
  'task_created', 'task_updated', 'task_deleted', 'comment_added', 'file_uploaded',
  'member_added', 'member_joined', 'member_removed', 'invitation_sent',
]);

export function logActivity(projectId, userId, action, detail) {
  db.prepare('INSERT INTO activity (project_id, user_id, action, detail) VALUES (?, ?, ?, ?)')
    .run(projectId, userId, action, detail);
  if (NOTIFY.has(action)) notify(projectId, userId, detail);
}

function notify(projectId, userId, detail) {
  const project = db.prepare('SELECT name, webhook_url FROM projects WHERE id = ?').get(projectId);
  if (!project?.webhook_url) return;
  const who = db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'Someone';
  // Fire and forget: a slow or failing webhook must never delay the user's request.
  void sendWebhook(project.webhook_url, `[TaskFlow · ${project.name}] ${who} ${detail}`);
}
