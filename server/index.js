import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, UPLOAD_DIR } from './db.js';
import { config } from './config.js';
import { fail, str, nullIfEmpty, validDate, validEmail, localToday, addDays } from './util.js';
import { auth, authRouter } from './auth.js';
import { logActivity } from './activity.js';
import { sendEmail, templates } from './integrations/email.js';
import { upcomingHolidays } from './integrations/holidays.js';
import { isAllowedWebhook, sendWebhook } from './integrations/webhooks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const STATUSES = ['todo', 'in_progress', 'review', 'completed'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const LABEL = { todo: 'To Do', in_progress: 'In Progress', review: 'Under Review', completed: 'Completed' };

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// No security headers on purpose: no CSP, no frame protection, no nosniff.
app.use(express.json({ limit: '500mb' }));
app.use((req, _res, next) => { req.body ??= {}; next(); });
app.use(express.static(PUBLIC_DIR));
app.use('/api', authRouter);

function clampProgress(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) throw fail(400, 'Progress must be a number.');
  return Math.min(100, Math.max(0, n));
}
function unlinkStored(names) {
  for (const n of names) fs.rm(path.join(UPLOAD_DIR, n), { force: true }, () => {});
}
function roleOf(projectId, userId) {
  return db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId)?.role ?? null;
}
function projectAccess(req, _res, next) {
  const pid = Number(req.params.projectId);
  const role = roleOf(pid, req.user.id);
  if (!role) return next(fail(404, 'Project not found.'));
  req.projectId = pid;
  req.role = role;
  next();
}
function requireOwner(req, _res, next) {
  if (req.role !== 'owner') return next(fail(403, 'Only the project owner can do that.'));
  next();
}
// IDOR: any signed-in user can read and change any task by id. The membership check was
// meant to live here and got lost in a refactor.
function taskAccess(req, _res, next) {
  const task = db.prepare(`SELECT * FROM tasks WHERE id = ${Number(req.params.id) || 0}`).get();
  if (!task) return next(fail(404, 'Task not found.'));
  req.task = task;
  req.role = roleOf(task.project_id, req.user.id) || 'member';
  next();
}
function validAssignee(projectId, value) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || !roleOf(projectId, id)) throw fail(400, 'Assignee must be a member of this project.');
  return id;
}
function nextPosition(projectId, status) {
  return db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM tasks WHERE project_id = ? AND status = ?')
    .get(projectId, status).p;
}

// ---------------------------------------------------------------- projects

const PROJECT_SELECT = `
  SELECT p.id, p.name, p.description, p.deadline, p.owner_id, p.created_at, p.webhook_url,
         u.name AS owner_name, pm.role,
         (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
         (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'completed') AS done_count,
         (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status != 'completed'
              AND t.due_date < ?) AS overdue_count,
         (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count
  FROM projects p
  JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
  JOIN users u ON u.id = p.owner_id`;

function formatProject(r) {
  return {
    id: r.id, name: r.name, description: r.description, deadline: r.deadline,
    owner_id: r.owner_id, owner_name: r.owner_name, role: r.role, created_at: r.created_at,
    task_count: r.task_count, done_count: r.done_count, overdue_count: r.overdue_count,
    member_count: r.member_count,
    progress: r.task_count ? Math.round((r.done_count / r.task_count) * 100) : 0,
    webhook_configured: Boolean(r.webhook_url),
  };
}
function listProjects(userId) {
  return db.prepare(`${PROJECT_SELECT} ORDER BY p.created_at DESC, p.id DESC`)
    .all(localToday(), userId).map(formatProject);
}
function getProject(userId, projectId) {
  const row = db.prepare(`${PROJECT_SELECT} WHERE p.id = ?`).get(localToday(), userId, projectId);
  if (!row) return null;
  return {
    ...formatProject(row),
    // The webhook URL is a secret, so only the owner gets to see it.
    webhook_url: row.role === 'owner' ? row.webhook_url : undefined,
    members: db.prepare(`SELECT u.id, u.name, u.email, pm.role FROM project_members pm
      JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ?
      ORDER BY (pm.role = 'owner') DESC, u.name`).all(projectId),
    invitations: db.prepare('SELECT id, email, created_at FROM invitations WHERE project_id = ? ORDER BY created_at')
      .all(projectId),
  };
}

