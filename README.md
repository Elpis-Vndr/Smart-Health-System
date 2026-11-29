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

### 🧑‍💼 For Administrators

* **Admin Dashboard** with real-time management tools
* Approve or reject patient appointment requests
* Add, edit, or remove specialists
* Set and modify doctor availability slots
* Add admin notes for appointments
* Promote other users to admin
* View all appointments system-wide

### 🧠 System Features

* Dark/Light mode toggle (persistent via `localStorage`)
* Firebase Authentication (login/logout)
* RESTful API with both JSON-based and PostgreSQL storage
* Robust validation and time-slot conflict prevention
* Automatic merging and freeing of availability ranges
* Optional email/SMS reminders for upcoming appointments

---

## 🧰 Tech Stack

| Layer             | Technology                                   |
| ----------------- | -------------------------------------------- |
| **Frontend**      | React + Vite                                 |
| **Backend**       | Node.js + Express                            |
| **Database**      | PostgreSQL *(optional)* or local JSON files  |
| **Auth**          | Firebase                                     |
| **Styling**       | CSS Variables + Inline Styles                |
| **Notifications** | Email + SMS reminders                        |
| **Deployment**    | Vercel (frontend) + Render/Railway (backend) |

---

## 🗂️ Project Structure

```
SmartHealthSystem/
├── backend/
│   ├── appointments.json          # Stores all booked appointment data
│   ├── availability_slots.json    # Stores time slot availability for each specialist
│   ├── reminders.js               # Sends appointment reminders (email/SMS)
│   ├── server.js                  # Express.js backend for API endpoints
│   └── specialists.json           # Stores specialist details
│
├── dist/                          # Built frontend files (after running npm run build)
│   ├── assets/
│   └── index.html
│
├── src/
│   ├── components/
│   │   ├── AppointmentList.jsx    # Displays a list of booked appointments
│   │   ├── BookingForm.jsx        # Patient booking form component
│   │   ├── Footer.jsx             # Footer section
│   │   ├── Hero.jsx               # Landing page hero section
│   │   ├── Navbar.jsx             # Navigation bar (includes theme toggle)
│   │
│   ├── pages/
│   │   ├── AdminPanel.jsx         # Admin dashboard and management UI
│   │   ├── Dashboard.jsx          # Patient dashboard view
│   │   ├── Home.jsx               # Homepage layout
│   │   ├── Login.jsx              # Login page
│   │   ├── Profile.jsx            # User profile page
│   │
│   ├── App.jsx                    # Main React component
│   ├── firebase.js                # Firebase configuration (uses .env)
│   ├── main.jsx                   # React entry point (Vite mount)
│   ├── styles.css                 # Global styles and themes
│
├── .env                           # Environment variables (Firebase keys, etc.)
├── .gitignore                     # Files and folders ignored by Git
├── firebase.json                  # Firebase hosting/deployment config (if used)
├── index.html                     # Base HTML for the frontend
├── LICENSE                        # Project license
├── package.json                   # Node project configuration
├── package-lock.json              # Dependency lock file
├── README.md                      # Project documentation
├── REMINDERS_SETUP.md             # Instructions for setting up reminder scripts
└── vite.config.js                 # Vite configuration file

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

The server is built with Frontend and Backend so run

```bash
npm run build && npm run server
```

Then in your browser open

```
localhost:5000
```

---

## 🌙 Dark Mode

SmartHealth includes a persistent dark/light theme toggle located in the **Navbar**.

* Click the **Dark/Light** button to toggle.
* Preference is saved in `localStorage`.
* The class `theme-dark` is applied to `<body>` dynamically.

---

## 🧑‍⚕️ API Overview

| Method     | Endpoint                     | Description                    |
| ---------- | ---------------------------- | ------------------------------ |
| **GET**    | `/api/appointments`          | Retrieve all appointments      |
| **POST**   | `/api/appointments`          | Create a new appointment       |
| **PATCH**  | `/api/appointments/:id`      | Update status, notes, or times |
| **DELETE** | `/api/appointments/:id`      | Delete appointment             |
| **GET**    | `/api/specialists`           | List all specialists           |
| **PATCH**  | `/api/specialists/:id`       | Update specialist notes        |
| **POST**   | `/api/admin/specialists`     | Add a new specialist           |
| **DELETE** | `/api/admin/specialists/:id` | Remove a specialist            |
| **POST**   | `/api/admin/promote`         | Promote a user to admin        |
| **GET**    | `/api/user/profile`          | Get current user’s profile     |
| **POST**   | `/api/user/profile`          | Update current user’s profile  |

---

## 🔒 Authentication Flow

SmartHealth uses **Firebase Authentication**.

* The user signs in or registers through Firebase UI.
* Firebase passes the `uid` and `email` to the backend via headers:

  ```
  x-user-id: <firebase uid>
  x-user-email: <user email>
  ```
* Backend validates user identity and assigns role:

  * `admin`
  * `customer` (default)
* Admin users gain access to the Admin Dashboard.

---

## 🩺 Appointment Lifecycle

1. **Patient** requests appointment → status `pending`
2. **Admin** reviews and:

   * Approves → status `approved`
   * Rejects → status `rejected`
3. System updates slot availability automatically
4. 24 hours before appointment, reminders are sent (email/SMS)

---

## 📦 Deployment

### Frontend (Vercel / Netlify)

Open server.js and comment out these two lines at the bottom:

```js
app.use(express.static(path.join(__dirname, "../dist")));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "../dist/index.html"));
});
```

Then run

```bash
npm run build && npm run server
```

### Backend (Render / Railway)

* Add `.env` with Firebase keys.
* Start command:

  ```bash
  node backend/server.js
  ```

### 🐳 Docker (single image + Redis)

The whole system — Express API and the built React app — ships as one image,
with Redis as the datastore.

```bash
cp .env.example .env      # fill in the VITE_FIREBASE_* values
docker compose up -d --build
docker compose ps
curl localhost:3000/api/health
```

`/api/health` reports which storage backend is live:

```json
{ "ok": true, "backend": "redis", "redisConfigured": true }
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
