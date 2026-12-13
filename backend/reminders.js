import nodemailer from 'nodemailer';
import twilio from 'twilio';
import { escapeHtml } from './html.js';

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: process.env.SMTP_PORT === '465',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

export async function sendEmailReminder(to, appointment, isDayOf = false) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log('[Email] Not configured - skipping reminder to', to);
    return false;
  }

  const subjectPrefix = isDayOf ? "TODAY" : "Upcoming";
  const urgencyMessage = isDayOf 
    ? "<p style='color: #dc2626; font-weight: bold;'>Your appointment is TODAY!</p>"
    : "<p>You have an appointment coming up tomorrow:</p>";

  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: `${subjectPrefix} Appointment: ${appointment.specialist_name} - ${appointment.appointment_date}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #2563eb;">SmartHealth Appointment Reminder</h2>
          ${urgencyMessage}
          <div style="background: #f8fafc; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <h3 style="margin-top: 0;">Appointment Details</h3>
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 8px 0; font-weight: bold; width: 120px;">Doctor:</td>
                <td style="padding: 8px 0;">${escapeHtml(appointment.specialist_name)}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; font-weight: bold;">Date:</td>
                <td style="padding: 8px 0;">${escapeHtml(appointment.appointment_date)}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; font-weight: bold;">Time:</td>
                <td style="padding: 8px 0;">${escapeHtml(appointment.appointment_time)}${appointment.appointment_end_time ? ` - ${escapeHtml(appointment.appointment_end_time)}` : ''}</td>
              </tr>
              ${appointment.notes ? `
              <tr>
                <td style="padding: 8px 0; font-weight: bold;">Your Notes:</td>
                <td style="padding: 8px 0;">${escapeHtml(appointment.notes)}</td>
              </tr>
              ` : ''}
              ${appointment.description ? `
              <tr>
                <td style="padding: 8px 0; font-weight: bold;">Description:</td>
                <td style="padding: 8px 0;">${escapeHtml(appointment.description)}</td>
              </tr>
              ` : ''}
            </table>
          </div>
          <p>Please arrive on time. If you need to reschedule or cancel, please do so through your dashboard.</p>
          <p style="color: #64748b; font-size: 12px; margin-top: 30px;">This is an automated reminder from SmartHealth.</p>
        </div>
      `,
    });
    console.log(`[Email] ${isDayOf ? 'Day-of' : '24h'} reminder sent to ${to}`);
    return true;
  } catch (error) {
    console.error('Error sending email reminder:', error);
    return false;
  }
}

export async function sendSMSReminder(phoneNumber, appointment, isDayOf = false) {
  if (!twilioClient || !process.env.TWILIO_PHONE_NUMBER) {
    console.log('[SMS] Not configured - skipping reminder to', phoneNumber);
    return false;
  }

  if (!phoneNumber) {
    return false;
  }

  const prefix = isDayOf ? "TODAY" : "Tomorrow";
  const notesText = appointment.notes ? ` Notes: ${appointment.notes}` : '';

  try {
    await twilioClient.messages.create({
      body: `SmartHealth Reminder: ${prefix} you have an appointment with ${appointment.specialist_name} at ${appointment.appointment_time}.${notesText}`,
      from: process.env.TWILIO_PHONE_NUMBER,
      to: phoneNumber,
    });
    console.log(`[SMS] ${isDayOf ? 'Day-of' : '24h'} reminder sent to ${phoneNumber}`);
    return true;
  } catch (error) {
    console.error('Error sending SMS reminder:', error);
    return false;
  }
}