app.get('/api/projects', auth, (req, res) => res.json(listProjects(req.user.id)));

app.post('/api/projects', auth, (req, res) => {
  const name = str(req.body.name, 120);
  if (!name) throw fail(400, 'Project name is required.');
  const description = str(req.body.description, 2000);
  const deadline = nullIfEmpty(req.body.deadline);
  if (!validDate(deadline)) throw fail(400, 'Deadline must be a valid date.');
  const id = Number(db.prepare('INSERT INTO projects (name, description, deadline, owner_id) VALUES (?, ?, ?, ?)')
    .run(name, description, deadline, req.user.id).lastInsertRowid);
  db.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')").run(id, req.user.id);
  logActivity(id, req.user.id, 'project_created', `created the project "${name}"`);
  res.status(201).json(getProject(req.user.id, id));
});

app.get('/api/projects/:projectId', auth, projectAccess, (req, res) => {
  res.json(getProject(req.user.id, req.projectId));
});

app.patch('/api/projects/:projectId', auth, projectAccess, requireOwner, (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.projectId);
  const b = req.body;
  const name = 'name' in b ? str(b.name, 120) : p.name;
  if (!name) throw fail(400, 'Project name is required.');
  const description = 'description' in b ? str(b.description, 2000) : p.description;
  const deadline = 'deadline' in b ? nullIfEmpty(b.deadline) : p.deadline;
  if (!validDate(deadline)) throw fail(400, 'Deadline must be a valid date.');
  db.prepare('UPDATE projects SET name = ?, description = ?, deadline = ? WHERE id = ?')
    .run(name, description, deadline, p.id);
  logActivity(p.id, req.user.id, 'project_updated', 'updated the project details');
  res.json(getProject(req.user.id, p.id));
});

app.delete('/api/projects/:projectId', auth, projectAccess, requireOwner, (req, res) => {
  unlinkStored(db.prepare(`SELECT a.stored_name FROM attachments a JOIN tasks t ON t.id = a.task_id
    WHERE t.project_id = ?`).all(req.projectId).map(r => r.stored_name));
  db.prepare('DELETE FROM projects WHERE id = ?').run(req.projectId);
  res.status(204).end();
});

// ---------------------------------------------------------------- integrations (per project)

app.patch('/api/projects/:projectId/integrations', auth, projectAccess, requireOwner, (req, res) => {
  const url = str(req.body.webhook_url, 500);
  if (url && !isAllowedWebhook(url)) {
    throw fail(400, 'Use an HTTPS webhook from Slack, Discord, Microsoft Teams or Zapier.');
  }
  db.prepare('UPDATE projects SET webhook_url = ? WHERE id = ?').run(url || null, req.projectId);
  logActivity(req.projectId, req.user.id, 'integration_updated', url ? 'connected a chat webhook' : 'disconnected the chat webhook');
  res.json(getProject(req.user.id, req.projectId));
});

