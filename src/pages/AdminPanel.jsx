import React, { useState, useEffect } from 'react';

export default function AdminPanel({ user }) {
  const [appointments, setAppointments] = useState([]);
  const [specialists, setSpecialists] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSpecialist, setNewSpecialist] = useState({ name: '', specialty: '', availability_notes: '', email: '' });

  const getPatientName = (apt) => {
    return apt.patient_name || apt.email || apt.customer_id;
  };

  const readJsonSafe = async (res) => {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) return await res.json();
    const text = await res.text();
    return { error: text || `Non-JSON response (HTTP ${res.status})` };
  };

  useEffect(() => {
    fetch('/api/appointments', {
      headers: { 'x-user-id': user.uid, 'x-user-email': user.email }
    })
      .then(res => res.json())
      .then(setAppointments);

    fetch('/api/specialists')
      .then(res => res.json())
      .then(setSpecialists);
  }, [user]);

  const updateStatus = (id, status) => {
    fetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ status })
    }).then(() => {
      setAppointments(appointments.map(a => a.id === id ? { ...a, status } : a));
    });
  };

  const addNote = (id) => {
    const appointment = appointments.find(a => a.id === id);
    const currentNote = appointment?.notes || '';
    const note = prompt("Enter admin note for customer:", currentNote);
    if (note === null) return;
    fetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ notes: note })
    })
    .then(res => res.json())
    .then(() => {
      setAppointments(appointments.map(a => a.id === id ? { ...a, notes: note } : a));
    })
    .catch(err => {
      console.error('Error updating note:', err);
      alert('Failed to update note');
    });
  };

  const updateSpecialistNotes = (id) => {
    const notes = prompt("Update availability notes for this doctor:");
    if (notes === null) return;
    fetch(`/api/specialists/${id}`, {
      method: 'PATCH',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ availability_notes: notes })
    }).then(() => {
      setSpecialists(specialists.map(s => s.id === id ? { ...s, availability_notes: notes } : s));
    });
  };

  const deleteSpecialist = (id) => {
    if (!window.confirm("Are you sure you want to remove this specialist? All their appointments will also be deleted.")) return;
    fetch(`/api/admin/specialists/${id}`, {
      method: 'DELETE',
      headers: { 
        'x-user-id': user.uid,
        'x-user-email': user.email
      }
    }).then(() => {
      setSpecialists(specialists.filter(s => s.id !== id));
    });
  };

  const promoteAdmin = (e) => {
    e.preventDefault();
    const email = prompt("Enter the email of the user you want to make an admin:");
    if (!email) return;
    
    fetch('/api/admin/promote', {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify({ email })
    })
    .then(res => res.json())
    .then(data => {
      if (data.success) alert(data.message);
      else alert(data.error || "Failed to promote user");
    });
  };

  const handleAddSpecialist = (e) => {
    e.preventDefault();
    if (!newSpecialist.name || !newSpecialist.specialty) return;
    
    fetch('/api/admin/specialists', {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-user-id': user.uid,
        'x-user-email': user.email
      },
      body: JSON.stringify(newSpecialist)
    })
    .then(async (res) => {
      const data = await readJsonSafe(res);
      if (!res.ok) throw new Error(data?.error || `Request failed (HTTP ${res.status})`);
      return data;
    })
    .then(data => {
      if (data?.id) {
        setSpecialists([...specialists, data]);
        setNewSpecialist({ name: '', specialty: '', availability_notes: '', email: '' });
        setShowAddForm(false);
        alert("Specialist added successfully");
        return;
      }
      alert("Failed to add specialist: " + (data?.error || "Unknown error"));
    })
    .catch(err => alert("Error: " + err.message));
  };

  const [selectedSpecialistSlots, setSelectedSpecialistSlots] = useState(null);
  const [newSlot, setNewSlot] = useState({ 
    slot_type: 'weekdays', 
    days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    start_time: '09:00', 
    end_time: '17:00',
    specific_date: '',
    is_holiday: false
  });
  const [slots, setSlots] = useState([]);

  const allDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  const handleSlotTypeChange = (type) => {
    let days = [];
    let specific_date = '';
    if (type === 'weekdays') {
      days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    } else if (type === 'all_week') {
      days = [...allDays];
    } else if (type === 'specific_day') {
      days = ['Monday'];
    } else if (type === 'custom') {
      days = [];
    } else if (type === 'specific_date') {
      days = [];
      specific_date = new Date().toISOString().split('T')[0];
    }
    setNewSlot({ ...newSlot, slot_type: type, days, specific_date, is_holiday: false });
  };

  const toggleDay = (day) => {
    const current = newSlot.days || [];
    if (current.includes(day)) {
      setNewSlot({ ...newSlot, days: current.filter(d => d !== day) });
    } else {
      setNewSlot({ ...newSlot, days: [...current, day] });
    }
  };

  const fetchSlots = (specialistId) => {
    fetch(`/api/specialists/${specialistId}/slots`)
      .then(res => res.json())
      .then(setSlots);
    setSelectedSpecialistSlots(specialistId);
  };

  const addSlot = (e) => {
    e.preventDefault();
    if (newSlot.slot_type === 'specific_date') {
      if (!newSlot.specific_date) {
        alert('Please select a date');
        return;
      }
    } else if (!newSlot.days || newSlot.days.length === 0) {
      alert('Please select at least one day');
      return;
    }
    fetch(`/api/admin/specialists/${selectedSpecialistSlots}/slots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-id': user.uid, 'x-user-email': user.email },
      body: JSON.stringify(newSlot)
    })
    .then(res => res.json())
    .then(slot => {
      setSlots([...slots, slot]);
      setNewSlot({ slot_type: 'weekdays', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], start_time: '09:00', end_time: '17:00', specific_date: '', is_holiday: false });
    });
  };

  const deleteSlot = (id) => {
    fetch(`/api/admin/slots/${id}`, {
      method: 'DELETE',
      headers: { 'x-user-id': user.uid, 'x-user-email': user.email }
    }).then(() => {
      setSlots(slots.filter(s => s.id !== id));
    });
  };

  const formatSlotDays = (slot) => {
    if (slot.slot_type === 'specific_date' && slot.specific_date) {
      if (slot.is_holiday) {
        return `Holiday: ${slot.specific_date}`;
      }
      return `Date: ${slot.specific_date}`;
    }
    if (slot.slot_type === 'weekdays') return 'Mon-Fri';
    if (slot.slot_type === 'all_week') return 'All Week';
    if (slot.days && slot.days.length > 0) {
      if (slot.days.length === 7) return 'All Week';
      if (slot.days.length === 5 && 
          slot.days.includes('Monday') && slot.days.includes('Tuesday') && 
          slot.days.includes('Wednesday') && slot.days.includes('Thursday') && 
          slot.days.includes('Friday') && !slot.days.includes('Saturday') && !slot.days.includes('Sunday')) {
        return 'Mon-Fri';
      }
      return slot.days.map(d => d.slice(0, 3)).join(', ');
    }
    if (slot.day_of_week) return slot.day_of_week;
    return 'Unknown';
  };

  return (
    <div style={{ padding: '2rem 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <h1>Admin Dashboard</h1>
        <div style={{ display: 'flex', gap: '1rem' }}>
          <button onClick={() => setShowAddForm(!showAddForm)} style={{ width: 'auto', backgroundColor: '#6366f1' }}>
            {showAddForm ? 'Cancel' : 'Add Specialist'}
          </button>
          <button onClick={promoteAdmin} style={{ width: 'auto', backgroundColor: '#6366f1' }}>Add New Admin</button>
        </div>
      </div>

      {selectedSpecialistSlots && (
        <div className="card" style={{ marginBottom: '2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <h3>Manage Availability for {specialists.find(s => s.id === selectedSpecialistSlots)?.name}</h3>
            <button onClick={() => setSelectedSpecialistSlots(null)} style={{ width: 'auto' }}>Close</button>
          </div>
          
          <form onSubmit={addSlot} style={{ margin: '1rem 0' }}>
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '1rem' }}>
              <div className="form-group" style={{ minWidth: '150px' }}>
                <label>Schedule Type</label>
                <select value={newSlot.slot_type} onChange={e => handleSlotTypeChange(e.target.value)}>
                  <option value="weekdays">Weekdays (Mon-Fri)</option>
                  <option value="all_week">All Week</option>
                  <option value="specific_day">Recurring Day</option>
                  <option value="custom">Custom Days</option>
                  <option value="specific_date">Specific Date</option>
                </select>
              </div>
              {!(newSlot.slot_type === 'specific_date' && newSlot.is_holiday) && (
                <>
                  <div className="form-group" style={{ minWidth: '120px' }}>
                    <label>Start Time</label>
                    <input type="time" value={newSlot.start_time} onChange={e => setNewSlot({...newSlot, start_time: e.target.value})} />
                  </div>
                  <div className="form-group" style={{ minWidth: '120px' }}>
                    <label>End Time</label>
                    <input type="time" value={newSlot.end_time} onChange={e => setNewSlot({...newSlot, end_time: e.target.value})} />
                  </div>
                </>
              )}
              <button type="submit" style={{ width: 'auto', height: '42px' }}>Add Availability</button>
            </div>
            
            {(newSlot.slot_type === 'specific_day' || newSlot.slot_type === 'custom') && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                {allDays.map(day => (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    style={{
                      width: 'auto',
                      padding: '0.5rem 1rem',
                      backgroundColor: newSlot.days?.includes(day) ? '#3b82f6' : '#e2e8f0',
                      color: newSlot.days?.includes(day) ? '#fff' : '#374151',
                      border: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    {day.slice(0, 3)}
                  </button>
                ))}
              </div>
            )}
            
            {newSlot.slot_type === 'specific_date' && (
              <div style={{ marginBottom: '1rem' }}>
                <div className="form-group">
                  <label>Select Date</label>
                  <input 
                    type="date" 
                    value={newSlot.specific_date} 
                    onChange={e => setNewSlot({...newSlot, specific_date: e.target.value})}
                    min={new Date().toISOString().split('T')[0]}
                    style={{ maxWidth: '200px' }}
                  />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', marginTop: '0.75rem' }}>
                  <input 
                    type="checkbox" 
                    checked={newSlot.is_holiday} 
                    onChange={e => setNewSlot({...newSlot, is_holiday: e.target.checked})}
                    style={{ width: 'auto' }}
                  />
                  <span>Mark as Holiday (No Availability)</span>
                </label>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.5rem' }}>
                  {newSlot.is_holiday 
                    ? 'This date will be blocked - no appointments can be booked.'
                    : 'This slot will only appear when a patient selects this exact date.'}
                </p>
              </div>
            )}
          </form>

          <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)', marginBottom: '1rem' }}>
            Note: Each time slot can be booked multiple times on different dates. Patients can only book available times within these hours.
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '1rem' }}>
            {slots.map(s => (
              <div key={s.id} className="card" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}>
                <div>
                  <strong>{formatSlotDays(s)}</strong>
                  <div style={{ fontSize: '0.875rem', color: s.is_holiday ? '#ef4444' : 'var(--text-muted)' }}>
                    {s.is_holiday ? 'Closed' : `${(s.start_time || '').slice(0, 5)} - ${(s.end_time || '').slice(0, 5)}`}
                  </div>
                </div>
                <button onClick={() => deleteSlot(s.id)} style={{ width: 'auto', backgroundColor: '#ef4444', padding: '0.25rem 0.5rem' }}>X</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {showAddForm && (
        <div className="card" style={{ maxWidth: '500px', marginBottom: '2rem' }}>
          <h3>Add New Specialist</h3>
          <form onSubmit={handleAddSpecialist}>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Name</label>
              <input 
                type="text" 
                value={newSpecialist.name}
                onChange={e => setNewSpecialist({...newSpecialist, name: e.target.value})}
                placeholder="Dr. Smith"
                required
              />
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Specialty</label>
              <select 
                value={newSpecialist.specialty}
                onChange={e => setNewSpecialist({...newSpecialist, specialty: e.target.value})}
                required
              >
                <option value="">Select Specialty</option>
                <option value="General Practitioner">General Practitioner</option>
                <option value="Cardiology">Cardiology</option>
                <option value="Dermatology">Dermatology</option>
                <option value="Pediatrics">Pediatrics</option>
                <option value="Orthopedics">Orthopedics</option>
                <option value="Neurology">Neurology</option>
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Availability Notes</label>
              <input 
                type="text" 
                value={newSpecialist.availability_notes}
                onChange={e => setNewSpecialist({...newSpecialist, availability_notes: e.target.value})}
                placeholder="Mon-Fri, 9am-5pm"
              />
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Email (for doctor login)</label>
              <input 
                type="email" 
                value={newSpecialist.email}
                onChange={e => setNewSpecialist({...newSpecialist, email: e.target.value})}
                placeholder="doctor@example.com"
              />
            </div>
            <button type="submit">Save Specialist</button>
          </form>
        </div>
      )}
      
      <section style={{ marginBottom: '3rem' }}>
        <h2>Manage Specialists</h2>
        <div className="appointment-grid">
          {specialists.map(s => (
            <div key={s.id} className="card">
              <h3>{s.name}</h3>
              <p><strong>Specialty:</strong> {s.specialty}</p>
              <p><strong>Email:</strong> {s.email || 'Not set'}</p>
              <p><strong>Current Availability:</strong> {s.availability_notes || 'No notes set'}</p>
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
                <button onClick={() => fetchSlots(s.id)} style={{ width: 'auto' }}>
                  Manage Slots
                </button>
                <button onClick={() => updateSpecialistNotes(s.id)} style={{ width: 'auto', backgroundColor: '#64748b' }}>
                  Edit Info
                </button>
                <button onClick={() => deleteSpecialist(s.id)} style={{ width: 'auto', backgroundColor: '#ef4444' }}>
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2>All Appointments</h2>
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead style={{ backgroundColor: '#f1f5f9', color: '#0f172a'  }}>
              <tr>
                <th style={{ padding: '1rem' }}>Patient</th>
                <th style={{ padding: '1rem' }}>Specialist</th>
                <th style={{ padding: '1rem' }}>Date/Time</th>
                <th style={{ padding: '1rem' }}>Status</th>
                <th style={{ padding: '1rem' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {appointments.map(apt => (
                <tr key={apt.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '1rem' }}>{getPatientName(apt)}</td>
                  <td style={{ padding: '1rem' }}>{apt.specialist_name}</td>
                  <td style={{ padding: '1rem' }}>
                    {apt.appointment_date} {apt.appointment_time}
                    {apt.appointment_end_time ? ` - ${apt.appointment_end_time}` : ''}
                    {apt.description && (
                      <div style={{ marginTop: '0.25rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        {apt.description}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '1rem' }}>
                    <span className={`badge ${apt.status}`}>{apt.status}</span>
                    {apt.change_request_details && <div style={{ fontSize: '0.75rem', color: 'red' }}>Req: {apt.change_request_details}</div>}
                    {apt.notes && <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.25rem' }}>Note: {apt.notes}</div>}
                  </td>
                  <td style={{ padding: '1rem', display: 'flex', gap: '0.5rem' }}>
                    <button onClick={() => updateStatus(apt.id, 'approved')} style={{ padding: '0.25rem 0.5rem', width: 'auto', backgroundColor: '#22c55e' }}>Approve</button>
                    <button onClick={() => updateStatus(apt.id, 'rejected')} style={{ padding: '0.25rem 0.5rem', width: 'auto', backgroundColor: '#ef4444' }}>Reject</button>
                    <button onClick={() => addNote(apt.id)} style={{ padding: '0.25rem 0.5rem', width: 'auto', backgroundColor: '#64748b' }}>Note</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
