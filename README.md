# 🏥 SmartHealth System

**SmartHealth** is a full-stack healthcare management platform that connects patients with medical specialists through a unified, modern web interface.

It supports appointment scheduling, real-time status management, doctor availability tracking, and administrative control — all with secure Firebase authentication.

---

## 🌟 Key Features

### 👩‍⚕️ For Patients

* Browse available specialists and their schedules
* Book, reschedule, or cancel appointments
* Receive appointment reminders via email/SMS
* Manage your personal profile (name, phone, etc.)
* View appointment status and notes from admins

### 🩺 For Doctors

* Calendar of the appointments booked with them; approve or reject them
* See and update health records **only for patients assigned to them**
* Full history of every record entry (who changed what, and when)

### 🧑‍💼 For Administrators

* **Admin Dashboard** with real-time management tools
* Approve or reject patient appointment requests, add notes
* Register doctors (with their login email) and set their availability
* Register patients ahead of their first sign-in
* Assign doctors to patients, and end assignments
* Manage user accounts: deactivate, reactivate, grant or remove admin rights
* Read the audit log of sign-ins, record access and changes

### 🧠 System Features

* Firebase sign-in, verified on the server, exchanged for a server session
  (HttpOnly cookie, CSRF protection, expiry, sign-in rate limit)
* One permission table for every route, plus per-record checks
* Audit log and in-app notifications
* Three interchangeable storage modes: JSON files, Redis, PostgreSQL
* Validation and double-booking prevention, safe under concurrent requests
* Optional email/SMS reminders for upcoming appointments
* Dark/Light mode toggle (persistent via `localStorage`)

---

## 🧰 Tech Stack

| Layer             | Technology                                   |
| ----------------- | -------------------------------------------- |
| **Frontend**      | React + Vite                                 |
| **Backend**       | Node.js + Express                            |
| **Database**      | JSON files, Redis or PostgreSQL              |
| **Auth**          | Firebase sign-in + server sessions           |
| **Styling**       | CSS Variables + Inline Styles                |
| **Notifications** | Email + SMS reminders                        |
| **Deployment**    | Vercel (frontend) + Render/Railway (backend) |

---

## 🗂️ Project Structure

```
SmartHealthSystem/
├── backend/
│   ├── server.js                  # Express API: every route, reminders, startup
│   ├── auth.js                    # Verifies Firebase ID tokens (signature + claims)
│   ├── session.js                 # Server sessions, cookies, CSRF, rate limiting
│   ├── permissions.js             # Permission table and per-record access checks
│   ├── repo/documents.js          # Users, patients, assignments, records, audit,
│   │                              #   notifications, sessions in JSON files / Redis
│   ├── repo/postgres.js           # The same, in PostgreSQL tables
│   ├── schema.sql                 # Postgres schema, applied automatically at start
│   ├── store.js                   # JSON-file / Redis document storage
│   ├── reminders.js               # Email and SMS reminder templates
│   ├── html.js                    # HTML escaping for outgoing emails
│   ├── *.json                     # Seed data (specialists, slots, admins, ...)
│   ├── api.test.js, store.test.js # Automated tests
│   └── api-harness.js             # Test helpers (fake key server, signed tokens)
│
├── src/
│   ├── api.js                     # Session sign-in/out and apiFetch (CSRF, renewal)
│   ├── firebase.js                # Firebase configuration (uses .env)
│   ├── App.jsx, main.jsx          # Routes and entry point
│   ├── components/                # Navbar, Notifications, AdminAccess, ...
│   ├── pages/                     # Home, Login, Dashboard, Profile, Contact,
│   │                              #   AdminPanel, DoctorDashboard
│   └── styles.css                 # Global styles and themes
│
├── dist/                          # Built front end (npm run build)
├── Dockerfile, docker-compose.yml # Single image + Redis
├── .env.example                   # Every setting, documented
└── REMINDERS_SETUP.md             # Email/SMS reminder setup
```

---

## ⚙️ Installation & Setup