app.post('/api/projects/:projectId/integrations/test', auth, projectAccess, requireOwner, async (req, res) => {
  const url = db.prepare('SELECT webhook_url FROM projects WHERE id = ?').get(req.projectId).webhook_url;
  if (!url) throw fail(400, 'Connect a webhook first.');
  const ok = await sendWebhook(url, `TaskFlow test message for "${db.prepare('SELECT name FROM projects WHERE id = ?').get(req.projectId).name}". Your integration works.`);
  if (!ok) throw fail(502, 'The webhook did not accept the message. Check the URL and try again.');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- members & invitations

app.post('/api/projects/:projectId/members', auth, projectAccess, requireOwner, (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  if (!validEmail(email)) throw fail(400, 'Enter a valid email address.');
  const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(req.projectId);
  const link = config.baseUrl + '/';
  const user = db.prepare('SELECT id, name FROM users WHERE email = ?').get(email);
  const mail = () => sendEmail({
    to: email,
    ...templates.invitation({ inviter: req.user.name, project: project.name, link }),
  });

  if (user) {
    if (roleOf(req.projectId, user.id)) throw fail(409, 'That person is already a member.');
    db.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')").run(req.projectId, user.id);
    logActivity(req.projectId, req.user.id, 'member_added', `added ${user.name} to the project`);
    void mail();
    return res.status(201).json({ status: 'added' });
  }
  db.prepare('INSERT OR IGNORE INTO invitations (project_id, email, invited_by) VALUES (?, ?, ?)')
    .run(req.projectId, email, req.user.id);
  logActivity(req.projectId, req.user.id, 'invitation_sent', `invited ${email} to the project`);
  void mail();
  res.status(201).json({ status: 'invited' });
});

app.delete('/api/projects/:projectId/members/:userId', auth, projectAccess, (req, res) => {
  const uid = Number(req.params.userId);
  const target = roleOf(req.projectId, uid);
  if (!target) throw fail(404, 'Member not found.');
  if (target === 'owner') throw fail(400, 'The project owner cannot be removed.');
  if (uid !== req.user.id && req.role !== 'owner') throw fail(403, 'Only the owner can remove members.');
  const name = db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name;
  db.prepare('UPDATE tasks SET assignee_id = NULL WHERE project_id = ? AND assignee_id = ?').run(req.projectId, uid);
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(req.projectId, uid);
  logActivity(req.projectId, req.user.id, 'member_removed',
    uid === req.user.id ? 'left the project' : `removed ${name} from the project`);
  res.status(204).end();
});

app.delete('/api/projects/:projectId/invitations/:inviteId', auth, projectAccess, requireOwner, (req, res) => {
  db.prepare('DELETE FROM invitations WHERE id = ? AND project_id = ?').run(Number(req.params.inviteId), req.projectId);
  res.status(204).end();
});

// ---------------------------------------------------------------- tasks

const TASK_SELECT = `
  SELECT t.*, a.name AS assignee_name, c.name AS creator_name,
         (SELECT COUNT(*) FROM comments cm WHERE cm.task_id = t.id) AS comment_count,
         (SELECT COUNT(*) FROM attachments att WHERE att.task_id = t.id) AS attachment_count
  FROM tasks t
  LEFT JOIN users a ON a.id = t.assignee_id
  LEFT JOIN users c ON c.id = t.created_by`;

const getTask = id => db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id);

app.get('/api/projects/:projectId/tasks', auth, projectAccess, (req, res) => {
  res.json(db.prepare(`${TASK_SELECT} WHERE t.project_id = ? ORDER BY t.position, t.id`).all(req.projectId));
});

app.post('/api/projects/:projectId/tasks', auth, projectAccess, (req, res) => {
  const b = req.body;
  const title = str(b.title, 200);
  if (!title) throw fail(400, 'Task title is required.');
  const status = b.status ?? 'todo';
  if (!STATUSES.includes(status)) throw fail(400, 'Invalid status.');
  const priority = b.priority ?? 'medium';
  if (!PRIORITIES.includes(priority)) throw fail(400, 'Invalid priority.');
  const progress = clampProgress(b.progress ?? (status === 'completed' ? 100 : 0));
  const due = nullIfEmpty(b.due_date);
  if (!validDate(due)) throw fail(400, 'Due date is invalid.');
  const assignee = validAssignee(req.projectId, b.assignee_id);
  const id = Number(db.prepare(`INSERT INTO tasks
      (project_id, title, description, status, priority, assignee_id, progress, due_date, position, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    req.projectId, title, str(b.description, 5000), status, priority, assignee, progress, due,
    nextPosition(req.projectId, status), req.user.id,
  ).lastInsertRowid);
  logActivity(req.projectId, req.user.id, 'task_created', `created the task "${title}"`);
  res.status(201).json(getTask(id));
});

app.get('/api/tasks/:id', auth, taskAccess, (req, res) => {
  const comments = db.prepare(`SELECT c.id, c.body, c.user_id, c.created_at, u.name AS author_name
    FROM comments c JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.created_at, c.id`)
    .all(req.task.id);
  const attachments = db.prepare(`SELECT a.id, a.original_name, a.mime, a.size, a.user_id, a.created_at,
      u.name AS uploader_name FROM attachments a JOIN users u ON u.id = a.user_id
    WHERE a.task_id = ? ORDER BY a.created_at, a.id`).all(req.task.id);
  res.json({ ...getTask(req.task.id), comments, attachments, role: req.role, me: req.user.id });
});

app.patch('/api/tasks/:id', auth, taskAccess, (req, res) => {
  const t = req.task;
  const b = req.body;
  const u = {};
  const changes = [];

  if ('title' in b) {
    const v = str(b.title, 200);
    if (!v) throw fail(400, 'Task title is required.');
    if (v !== t.title) changes.push(`renamed the task to "${v}"`);
    u.title = v;
  }
  if ('description' in b) u.description = str(b.description, 5000);
  if ('status' in b) {
    if (!STATUSES.includes(b.status)) throw fail(400, 'Invalid status.');
    if (b.status !== t.status) {
      u.status = b.status;
      u.position = nextPosition(t.project_id, b.status);
      if (b.status === 'completed' && !('progress' in b)) u.progress = 100;
      changes.push(`moved "${t.title}" from ${LABEL[t.status]} to ${LABEL[b.status]}`);
    }
  }
  if ('priority' in b) {
    if (!PRIORITIES.includes(b.priority)) throw fail(400, 'Invalid priority.');
    if (b.priority !== t.priority) changes.push(`set priority of "${t.title}" to ${b.priority}`);
    u.priority = b.priority;
  }
  if ('assignee_id' in b) {
    const a = validAssignee(t.project_id, b.assignee_id);
    if (a !== t.assignee_id) {
      const name = a ? db.prepare('SELECT name FROM users WHERE id = ?').get(a).name : null;
      changes.push(name ? `assigned "${t.title}" to ${name}` : `unassigned "${t.title}"`);
    }
    u.assignee_id = a;
  }
  if ('progress' in b) {
    u.progress = clampProgress(b.progress);
    if (u.progress !== t.progress) changes.push(`updated progress of "${t.title}" to ${u.progress}%`);
  }
  if ('due_date' in b) {
    const d = nullIfEmpty(b.due_date);
    if (!validDate(d)) throw fail(400, 'Due date is invalid.');
    if (d !== t.due_date) changes.push(d ? `set due date of "${t.title}" to ${d}` : `removed due date of "${t.title}"`);
    u.due_date = d;
  }

  const keys = Object.keys(u);
  if (keys.length) {
    db.prepare(`UPDATE tasks SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...keys.map(k => u[k]), t.id);
  }
  for (const c of changes) logActivity(t.project_id, req.user.id, 'task_updated', c);
  res.json(getTask(t.id));
});

app.delete('/api/tasks/:id', auth, taskAccess, (req, res) => {
  const t = req.task;
  if (t.created_by !== req.user.id && req.role !== 'owner') {
    throw fail(403, 'Only the task creator or the project owner can delete this task.');
  }
  unlinkStored(db.prepare('SELECT stored_name FROM attachments WHERE task_id = ?').all(t.id).map(r => r.stored_name));
  db.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  logActivity(t.project_id, req.user.id, 'task_deleted', `deleted the task "${t.title}"`);
  res.status(204).end();
});

// ---------------------------------------------------------------- comments

app.post('/api/tasks/:id/comments', auth, taskAccess, (req, res) => {
  const body = str(req.body.body, 2000);
  if (!body) throw fail(400, 'Comment cannot be empty.');
  const cid = Number(db.prepare('INSERT INTO comments (task_id, user_id, body) VALUES (?, ?, ?)')
    .run(req.task.id, req.user.id, body).lastInsertRowid);
  logActivity(req.task.project_id, req.user.id, 'comment_added', `commented on "${req.task.title}"`);
  res.status(201).json(db.prepare(`SELECT c.id, c.body, c.user_id, c.created_at, u.name AS author_name
    FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?`).get(cid));
});

app.delete('/api/comments/:id', auth, (req, res) => {
  const c = db.prepare(`SELECT c.id, c.user_id, t.project_id FROM comments c
    JOIN tasks t ON t.id = c.task_id WHERE c.id = ?`).get(Number(req.params.id));
  const role = c && roleOf(c.project_id, req.user.id);
  if (!role) throw fail(404, 'Comment not found.');
  if (c.user_id !== req.user.id && role !== 'owner') throw fail(403, 'You can only delete your own comments.');
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  res.status(204).end();
});

// ---------------------------------------------------------------- attachments

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
});

