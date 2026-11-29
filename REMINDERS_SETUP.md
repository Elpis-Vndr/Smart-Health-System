# SMS and Email Reminders Setup

## Overview
The appointment system now supports SMS and email reminders that are sent 24 hours before approved appointments.

## Configuration

### Email Reminders (using Nodemailer)

Set these environment variables:

```bash
SMTP_HOST=smtp.gmail.com          # Your SMTP server
SMTP_PORT=587                      # SMTP port (587 for TLS)
SMTP_USER=your-email@gmail.com    # Your email address
SMTP_PASS=your-app-password       # Your email password or app password
SMTP_FROM=your-email@gmail.com    # From address (optional, defaults to SMTP_USER)
```

**For Gmail:**
1. Enable 2-factor authentication
2. Generate an "App Password" at https://myaccount.google.com/apppasswords
3. Use the app password as `SMTP_PASS`

### SMS Reminders (using Twilio)

Set these environment variables:

```bash
TWILIO_ACCOUNT_SID=your_account_sid
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_PHONE_NUMBER=+1234567890   # Your Twilio phone number
```

**To get Twilio credentials:**
1. Sign up at https://www.twilio.com
2. Get your Account SID and Auth Token from the dashboard
3. Get a phone number from Twilio

## How It Works

- Reminders are checked every hour
- Only approved appointments receive reminders
- Reminders are sent 23-25 hours before the appointment time
- Each appointment only receives one reminder (tracked by `reminder_sent` flag)
- If email or SMS is not configured, that service is skipped (no errors)

## Patient Phone Numbers

Patients can add their phone number in their profile page. This phone number is stored with appointments and used for SMS reminders.
