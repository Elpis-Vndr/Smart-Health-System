import React, { useState } from 'react';
import { apiFetch } from '../api';

export default function Contact() {
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    subject: '',
    message: ''
  });
  const [submitted, setSubmitted] = useState(false);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSending(true);
    setError('');
    
    try {
      const response = await apiFetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      
      const data = await response.json();
      if (response.ok) {
        setSubmitted(true);
      } else {
        setError(data.error || 'Failed to send message');
      }
    } catch (err) {
      setError('Failed to send message. Please try again.');
    } finally {
      setSending(false);
    }
  };

  if (submitted) {
    return (
      <div className="contact-page">
        <div className="contact-success">
          <h2>Thank You!</h2>
          <p>Your message has been received. We'll get back to you within 24-48 hours.</p>
          <button onClick={() => window.location.href = '/'}>Back to Home</button>
        </div>
      </div>
    );
  }

  return (
    <div className="contact-page">
      <div className="contact-header">
        <h1>Contact Us</h1>
        <p>Have questions? We're here to help you with your healthcare needs.</p>
      </div>

      <div className="contact-content">
        <div className="contact-info">
          <div className="info-card">
            <div className="info-icon">📍</div>
            <h3>Our Location</h3>
            <p>Borey Peng Huoth<br />Sangkat Chbar Ampov I<br />Khan Chbar Ampov, Phnom Penh, Cambodia</p>
          </div>
          <div className="info-card">
            <div className="info-icon">📞</div>
            <h3>Phone</h3>
            <p>Main: (555) 123-4567<br />Emergency: (555) 987-6543<br />Mon-Fri: 8AM - 6PM</p>
          </div>
          <div className="info-card">
            <div className="info-icon">✉️</div>
            <h3>Email</h3>
            <p>VARUN KRISHNAN, Myshha - Y11<br />170306@sisc.edu.kh<br /><br />SOM, Katrina Tevi - Y11<br />171048@sisc.edu.kh<br /><br />CHAI, Halyn Yan Yue - Y11</p>
          </div>
          <div className="info-card" style={{ textAlign: 'center' }}>
            <div className="info-icon">📱</div>
            <h3>Scan to Connect</h3>
            <img 
              src="/qr-code.png" 
              alt="QR Code" 
              style={{ 
                width: '150px', 
                height: '150px', 
                margin: '0.5rem auto',
                display: 'block'
              }} 
            />
            <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>Scan for quick access</p>
          </div>
        </div>

        <form className="contact-form" onSubmit={handleSubmit}>
          <h2>Send us a Message</h2>
          <div className="form-group">
            <label htmlFor="name">Full Name</label>
            <input
              type="text"
              id="name"
              name="name"
              value={formData.name}
              onChange={handleChange}
              required
              placeholder="Your name"
            />
          </div>
          <div className="form-group">
            <label htmlFor="email">Email Address</label>
            <input
              type="email"
              id="email"
              name="email"
              value={formData.email}
              onChange={handleChange}
              required
              placeholder="your@email.com"
            />
          </div>
          <div className="form-group">
            <label htmlFor="subject">Subject</label>
            <input
              type="text"
              id="subject"
              name="subject"
              value={formData.subject}
              onChange={handleChange}
              required
              placeholder="How can we help?"
            />
          </div>
          <div className="form-group">
            <label htmlFor="message">Message</label>
            <textarea
              id="message"
              name="message"
              value={formData.message}
              onChange={handleChange}
              required
              rows="5"
              placeholder="Tell us more about your inquiry..."
            />
          </div>
          {error && <p style={{ color: '#ef4444', marginBottom: '1rem' }}>{error}</p>}
          <button type="submit" disabled={sending}>
            {sending ? 'Sending...' : 'Send Message'}
          </button>
        </form>
      </div>
    </div>
  );
}
