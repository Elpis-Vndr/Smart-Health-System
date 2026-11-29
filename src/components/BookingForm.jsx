import React, { useState } from 'react';

export default function BookingForm({ setAppointments }) {
  const [form, setForm] = useState({ name: '', doctor: '', date: '' });
  const [loading, setLoading] = useState(false);

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setLoading(true);
    fetch('/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    })
      .then(res => res.json())
      .then(data => {
        setAppointments(prev => [...prev, data]);
        setForm({ name: '', doctor: '', date: '' });
      })
      .catch(err => console.error(err))
      .finally(() => setLoading(false));
  };

  return (
    <div className="card booking-form">
      <h3 style={{ marginTop: 0, marginBottom: '1.5rem', textAlign: 'center' }}>Book Your Visit</h3>
      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label>Patient Name</label>
          <input 
            name="name" 
            placeholder="e.g. John Doe" 
            value={form.name}
            onChange={handleChange} 
            required 
          />
        </div>
        <div className="form-group">
          <label>Specialist</label>
          <input 
            name="doctor" 
            placeholder="e.g. Dr. Smith (Cardiology)" 
            value={form.doctor}
            onChange={handleChange} 
            required 
          />
        </div>
        <div className="form-group">
          <label>Preferred Date</label>
          <input 
            type="date" 
            name="date" 
            value={form.date}
            onChange={handleChange} 
            required 
          />
        </div>
        <button type="submit" disabled={loading}>
          {loading ? 'Processing...' : 'Confirm Appointment'}
        </button>
      </form>
    </div>
  );
}