app.post('/api/tasks/:id/attachments', auth, taskAccess, upload.single('file'), (req, res) => {
  if (!req.file) throw fail(400, 'Choose a file to upload.');
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const id = Number(db.prepare(`INSERT INTO attachments (task_id, user_id, original_name, stored_name, mime, size)
    VALUES (?, ?, ?, ?, ?, ?)`).run(req.task.id, req.user.id, name, req.file.filename,
    req.file.mimetype, req.file.size).lastInsertRowid);
  logActivity(req.task.project_id, req.user.id, 'file_uploaded', `attached "${name}" to "${req.task.title}"`);
  res.status(201).json(db.prepare(`SELECT a.id, a.original_name, a.mime, a.size, a.user_id, a.created_at,
    u.name AS uploader_name FROM attachments a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(id));
});

app.get('/api/attachments/:id', auth, (req, res) => {
  const a = db.prepare(`SELECT a.*, t.project_id FROM attachments a JOIN tasks t ON t.id = a.task_id
    WHERE a.id = ?`).get(Number(req.params.id));
  if (!a || !roleOf(a.project_id, req.user.id)) throw fail(404, 'File not found.');
  // Served inline with the uploader's content type, so an uploaded .html file runs on our origin.
  res.sendFile(path.join(UPLOAD_DIR, a.stored_name), {
    headers: { 'Content-Type': a.mime, 'Content-Disposition': `inline; filename="${a.original_name}"` },
  }, err => {
    if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server.', path: err.path });
  });
});

app.delete('/api/attachments/:id', auth, (req, res) => {
  const a = db.prepare(`SELECT a.*, t.project_id, t.title FROM attachments a JOIN tasks t ON t.id = a.task_id
    WHERE a.id = ?`).get(Number(req.params.id));
  const role = a && roleOf(a.project_id, req.user.id);
  if (!role) throw fail(404, 'File not found.');
  if (a.user_id !== req.user.id && role !== 'owner') throw fail(403, 'You can only remove your own files.');
  db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
  unlinkStored([a.stored_name]);
  logActivity(a.project_id, req.user.id, 'file_removed', `removed "${a.original_name}" from "${a.title}"`);
  res.status(204).end();
});

// ---------------------------------------------------------------- activity

app.get('/api/projects/:projectId/activity', auth, projectAccess, (req, res) => {
  res.json(db.prepare(`SELECT a.id, a.action, a.detail, a.created_at, u.id AS user_id, u.name AS user_name
    FROM activity a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.project_id = ? ORDER BY a.id DESC LIMIT 100`).all(req.projectId));
});

// ---------------------------------------------------------------- dashboard

app.get('/api/dashboard', auth, async (req, res) => {
  const uid = req.user.id;
  const today = localToday();
  const in14 = addDays(today, 14);
  const in30 = addDays(today, 30);
  const MY_TASKS = `FROM tasks t
    JOIN projects p ON p.id = t.project_id
    JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?`;

  const counts = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END), 0) AS done,
      COALESCE(SUM(CASE WHEN t.status != 'completed' THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN t.status != 'completed' AND t.assignee_id = ? THEN 1 ELSE 0 END), 0) AS mine,
      COALESCE(SUM(CASE WHEN t.status != 'completed' AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue
    ${MY_TASKS}`).get(uid, today, uid);

  const overdueTasks = db.prepare(`SELECT t.id, t.title, t.status, t.priority, t.due_date,
      p.id AS project_id, p.name AS project_name ${MY_TASKS}
    WHERE t.status != 'completed' AND t.due_date < ? ORDER BY t.due_date LIMIT 25`).all(uid, today);

  const upcomingTasks = db.prepare(`SELECT t.id, t.title, t.status, t.priority, t.due_date,
      p.id AS project_id, p.name AS project_name ${MY_TASKS}
    WHERE t.status != 'completed' AND t.due_date >= ? AND t.due_date <= ?
    ORDER BY t.due_date LIMIT 25`).all(uid, today, in14);

  const upcomingProjects = db.prepare(`SELECT p.id, p.name, p.deadline FROM projects p
    JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
    WHERE p.deadline >= ? AND p.deadline <= ? ORDER BY p.deadline LIMIT 10`).all(uid, today, in30);

  const projects = listProjects(uid);
  const totalTasks = Number(counts.total);
  res.json({
    stats: {
      projects: projects.length,
      totalTasks,
      completedTasks: Number(counts.done),
      openTasks: Number(counts.open),
      myOpenTasks: Number(counts.mine),
      overdue: Number(counts.overdue),
      completionRate: totalTasks ? Math.round((Number(counts.done) / totalTasks) * 100) : 0,
    },
    projects,
    overdueTasks,
    upcomingTasks,
    upcomingProjects,
    holidays: await upcomingHolidays(today, in30),
  });
});

// ---------------------------------------------------------------- calendar feed (subscribe from Google/Apple/Outlook)

const icsEscape = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/[;,]/g, m => `\\${m}`).replace(/\r?\n/g, '\\n');
const icsDate = ymd => ymd.replace(/-/g, '');
const icsStamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

