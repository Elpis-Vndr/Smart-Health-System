# SmartHealth System

## Overview

SmartHealth is a full-stack healthcare management platform connecting patients with medical specialists. The system enables appointment scheduling, real-time status management, doctor availability tracking, and administrative control. Built with React frontend, Express backend, and Firebase authentication.

Core capabilities:
- Patient features: Browse specialists, book/reschedule/cancel appointments, receive reminders, manage profiles, view health statistics with bar charts
- Doctor features: Calendar view of appointments, patient list, update patient health statistics, view health recommendations
- Admin features: Dashboard for approving appointments, managing specialists, setting availability, promoting users, assign emails to specialists
- System features: Dark/light mode, conflict prevention for time slots, email/SMS reminders, role-based access (admin > doctor > customer)
- Public pages: Home page with feature showcase images, Contact Us page with message form and QR code

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend Architecture
- **Framework**: React 18 with Vite as build tool
- **Routing**: React Router DOM for client-side navigation
- **Styling**: CSS Variables for theming (dark/light mode via `body.theme-dark` class)
- **State Persistence**: localStorage for theme preferences
- **Dev Server**: Runs on port 5000 with proxy to backend API

### Backend Architecture
- **Framework**: Express.js on Node.js
- **API Design**: RESTful JSON API mounted at `/api/*`
- **Database**: PostgreSQL (Neon-backed) - `USE_DATABASE=true` is set
  - Tables: specialists (with email for doctor login), availability_slots, appointments, users, admins, contact_messages, health_statistics
  - Data persists across deployments in both development and production
  - Local JSON files as fallback (specialists.json, appointments.json, availability_slots.json, user_profiles.json)
- **Server Port**: 3000 (Vite proxies `/api` requests here)

### Authentication
- **Provider**: Firebase Authentication
- **Methods**: Email/password login and registration
- **Configuration**: Firebase config via Vite environment variables (`VITE_FIREBASE_*`)

### Notification System
- **Email**: Nodemailer with configurable SMTP (defaults to Gmail)
- **SMS**: Twilio integration (optional)
- **Scheduling**: Reminders sent 24 hours before approved appointments, checked hourly
- **Tracking**: `reminder_sent` flag prevents duplicate notifications

### Build & Deployment
- **Build Command**: `vite build` outputs to `dist/`
- **Production Start**: `npm run start` builds then runs Express server
- **Frontend Hosting**: Firebase Hosting configured with SPA rewrites
- **Backend Hosting**: Designed for Render/Railway deployment

## External Dependencies

### Authentication & Hosting
- **Firebase**: Authentication service and optional static hosting
- Environment variables: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`

### Database
- **PostgreSQL**: Optional production database via `pg` package
- Environment variables: `DATABASE_URL`, `USE_DATABASE=true`

### Email Service
- **Nodemailer**: SMTP-based email delivery
- Environment variables: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`

### SMS Service
- **Twilio**: Optional SMS reminders
- Environment variables: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`

### Key NPM Packages
- `express`: Backend web framework
- `cors`: Cross-origin request handling
- `react`, `react-dom`, `react-router-dom`: Frontend framework and routing
- `firebase`: Authentication SDK
- `pg`: PostgreSQL client
- `nodemailer`: Email sending
- `twilio`: SMS sending
- `vite`, `@vitejs/plugin-react`: Build tooling