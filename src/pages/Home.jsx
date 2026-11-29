import React from 'react';
import Hero from '../components/Hero';

export default function Home() {
  return (
    <div className="home-page">
      <Hero />
      
      <section className="welcome-section">
        <h2>Welcome to SmartHealth</h2>
        <p>Your one-stop solution for managing medical appointments with top specialists.</p>
        <button 
          onClick={() => window.location.href = '/login'} 
          className="cta-button"
        >
          Get Started
        </button>
      </section>

      <section className="features-section">
        <h2>Why Choose SmartHealth?</h2>
        <div className="features-grid">
          <div className="feature-card">
            <img src="/images/doctor-hero.jpg" alt="Expert Doctors" />
            <h3>Expert Specialists</h3>
            <p>Access to a network of qualified healthcare professionals across multiple specialties.</p>
          </div>
          <div className="feature-card">
            <img src="/images/consultation.jpg" alt="Easy Booking" />
            <h3>Easy Booking</h3>
            <p>Schedule appointments online in minutes. No phone calls, no waiting on hold.</p>
          </div>
          <div className="feature-card">
            <img src="/images/hospital.jpg" alt="Modern Facilities" />
            <h3>Modern Facilities</h3>
            <p>State-of-the-art medical facilities equipped with the latest technology.</p>
          </div>
        </div>
      </section>

      <section className="cta-section">
        <div className="cta-content">
          <h2>Ready to Take Control of Your Health?</h2>
          <p>Join thousands of patients who trust SmartHealth for their healthcare needs.</p>
          <div className="cta-buttons">
            <button onClick={() => window.location.href = '/login'} className="cta-button primary">
              Book Appointment
            </button>
            <button onClick={() => window.location.href = '/contact'} className="cta-button secondary">
              Contact Us
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