### 1️⃣ Clone the repository

```bash
git clone https://github.com/yourusername/SmartHealthSystem.git
cd SmartHealthSystem
```

### 2️⃣ Install dependencies

```bash
npm install
```

### 3️⃣ Configure environment variables

Create a `.env` file in the project root:

```bash
# Firebase credentials
VITE_FIREBASE_API_KEY=you_firebase_api_key
VITE_FIREBASE_AUTH_DOMAIN=your_firebase_auth_domain
VITE_FIREBASE_PROJECT_ID=your_firebase_project
VITE_FIREBASE_STORAGE_BUCKET=your_firebase_storage_bucket
VITE_FIREBASE_MESSAGING_SENDER_ID=your_firebase_messaging_sender_id
VITE_FIREBASE_APP_ID=your_firebase_app_id
```

---

## 🧩 Running the Application

In your Firebase project, enable **Email/Password** (and optionally **Google**)
sign-in, then put its web config in `.env` (copy `.env.example`). The server
verifies sign-ins against `VITE_FIREBASE_PROJECT_ID` (or `FIREBASE_PROJECT_ID`).

**One process (API + built app):**

```bash
npm run build && npm run server     # or: npm start
```

Then open **http://localhost:3000**.

**Development with hot reload:** run `npm run server` (API on port 3000) and,
in a second terminal, `npm run dev`, then open **http://localhost:5000**.
Vite forwards `/api` to port 3000.

**First admin:** sign up with an email listed in `backend/admins.json` (or add
yours there), then verify the email from the Profile page. Admin and doctor
rights are only granted to verified email addresses. For a quick local demo
you can set `ALLOW_UNVERIFIED_ROLE_EMAILS=true`; never do that in production.