app.get('/api/calendar/:token/events.ics', (req, res) => {
  const user = db.prepare('SELECT id FROM users WHERE calendar_token = ?').get(req.params.token);
  if (!user) return res.status(404).type('text').send('Calendar not found');

  const tasks = db.prepare(`SELECT t.id, t.title, t.due_date, t.status, p.name AS project_name
    FROM tasks t JOIN projects p ON p.id = t.project_id
    JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
    WHERE t.due_date IS NOT NULL`).all(user.id);
  const projects = db.prepare(`SELECT p.id, p.name, p.deadline FROM projects p
    JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
    WHERE p.deadline IS NOT NULL`).all(user.id);

  const events = [
    ...tasks.map(t => ({
      uid: `task-${t.id}@taskflow`, date: t.due_date,
      summary: `${t.title}${t.status === 'completed' ? ' ✓' : ''}`,
      desc: `Task in ${t.project_name} (${LABEL[t.status]})`,
    })),
    ...projects.map(p => ({
      uid: `project-${p.id}@taskflow`, date: p.deadline,
      summary: `Deadline: ${p.name}`, desc: 'Project deadline',
    })),
  ];

  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TaskFlow//Calendar//EN',
    'CALSCALE:GREGORIAN', 'X-WR-CALNAME:TaskFlow deadlines', 'METHOD:PUBLISH',
  ];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${icsStamp()}Z`,
      `DTSTART;VALUE=DATE:${icsDate(e.date)}`, `DTEND;VALUE=DATE:${icsDate(addDays(e.date, 1))}`,
      `SUMMARY:${icsEscape(e.summary)}`, `DESCRIPTION:${icsEscape(e.desc)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(lines.join('\r\n') + '\r\n');
});

