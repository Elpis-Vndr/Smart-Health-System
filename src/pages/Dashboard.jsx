import React, { useState, useEffect } from 'react';

export default function Dashboard({ user }) {
  const [specialists, setSpecialists] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [selectedSpecialist, setSelectedSpecialist] = useState('');
  const [slots, setSlots] = useState([]);
  const [selectedSlot, setSelectedSlot] = useState('');
  const [date, setDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [problemDescription, setProblemDescription] = useState('');
  const [loading, setLoading] = useState(false);


  useEffect(() => {
    fetch('/api/specialists')
      .then(res => res.json())
      .then(setSpecialists);

    fetch('/api/appointments', {
      headers: { 'x-user-id': user.uid, 'x-user-email': user.email }
    })
      .then(res => res.json())
      .then(setAppointments);
  }, [user]);

  const [specialistAvailability, setSpecialistAvailability] = useState([]);

  useEffect(() => {
    if (selectedSpecialist) {
      fetch(`/api/specialists/${selectedSpecialist}/slots`)
        .then(res => res.json())
        .then(data => {
          setSpecialistAvailability(Array.isArray(data) ? data : []);
        })
        .catch(err => {
          console.error('Error fetching all specialist slots:', err);
          setSpecialistAvailability([]);
        });
    } else {
      setSpecialistAvailability([]);
    }
  }, [selectedSpecialist]);

  const getAvailableDays = () => {
    const days = new Set();
    specialistAvailability.forEach(slot => {
      // Skip specific_date slots - they're handled separately
      if (slot.slot_type === 'specific_date') return;
      // Handle new format with days array
      if (slot.days && Array.isArray(slot.days)) {
        slot.days.forEach(d => days.add(d));
      }
      // Handle slot_type shortcuts
      else if (slot.slot_type === 'weekdays') {
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].forEach(d => days.add(d));
      }
      else if (slot.slot_type === 'all_week') {
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].forEach(d => days.add(d));
      }
      // Handle legacy format
      else if (slot.day_of_week) {
        days.add(slot.day_of_week);
      }
    });
    return Array.from(days);
  };

  const getSpecificDates = () => {
    return specialistAvailability
      .filter(slot => slot.slot_type === 'specific_date' && slot.specific_date)
      .map(slot => slot.specific_date);
  };

  const availableDays = getAvailableDays();
  const specificDates = getSpecificDates();

  const isDateAvailable = (dateStr) => {
    if (!dateStr) return false;
    // Check if this exact date has a specific_date slot
    if (specificDates.includes(dateStr)) return true;
    // Check if this day of week has recurring availability
    const day = new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
    return availableDays.includes(day);
  };

  useEffect(() => {
    if (selectedSpecialist && date) {
      fetch(`/api/specialists/${selectedSpecialist}/slots?date=${date}`)
        .then(res => res.json())
        .then(data => {
          setSlots(Array.isArray(data) ? data : []);
        })
        .catch(err => {
          console.error('Error fetching slots:', err);
          setSlots([]);
        });
    } else {
      setSlots([]);
    }
  }, [selectedSpecialist, date]);

  useEffect(() => {
    if (!selectedSlot) {
      setStartTime('');
      setEndTime('');
      return;
    }
    const slot = slots.find(s => String(s.id) === String(selectedSlot));
    if (slot) {
      setStartTime(slot.start_time.slice(0, 5));
      setEndTime(slot.end_time.slice(0, 5));
    }
  }, [selectedSlot, slots]);

  const handleBook = (e) => {
    e.preventDefault();
    if (!selectedSlot) return alert("Please select an available time slot");
    if (!startTime || !endTime) return alert("Please choose a start and end time.");
    
    setLoading(true);
    const slot = slots.find(s => String(s.id) === String(selectedSlot));
    if (!slot) {
      setLoading(false);
      return alert("Selected slot could not be found. Please try again.");
    }

    // Basic client-side validation that chosen times lie within the availability block
    if (startTime < slot.start_time.slice(0, 5) || endTime > slot.end_time.slice(0, 5) || endTime <= startTime) {
      setLoading(false);
      return alert("Please choose a time range within the slot, with end time after start time.");
    }
    
    const profileKey = `profile_${user.uid}`;
    const savedProfile = localStorage.getItem(profileKey);
    const profile = savedProfile ? JSON.parse(savedProfile) : {};
    
    fetch('/api/appointments', {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ 
        specialist_id: selectedSpecialist, 
        date, 
        time: startTime,
        end_time: endTime,
        slot_id: slot.id,
        description: problemDescription,
        phone_number: profile.phoneNumber || '',
      })
    })
      .then(res => res.json().then(data => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) {
          alert(data.error || 'Failed to book appointment. Please try again.');
          return;
        }
        setAppointments([...appointments, data]);
        setSelectedSpecialist('');
        setDate('');
        setSelectedSlot('');
        setStartTime('');
        setEndTime('');
        setProblemDescription('');
      })
      .catch(err => {
        alert('Failed to book appointment. Please try again.');
        console.error('Booking error:', err);
      })
      .finally(() => setLoading(false));
  };

  const requestChange = (id) => {
    const details = prompt("Please enter your preferred new date/time:");
    if (!details) return;
    
    fetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ status: 'change_requested', change_request_details: details })
    }).then(() => {
      setAppointments(appointments.map(a => a.id === id ? { ...a, status: 'change_requested', change_request_details: details } : a));
    });
  };

  const cancelAppointment = (id) => {
    if (!window.confirm("Are you sure you want to cancel this appointment?")) return;
    fetch(`/api/appointments/${id}`, {
      method: 'DELETE',
      headers: { 
        'x-user-id': user.uid,
        'x-user-email': user.email
      }
    }).then(() => {
      setAppointments(appointments.filter(a => a.id !== id));
    });
  };

  const [rescheduleForId, setRescheduleForId] = useState(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleSlots, setRescheduleSlots] = useState([]);
  const [rescheduleSlotId, setRescheduleSlotId] = useState('');
  const [rescheduleStart, setRescheduleStart] = useState('');
  const [rescheduleEnd, setRescheduleEnd] = useState('');
  const [rescheduleAvailability, setRescheduleAvailability] = useState([]);

  const openReschedule = async (apt) => {
    setRescheduleForId(apt.id);
    setRescheduleDate(apt.appointment_date || '');
    setRescheduleSlots([]);
    setRescheduleSlotId('');
    setRescheduleStart('');
    setRescheduleEnd('');

    if (apt.specialist_id) {
      // Load all availability slots for the specialist (not filtered by date)
      const availRes = await fetch(`/api/specialists/${apt.specialist_id}/slots`);
      const availData = await availRes.json();
      setRescheduleAvailability(Array.isArray(availData) ? availData : []);
      
      // Also load slots for the current date
      if (apt.appointment_date) {
        const res = await fetch(`/api/specialists/${apt.specialist_id}/slots?date=${apt.appointment_date}`);
        const data = await res.json();
        setRescheduleSlots(Array.isArray(data) ? data : []);
      }
    }
  };
  
  const getRescheduleAvailableDays = () => {
    const days = new Set();
    rescheduleAvailability.forEach(slot => {
      if (slot.slot_type === 'specific_date') return;
      if (slot.is_holiday) return;
      if (slot.days && Array.isArray(slot.days)) {
        slot.days.forEach(d => days.add(d));
      } else if (slot.slot_type === 'weekdays') {
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].forEach(d => days.add(d));
      } else if (slot.slot_type === 'all_week') {
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].forEach(d => days.add(d));
      } else if (slot.day_of_week) {
        days.add(slot.day_of_week);
      }
    });
    return Array.from(days);
  };
  
  const getRescheduleSpecificDates = () => {
    return rescheduleAvailability
      .filter(slot => slot.slot_type === 'specific_date' && slot.specific_date && !slot.is_holiday)
      .map(slot => slot.specific_date);
  };
  
  const rescheduleAvailableDays = getRescheduleAvailableDays();
  const rescheduleSpecificDates = getRescheduleSpecificDates();

  const isRescheduleDateAvailable = (dateStr) => {
    if (!dateStr) return false;
    // Check if this exact date has a specific_date slot
    if (rescheduleSpecificDates.includes(dateStr)) return true;
    // Check if this day of week has recurring availability
    const day = new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
    return rescheduleAvailableDays.includes(day);
  };

  useEffect(() => {
    if (!rescheduleForId || !rescheduleDate) return;
    const apt = appointments.find(a => String(a.id) === String(rescheduleForId));
    if (!apt?.specialist_id) return;
    fetch(`/api/specialists/${apt.specialist_id}/slots?date=${rescheduleDate}`)
      .then(res => res.json())
      .then(data => setRescheduleSlots(Array.isArray(data) ? data : []));
  }, [rescheduleForId, rescheduleDate, appointments]);

  useEffect(() => {
    if (!rescheduleSlotId) {
      setRescheduleStart('');
      setRescheduleEnd('');
      return;
    }
    const slot = rescheduleSlots.find(s => String(s.id) === String(rescheduleSlotId));
    if (!slot) {
      setRescheduleStart('');
      setRescheduleEnd('');
      return;
    }
    const slotStart = slot.start_time.slice(0, 5);
    const slotEnd = slot.end_time.slice(0, 5);
    
    setRescheduleStart(slotStart);
    const [startH, startM] = slotStart.split(':').map(Number);
    const startMins = startH * 60 + startM;
    const [endH, endM] = slotEnd.split(':').map(Number);
    const slotEndMins = endH * 60 + endM;
    const proposedEndMins = Math.min(startMins + 60, slotEndMins);
    const endHours = Math.floor(proposedEndMins / 60);
    const endMinsRem = proposedEndMins % 60;
    const calculatedEnd = `${String(endHours).padStart(2, '0')}:${String(endMinsRem).padStart(2, '0')}`;
    setRescheduleEnd(calculatedEnd);
  }, [rescheduleSlotId, rescheduleSlots]);

  useEffect(() => {
    if (!rescheduleStart || !rescheduleSlotId || !rescheduleEnd) return;
    const slot = rescheduleSlots.find(s => String(s.id) === String(rescheduleSlotId));
    if (!slot) return;
    
    const slotStart = slot.start_time.slice(0, 5);
    const slotEnd = slot.end_time.slice(0, 5);
    
    if (rescheduleEnd <= rescheduleStart || rescheduleEnd > slotEnd || rescheduleEnd < slotStart) {
      const [startH, startM] = rescheduleStart.split(':').map(Number);
      const startMins = startH * 60 + startM;
      const [endH, endM] = slotEnd.split(':').map(Number);
      const slotEndMins = endH * 60 + endM;
      const proposedEndMins = Math.min(startMins + 60, slotEndMins);
      const endHours = Math.floor(proposedEndMins / 60);
      const endMinsRem = proposedEndMins % 60;
      const newEnd = `${String(endHours).padStart(2, '0')}:${String(endMinsRem).padStart(2, '0')}`;
      setRescheduleEnd(newEnd);
    }
  }, [rescheduleStart, rescheduleSlotId]);

  const submitReschedule = async (apt) => {
    if (!rescheduleDate || !rescheduleSlotId || !rescheduleStart || !rescheduleEnd) {
      alert('Please choose a date, slot, start and end time.');
      return;
    }
    
    const selectedSlot = rescheduleSlots.find(s => String(s.id) === String(rescheduleSlotId));
    if (!selectedSlot) {
      alert('Selected slot not found. Please refresh and try again.');
      return;
    }
    
    const slotStart = selectedSlot.start_time.slice(0, 5);
    const slotEnd = selectedSlot.end_time.slice(0, 5);
    
    if (rescheduleStart < slotStart || rescheduleStart > slotEnd) {
      alert(`Start time must be between ${slotStart} and ${slotEnd}.`);
      return;
    }
    
    if (rescheduleEnd <= rescheduleStart) {
      alert('End time must be after start time.');
      return;
    }
    
    if (rescheduleEnd > slotEnd) {
      alert(`End time cannot be after ${slotEnd}.`);
      return;
    }

    // Step 1: Cancel the old appointment (merges time slots back)
    await fetch(`/api/appointments/${apt.id}`, {
      method: 'DELETE',
      headers: { 
        'x-user-id': user.uid,
        'x-user-email': user.email
      }
    });

    // Step 2: Refresh slots after cancellation (they may have merged/changed)
    const refreshedSlotsRes = await fetch(`/api/specialists/${apt.specialist_id}/slots?date=${rescheduleDate}`);
    const refreshedSlots = await refreshedSlotsRes.json();
    
    // Find the slot that matches our selected time range (in case IDs changed after merge)
    const matchingSlot = refreshedSlots.find(s => {
      const sStart = s.start_time.slice(0, 5);
      const sEnd = s.end_time.slice(0, 5);
      return rescheduleStart >= sStart && rescheduleEnd <= sEnd;
    });
    
    if (!matchingSlot) {
      alert('The selected time slot is no longer available. Please choose a different time.');
      // Refresh the slots in the form
      setRescheduleSlots(refreshedSlots);
      return;
    }

    const profileKey = `profile_${user.uid}`;
    const savedProfile = localStorage.getItem(profileKey);
    const profile = savedProfile ? JSON.parse(savedProfile) : {};

    // Step 3: Create new appointment with the new times (use the refreshed slot ID)
    const res = await fetch('/api/appointments', {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ 
        specialist_id: apt.specialist_id, 
        date: rescheduleDate, 
        time: rescheduleStart,
        end_time: rescheduleEnd,
        slot_id: matchingSlot.id,
        description: apt.description || null,
        phone_number: profile.phoneNumber || '',
      })
    });
    
    const newApt = await res.json();
    if (!res.ok) {
      alert(newApt?.error || 'Failed to create new appointment');
      return;
    }

    // Update appointments list: remove old, add new
    setAppointments([...appointments.filter(a => a.id !== apt.id), newApt]);
    setRescheduleForId(null);
    alert('Appointment rescheduled successfully!');
  };

  return (
    <div style={{ padding: '2rem 0' }}>
      <div className="card booking-form">
        <h3>Book an Appointment</h3>
        <form onSubmit={handleBook}>
          <div className="form-group">
            <label>Select Specialist</label>
            <select 
              value={selectedSpecialist} 
              onChange={(e) => setSelectedSpecialist(e.target.value)}
              style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--border)' }}
              required
            >
              <option value="">Choose a doctor...</option>
              {specialists.map(s => (
                <option key={s.id} value={s.id}>{s.name} ({s.specialty})</option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label>Date</label>
            <input 
              type="date" 
              value={date} 
              onChange={e => setDate(e.target.value)} 
              min={new Date().toISOString().split('T')[0]}
              required 
            />
            {selectedSpecialist && (availableDays.length > 0 || specificDates.length > 0) && (
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                {availableDays.length > 0 && <p style={{ margin: 0 }}>Available on: {availableDays.join(', ')}</p>}
                {specificDates.length > 0 && <p style={{ margin: 0 }}>Special dates: {specificDates.join(', ')}</p>}
              </div>
            )}
            {date && !isDateAvailable(date) && (
              <p style={{ color: 'red', fontSize: '0.8rem', marginTop: '0.25rem' }}>
                The specialist is not available on this date.
              </p>
            )}
          </div>
          {slots.length > 0 && (
            <div className="form-group">
              <label>Available Time Slots</label>
              <select 
                value={selectedSlot} 
                onChange={e => setSelectedSlot(e.target.value)}
                required
              >
                <option value="">Choose a time...</option>
                {slots.map(s => {
                  const bookedInfo = s.booked_times && s.booked_times.length > 0 
                    ? ` (${s.booked_times.length} booking${s.booked_times.length > 1 ? 's' : ''})` 
                    : '';
                  return (
                    <option key={s.id} value={s.id}>
                      {(s.start_time || '').slice(0, 5)} - {(s.end_time || '').slice(0, 5)}{bookedInfo}
                    </option>
                  );
                })}
              </select>
              {selectedSlot && (() => {
                const currentSlot = slots.find(s => String(s.id) === String(selectedSlot));
                const bookedTimes = currentSlot?.booked_times || [];
                return (
                  <>
                    {bookedTimes.length > 0 && (
                      <div style={{ marginTop: '0.75rem', padding: '0.75rem', backgroundColor: '#fef3c7', borderRadius: '6px', fontSize: '0.875rem' }}>
                        <strong>Already booked times on this date:</strong>
                        <ul style={{ margin: '0.5rem 0 0 1rem', padding: 0 }}>
                          {bookedTimes.map((bt, idx) => (
                            <li key={idx}>{(bt.start || '').slice(0,5)} - {(bt.end || '').slice(0,5)}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div style={{ marginTop: '1rem', display: 'flex', gap: '1rem' }}>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Preferred start</label>
                        <input
                          type="time"
                          step="3600"
                          value={startTime || ''}
                          min={currentSlot?.start_time?.slice(0,5)}
                          max={currentSlot?.end_time?.slice(0,5)}
                          onChange={e => {
                            const val = e.target.value;
                            if (val) setStartTime(val);
                          }}
                          required
                        />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Preferred end</label>
                        <input
                          type="time"
                          step="3600"
                          value={endTime || ''}
                          min={currentSlot?.start_time?.slice(0,5)}
                          max={currentSlot?.end_time?.slice(0,5)}
                          onChange={e => {
                            const val = e.target.value;
                            if (val) setEndTime(val);
                          }}
                          required
                        />
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
          {date && selectedSpecialist && slots.length === 0 && (
            <p style={{ color: 'red', fontSize: '0.875rem' }}>No availability on this day.</p>
          )}
          <div className="form-group">
            <label>Describe your problem</label>
            <textarea
              value={problemDescription}
              onChange={e => setProblemDescription(e.target.value)}
              placeholder="Briefly describe the issue or symptoms you are experiencing"
              rows={4}
              style={{ width: '100%', resize: 'vertical', padding: '0.75rem 1rem', borderRadius: 8, border: '1px solid var(--border)', fontFamily: 'inherit', fontSize: '0.95rem' }}
            />
          </div>
          <button type="submit" disabled={loading || !selectedSlot || !isDateAvailable(date)}>{loading ? 'Booking...' : 'Request Appointment'}</button>
        </form>
      </div>

      <h2>My Appointments</h2>
      <div className="appointment-grid">
        {appointments.map(apt => (
          <div key={apt.id} className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className={`badge ${apt.status}`}>{apt.status.replace('_', ' ')}</span>
              <small>
                {apt.appointment_date} @ {apt.appointment_time}
                {apt.appointment_end_time ? ` - ${apt.appointment_end_time}` : ''}
              </small>
            </div>
            <h3>{apt.specialist_name}</h3>
            {apt.description && (
              <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)', marginTop: '0.5rem' }}>
                <strong>Your description:</strong> {apt.description}
              </p>
            )}
            {apt.notes && (
              <div style={{ 
                marginTop: '1rem', 
                padding: '0.75rem', 
                backgroundColor: 'var(--primary)', 
                color: 'white', 
                borderRadius: '4px',
                fontSize: '0.875rem'
              }}>
                <strong>📝 Message from Admin:</strong> {apt.notes}
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
              <button 
                onClick={() => openReschedule(apt)}
                style={{ backgroundColor: '#64748b', fontSize: '0.875rem', width: 'auto' }}
              >
                Reschedule
              </button>
              <button 
                onClick={() => cancelAppointment(apt.id)}
                style={{ backgroundColor: '#ef4444', fontSize: '0.875rem', width: 'auto' }}
              >
                Cancel
              </button>
            </div>

            {String(rescheduleForId) === String(apt.id) && (
              <div style={{ marginTop: '1rem', borderTop: '1px solid var(--border)', paddingTop: '1rem', color: 'black' }}>
                <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                  <label>New date</label>
                  <input 
                    type="date" 
                    value={rescheduleDate} 
                    onChange={e => setRescheduleDate(e.target.value)} 
                    min={new Date().toISOString().split('T')[0]}
                  />
                  {rescheduleForId && rescheduleAvailableDays.length > 0 && (
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                      Available on: {rescheduleAvailableDays.join(', ')}
                    </p>
                  )}
                  {rescheduleDate && !isRescheduleDateAvailable(rescheduleDate) && (
                    <p style={{ color: 'red', fontSize: '0.8rem', marginTop: '0.25rem' }}>
                      The specialist is not available on this date.
                    </p>
                  )}
                </div>
                <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                  <label>Availability block</label>
                  <select value={rescheduleSlotId} onChange={e => setRescheduleSlotId(e.target.value)}>
                    <option value="">Choose a block...</option>
                    {rescheduleSlots.map(s => {
                      const bookedInfo = s.booked_times && s.booked_times.length > 0 
                        ? ` (${s.booked_times.length} booking${s.booked_times.length > 1 ? 's' : ''})` 
                        : '';
                      return (
                        <option key={s.id} value={s.id}>
                          {(s.start_time || '').slice(0,5)} - {(s.end_time || '').slice(0,5)}{bookedInfo}
                        </option>
                      );
                    })}
                  </select>
                </div>
                {rescheduleSlotId && (() => {
                  const selectedSlot = rescheduleSlots.find(s => String(s.id) === String(rescheduleSlotId));
                  const bookedTimes = selectedSlot?.booked_times || [];
                  return selectedSlot ? (
                    <>
                      {bookedTimes.length > 0 && (
                        <div style={{ marginBottom: '0.75rem', padding: '0.75rem', backgroundColor: '#fef3c7', borderRadius: '6px', fontSize: '0.875rem' }}>
                          <strong>Already booked times on this date:</strong>
                          <ul style={{ margin: '0.5rem 0 0 1rem', padding: 0 }}>
                            {bookedTimes.map((bt, idx) => (
                              <li key={idx}>{(bt.start || '').slice(0,5)} - {(bt.end || '').slice(0,5)}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: '1rem' }}>
                        <div className="form-group" style={{ flex: 1, marginBottom: 0 }}>
                          <label>Start</label>
                          <input
                            type="time"
                            step="3600"
                            value={rescheduleStart || ''}
                            min={selectedSlot.start_time.slice(0, 5)}
                            max={selectedSlot.end_time.slice(0, 5)}
                            onChange={e => {
                              const val = e.target.value;
                              if (val) setRescheduleStart(val);
                            }}
                            required
                          />
                        </div>
                        <div className="form-group" style={{ flex: 1, marginBottom: 0 }}>
                          <label>End</label>
                          <input
                            type="time"
                            step="3600"
                            value={rescheduleEnd || ''}
                            min={selectedSlot.start_time.slice(0, 5)}
                            max={selectedSlot.end_time.slice(0, 5)}
                            onChange={e => {
                              const val = e.target.value;
                              if (val) setRescheduleEnd(val);
                            }}
                            required
                          />
                        </div>
                      </div>
                    </>
                  ) : null;
                })()}
                <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1rem' }}>
                  <button 
                    onClick={() => submitReschedule(apt)} 
                    style={{ width: 'auto' }}
                    disabled={!rescheduleSlotId || !isRescheduleDateAvailable(rescheduleDate)}
                  >
                    Confirm Reschedule
                  </button>
                  <button
                    onClick={() => setRescheduleForId(null)}
                    style={{ width: 'auto', backgroundColor: 'transparent', color: 'var(--text-main)', border: '1px solid var(--border)' }}
                  >
                    Cancel
                  </button>
                </div>
                <div style={{ marginTop: '0.5rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  This will cancel your current appointment and create a new one with the selected time.
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