**Tests:** `npm test`. To also run the API tests against PostgreSQL, point
`TEST_DATABASE_URL` at a server where the tests may create databases:

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
```

---

## 🌙 Dark Mode

SmartHealth includes a persistent dark/light theme toggle located in the **Navbar**.

* Click the **Dark/Light** button to toggle.
* Preference is saved in `localStorage`.
* The class `theme-dark` is applied to `<body>` dynamically.

---

## 🔒 Sign-in, Sessions and Permissions

### Lifecycle

1. The user signs in with Firebase in the browser.
2. The browser sends the Firebase ID token once to `POST /api/session`.
3. The server verifies the token: RS256 signature against Google's published
   keys, audience and issuer for this Firebase project, expiry.
4. The server creates its own session and returns it as a cookie:
   `HttpOnly; Secure; SameSite=Strict; Path=/api`. Any session the browser
   already had is destroyed first and a new random id is issued, so a session
   id planted before sign-in is useless (session fixation).
5. Each request loads the account (blocked if **deactivated**) and works out
   the role: **admin** (verified email in the admin list), **doctor** (verified
   email matches a doctor's login email) or **patient**.
6. Every protected route checks a named permission, and record routes also
   check the specific record (own record, or an actively assigned patient).

Sessions end after `SESSION_IDLE_MINUTES` (30) without activity and after
`SESSION_ABSOLUTE_HOURS` (8) regardless. Activity renews the idle window; the
browser re-establishes an expired session from the Firebase sign-in
automatically. **Sign-out** (`DELETE /api/session`) deletes the session on the
server. Deactivating an account deletes all of its sessions immediately.

Requests that change data must send the session's CSRF token in the
`X-CSRF-Token` header (the front end does this in `src/api.js`). Sign-in
attempts are limited per client IP (`LOGIN_RATE_MAX` per
`LOGIN_RATE_WINDOW_MINUTES`). Sign-ins, failed sign-ins, logouts, record reads
and changes, assignments and account changes are written to the audit log.

### Roles and permissions

Defined once in `backend/permissions.js`.

| Permission | Patient | Doctor | Admin |
| --- | --- | --- | --- |
| Book, view, cancel own appointments | Yes | Yes | Yes |
| View own health record | Yes | Yes | Yes |
| See own calendar, approve/reject own appointments | No | Yes | Yes (all) |
| View assigned patients and their records | No | Yes, assigned only | Read-only, by policy\* |
| Add medical information | No | Yes, assigned only | No, unless policy allows\* |
| Register patients | No | No | Yes |
| Register doctors, set availability | No | No | Yes |
| Assign doctors to patients | No | No | Yes |
| Manage user accounts (deactivate, admin rights) | No | No | Yes |
| View audit log | No | No | Yes, can be limited\* |

\* `ADMIN_CAN_VIEW_PATIENT_RECORDS` (default `true`),
`ADMIN_CAN_EDIT_MEDICAL_RECORDS` (default `false`), `AUDIT_LOG_ADMINS`
(comma-separated emails; empty means all admins).

A doctor sees the appointments booked with them (to run their calendar), but
health records only for patients an admin has assigned to them.

### Data model

| Entity | Holds | JSON/Redis | Postgres |
| --- | --- | --- | --- |
| Users | Firebase uid, email, account status, role, last sign-in | `users.json` | `users` |
| Doctors | Name, specialty, login email, qualifications | `specialists.json` | `specialists` |
| Patients | Name, phone, date of birth | `user_profiles.json` | `patients` |
| Doctor assignments | Doctor, patient, status, who/when assigned and ended | `doctor_assignments.json` | `doctor_assignments` |
| Medical records | Append-only entries by authorised doctors | `medical_records.json` | `medical_records` |
| Appointments | Scheduling, status, notes | `appointments.json` | `appointments` |
| Availability | Weekly, daily or single-date slots, holidays | `availability_slots.json` | `availability_slots` |
| Audit log | Who did what to which record, when, from where | `audit_log.json` (newest 10,000) | `audit_log` (all) |
| Notifications | Assignment and appointment updates | `notifications.json` | `notifications` |
| Sessions | Hashed session id, CSRF token, timestamps | `sessions.json` | `sessions` |

Postgres tables are created or extended automatically from
`backend/schema.sql` when the server starts with `USE_DATABASE=true`; an old
`health_statistics` table is copied into `medical_records` once. Runtime JSON
files with personal data are git-ignored.

### API Overview

| Method | Endpoint | Who |
| --- | --- | --- |
| POST / GET / DELETE | `/api/session` | Sign in with a Firebase token / current session / sign out |
| GET | `/api/user/role` | Signed in |
| GET, POST | `/api/user/profile` | Own profile |
| GET | `/api/specialists`, `/api/specialists/:id/slots` | Public (no doctor emails) |
| PATCH | `/api/specialists/:id` | Admin, or the doctor for their own notes |
| GET, POST, DELETE | `/api/admin/specialists[/:id]` | Admin |
| POST, DELETE | `/api/admin/specialists/:id/slots`, `/api/admin/slots/:id` | Admin |
| GET, POST | `/api/appointments` | Own (admin: all) / book |
| PATCH, DELETE | `/api/appointments/:id` | Owner, the appointment's doctor, admin |
| GET | `/api/doctor/appointments`, `/api/doctor/patients` | Doctor |
| GET, POST | `/api/health-stats/:userId` | Record access rules above |
| GET | `/api/patients/:userId/records` | Record history, same rules |
| GET, POST | `/api/admin/users`, `/api/admin/users/:id/status` | Admin |
| POST | `/api/admin/promote`, `/api/admin/demote` | Admin |
| GET, POST | `/api/admin/patients` | Admin |
| GET, POST | `/api/admin/assignments`, `/api/admin/assignments/:id/end` | Admin |
| GET | `/api/admin/audit-log` | Admin |
| GET, POST | `/api/notifications`, `/api/notifications/:id/read` | Own |
| POST | `/api/contact` | Public |
| GET | `/api/health` | Public health check |

---

## 🩺 Appointment Lifecycle

1. **Patient** requests appointment → status `pending`
2. **Admin** reviews and:

   * Approves → status `approved`
   * Rejects → status `rejected`
3. Booked times are shown as taken when patients pick a slot; slots themselves
   are never split or rewritten
4. If a patient moves an approved appointment, it goes back to `pending`
5. 24 hours and again 1 to 3 hours before an approved appointment, reminders
   are sent (email/SMS), in every storage mode

---

## 📦 Deployment

### Front end hosted separately (Vercel / Netlify / Firebase Hosting)

Set `SERVE_STATIC=false` on the API server so it serves only `/api`. The
front end calls `/api/...` on its own origin, and session cookies are
`SameSite=Strict`, so the static host must forward `/api/*` to the API server
(a rewrite or proxy rule), keeping the app and API on one site.

### Backend (Render / Railway)

* Set `FIREBASE_PROJECT_ID` (or the `VITE_FIREBASE_*` values) and the other
  settings from `.env.example`.
* Serve over HTTPS (session cookies are `Secure`) and set `TRUST_PROXY=1`
  behind the platform's proxy.
* Start command:

  ```bash
  node backend/server.js
  ```

### 🐳 Docker (single image + Redis)

The whole system — Express API and the built React app — ships as one image,
with Redis as the datastore.

```bash
cp .env.example .env      # fill in the VITE_FIREBASE_* values (and FIREBASE_PROJECT_ID)
docker compose up -d --build
docker compose ps
curl localhost:3000/api/health
```

`/api/health` reports which storage backend is live:

```json
{ "ok": true, "backend": "redis", "redisConfigured": true, "authConfigured": true }
```

Things worth knowing:

- **Firebase config is baked in at build time.** Vite inlines `VITE_FIREBASE_*`,
  so those values are build args, not runtime env vars. Changing them requires
  a rebuild (`docker compose up -d --build`).
- **Redis stores each collection as one JSON document** under `smarthealth:*`
  keys (`smarthealth:specialists.json`, and so on). On first boot against an
  empty Redis, the committed JSON files in `backend/` seed it, so the app starts
  with its existing specialists and slots.
- **Data survives restarts** through the `redis-data` volume, with AOF enabled.
- **Without `REDIS_URL`** the server falls back to the JSON files as before —
  which is ephemeral inside a container.
- **Postgres still works**: setting `USE_DATABASE=true` plus `DATABASE_URL`
  takes precedence over both Redis and the files.
- If Redis is configured but unreachable, the server **exits** rather than
  silently writing to throwaway container files.

#### CI/CD

`.github/workflows/docker-build-deploy.yml` builds the image on every push and
pull request, and pushes to GHCR (`ghcr.io/<owner>/<repo>`) on `main` and on
version tags. Pull requests build but never push.

Set these as **repository variables** (Settings → Secrets and variables →
Actions → Variables) so they reach the image build:

`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`,
`VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`,
`VITE_FIREBASE_APP_ID`

Secrets with the same names are also accepted.

Deployment is **skipped automatically** until you configure:

| Name | Type | Meaning |
| --- | --- | --- |
| `DEPLOY_HOST` | secret | SSH host of the target server |
| `DEPLOY_USER` | secret | SSH user |
| `DEPLOY_SSH_KEY` | secret | private key with access to that host |
| `DEPLOY_PATH` | variable | directory on the server containing `docker-compose.yml` |

The server needs Docker installed and the repo checked out once (for
`docker-compose.yml`). The workflow logs in to GHCR, pulls the new tag, and runs
`docker compose up -d`.

---

## 🧑‍💻 Authors

**ElpisVndr**
Built with ❤️ using React and Express.
Developed for modern, digital-first healthcare management.

---

## 🪪 License

This project is licensed under the **GNU General Public License v3.0 (GPLv3)**.

You are free to:
- Use, study, and modify the code.
- Distribute copies and derivative works.

Under the following conditions:
- You **must include attribution** to the original author.
- You **must release your modifications** under the same GPLv3 license.

You may not:
- Incorporate this software into a proprietary or closed-source product.

See the [LICENSE](./LICENSE) file for full license text.


---