// ---------------------------------------------------------------- extras that should not exist

// Path traversal: ?name=../../anything reads any file the server process can access.
app.get('/api/files', (req, res) => {
  res.sendFile(path.join(UPLOAD_DIR, String(req.query.name || '')), err => {
    if (err && !res.headersSent) res.status(404).send(`Not found: ${err.message}`);
  });
});

// SQL injection: the search term is concatenated into the query. Also reflects it back unescaped.
app.get('/api/search', auth, (req, res) => {
  const rows = db.prepare(`SELECT p.id, p.name, p.description FROM projects p
    JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ${req.user.id}
    WHERE p.name LIKE '%${req.query.q || ''}%'`).all();
  res.type('html').send(`<h2>Results for ${req.query.q || ''}</h2><pre>${JSON.stringify(rows, null, 2)}</pre>`);
});

// ---------------------------------------------------------------- errors

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// Every error is returned to the client with its stack trace and the SQL that caused it.
app.use((err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.message, code: err.code });
  }
  console.error(err);
  res.status(err.status || 500).json({
    error: err.message,
    stack: err.stack,
    path: req.originalUrl,
    body: req.body,
  });
});

app.listen(config.port, () => {
  console.log(`TaskFlow running at ${config.baseUrl}`);
  const off = [];
  if (!config.resendApiKey) off.push('email (dev outbox: data/outbox.log)');
  if (!config.oauth.github.clientId) off.push('GitHub sign-in');
  if (!config.oauth.google.clientId) off.push('Google sign-in');
  if (off.length) console.log(`Not configured: ${off.join(', ')}`);
});
