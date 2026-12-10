# TaskFlow

TaskFlow is a web app for organizing personal projects and collaborating with other people.

## Features

- **Accounts & sessions** – register, sign in and sign out. Passwords are hashed with scrypt; sessions use an HTTP-only cookie.
- **Personal dashboard** – active projects, open/overdue task counts, completion rate, overdue tasks, upcoming deadlines (14 days) and per-project progress.
- **Projects** – name, description, deadline, edit and delete (owner only).
- **Members & invitations** – invite by email. Existing users are added immediately; unknown emails get a pending invitation that is applied automatically when that person signs up.
- **Kanban board** – four columns: *To Do*, *In Progress*, *Under Review*, *Completed*. Drag a task to another column, or change its status in the task dialog.
- **Tasks** – title, description, priority (low / medium / high / urgent), assignee, due date and a progress slider. Completing a task sets progress to 100%.
- **Comments** – discuss any task; authors and project owners can delete comments.
- **File attachments** – upload up to 10 MB per file, download or remove them (uploader and owner only).
- **Activity feed** – every change (task moves, edits, comments, uploads, membership changes) is recorded with who made it.

### Permissions

| Action | Owner | Member |
| --- | :---: | :---: |
| View project, board, comments, files | ✓ | ✓ |
| Create / edit / move tasks, comment, upload | ✓ | ✓ |
| Delete a task | ✓ | only tasks they created |
| Edit or delete the project | ✓ | ✗ |
| Invite / remove members, cancel invitations | ✓ | ✗ (members can leave) |
| Delete a comment or file | ✓ | only their own |

Users who are not members of a project receive a "not found" response for it.

## Tech stack

- **Server:** Node.js 22.13+ (uses the built-in `node:sqlite` module), Express 5, Multer
- **Database:** SQLite, stored in `data/taskflow.db` (created automatically)
- **Frontend:** vanilla JavaScript single-page app and modern CSS — no build step

## Getting started

```bash
npm install
npm start
```

Then open <http://localhost:3000>.

Environment variables (optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` | Location of the SQLite database and uploaded files |

To back up TaskFlow, copy the `data/` folder.

## Project layout

```
server/
  db.js        database connection and schema
  index.js     REST API, auth, permissions, file handling
public/
  index.html   app shell
  styles.css   design system and layout
  app.js       SPA: auth, dashboard, projects, kanban board, task dialog
data/          created at runtime (database + uploads)
```

## API overview

All endpoints live under `/api` and return JSON.

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET /api/dashboard`
- `GET|POST /api/projects`, `GET|PATCH|DELETE /api/projects/:id`
- `POST /api/projects/:id/members`, `DELETE /api/projects/:id/members/:userId`, `DELETE /api/projects/:id/invitations/:inviteId`
- `GET|POST /api/projects/:id/tasks`, `GET|PATCH|DELETE /api/tasks/:id`
- `POST /api/tasks/:id/comments`, `DELETE /api/comments/:id`
- `POST /api/tasks/:id/attachments` (multipart, field `file`), `GET|DELETE /api/attachments/:id`
- `GET /api/projects/:id/activity`
- `GET /api/config`, `GET|PATCH /api/account`, `POST /api/account/password`, `GET|DELETE /api/account/sessions[/:id]`
- `POST /api/auth/verify`, `POST /api/auth/resend-verification`, `POST /api/auth/forgot`, `POST /api/auth/reset`
- `GET /api/auth/oauth/:provider/start`, `GET /api/auth/oauth/:provider/callback`
- `PATCH /api/projects/:id/integrations`, `POST /api/projects/:id/integrations/test`
- `GET /api/calendar/:token/events.ics` (calendar subscription feed)

## Account & login

- Email confirmation on sign-up; unconfirmed accounts see a banner and can resend the email.
- Forgot / reset password. Reset links are single-use and expire after one hour; a reset signs out every device.
- Login is rate-limited (8 failed attempts per email per 15 minutes) and returns the same error for unknown emails and wrong passwords.
- "Keep me signed in" chooses a 30-day cookie; otherwise the session ends when the browser closes (12-hour server limit).
- Sessions are stored as SHA-256 hashes. The account page lists signed-in devices and lets you revoke any of them.

## Third-party integrations

Every integration is optional. Without its key, the feature is disabled or falls back to a development mode.

| Integration | Used for | Setup |
| --- | --- | --- |
| **GitHub OAuth** | "Continue with GitHub" sign-in and account linking | Create an OAuth App; callback URL `BASE_URL/api/auth/oauth/github/callback`. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`. |
| **Google OAuth** | "Continue with Google" sign-in and account linking | Create an OAuth client; redirect URI `BASE_URL/api/auth/oauth/google/callback`. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. |
| **Resend** | Confirmation, password-reset and invitation emails | Set `RESEND_API_KEY` and `EMAIL_FROM` (a verified sender). Without a key, emails go to `data/outbox.log`. |
| **Nager.Date** | Public holidays on the dashboard | Free, no key. Set `HOLIDAY_COUNTRY` (ISO code, default `US`) or leave empty to turn off. |
| **Slack / Discord / Teams / Zapier** | Project notifications (task changes, comments, uploads, members) | Owner pastes an incoming-webhook URL on the project page. Only HTTPS URLs on these hosts are accepted. |
| **Google / Apple / Outlook calendar** | Read-only deadline feed | Generate a link on the account page and add it as a calendar from URL. |

Notes:
- Chat notifications include task titles and member names, so only connect channels that should see them.
- Social sign-in does not auto-link to an existing account that has an unverified password. This blocks someone from pre-registering your address and taking over the login.

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:3000` | Public URL used in emails and OAuth redirects. Use `https://` in production; this also turns on `Secure` cookies. |
| `RESEND_API_KEY`, `EMAIL_FROM` | unset | Transactional email |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | unset | GitHub sign-in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset | Google sign-in |
| `HOLIDAY_COUNTRY` | `US` | Holiday calendar (empty = off) |

## This file was entirely vibe coded (Haiku 4.5), here is the prompt
I want a website called TaskFlow that helps people organize their personal projects and collaborate with other people.

When someone visits the website, they should be able to create an account and access their personal dashboard.

Users should be able to create projects, give them descriptions, set deadlines and invite other people to participate. Each project should have its own page where members can create tasks, assign them to people, set priorities and update their progress.

I would like tasks to be displayed in columns such as "To Do", "In Progress", "Under Review" and "Completed". Users should be able to move tasks between these columns easily.

I also want people to be able to comment on tasks, attach files and see who made changes to a project.

The main dashboard should show ongoing projects, upcoming deadlines, overdue tasks and general progress statistics.

The website should look modern, clean and professional. I want something that feels like a real commercial productivity platform, not a basic school project.
