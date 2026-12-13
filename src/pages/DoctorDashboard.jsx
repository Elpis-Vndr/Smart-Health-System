import React, { useState, useEffect } from 'react';
import { apiFetch } from '../api';
import Notifications from '../components/Notifications';

export default function DoctorDashboard({ user }) {
  const [appointments, setAppointments] = useState([]);
  const [patients, setPatients] = useState([]);
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientStats, setPatientStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('calendar');
  const [editingStats, setEditingStats] = useState(false);
  const [selectedAppointment, setSelectedAppointment] = useState(null);
  const [appointmentPatientStats, setAppointmentPatientStats] = useState(null);
  const [statsForm, setStatsForm] = useState({
    blood_pressure_systolic: '',
    blood_pressure_diastolic: '',
    heart_rate: '',
    weight: '',
    height: '',
    blood_sugar: '',
    cholesterol: '',
    sleep_hours: '',
    exercise_minutes: '',
    stress_level: '',
    last_checkup: '',
    notes: ''
  });

  useEffect(() => {
    fetchAppointments();
    fetchPatients();
  }, [user]);

  const fetchAppointments = async () => {
    try {
      const res = await apiFetch('/api/doctor/appointments');
      const data = await res.json();
      setAppointments(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Error fetching appointments:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchPatients = async () => {
    try {
      const res = await apiFetch('/api/doctor/patients');
      const data = await res.json();
      setPatients(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Error fetching patients:', err);
    }
  };

  const fetchPatientStats = async (patientId) => {
    try {
      const res = await apiFetch(`/api/health-stats/${patientId}`);
      // 403 means this patient is not assigned to you: show no record.
      const data = res.ok ? await res.json() : null;
      setPatientStats(data);
      if (data) {
        setStatsForm({
          blood_pressure_systolic: data.blood_pressure_systolic || '',
          blood_pressure_diastolic: data.blood_pressure_diastolic || '',
          heart_rate: data.heart_rate || '',
          weight: data.weight || '',
          height: data.height || '',
          blood_sugar: data.blood_sugar || '',
          cholesterol: data.cholesterol || '',
          sleep_hours: data.sleep_hours || '',
          exercise_minutes: data.exercise_minutes || '',
          stress_level: data.stress_level || '',
          last_checkup: data.last_checkup ? data.last_checkup.split('T')[0] : '',
          notes: data.notes || ''
        });
      }
    } catch (err) {
      console.error('Error fetching patient stats:', err);
    }
  };

  const savePatientStats = async () => {
    if (!selectedPatient) return;
    try {
      const res = await apiFetch(`/api/health-stats/${selectedPatient.id}`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json' 
        },
        body: JSON.stringify(statsForm)
      });
      if (res.ok) {
        alert('Health statistics saved successfully!');
        setEditingStats(false);
        fetchPatientStats(selectedPatient.id);
      } else {
        const body = await res.json().catch(() => ({}));
        alert(body.error || 'Failed to save statistics');
      }
    } catch (err) {
      console.error('Error saving stats:', err);
      alert('Failed to save statistics');
    }
  };

  const handleAppointmentClick = async (apt) => {
    setSelectedAppointment(apt);
    // Fetch patient stats for this appointment
    if (apt.customer_id) {
      try {
        const res = await apiFetch(`/api/health-stats/${apt.customer_id}`);
        // Records are only shown for patients assigned to this doctor.
        setAppointmentPatientStats(res.ok ? await res.json() : null);
      } catch (err) {
        setAppointmentPatientStats(null);
      }
    }
  };

  const updateAppointmentStatus = async (appointmentId, newStatus) => {
    try {
      const res = await apiFetch(`/api/appointments/${appointmentId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: newStatus })
      });
      if (res.ok) {
        alert(`Appointment ${newStatus === 'approved' ? 'approved' : 'rejected'} successfully!`);
        setSelectedAppointment(null);
        fetchAppointments();
      } else {
        const data = await res.json();
        alert(data.error || 'Failed to update appointment');
      }
    } catch (err) {
      console.error('Error updating appointment:', err);
      alert('Failed to update appointment');
    }
  };

  const getDaysInMonth = (date) => {
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const days = [];
    
    const startPadding = firstDay.getDay();
    for (let i = 0; i < startPadding; i++) {
      days.push(null);
    }
    
    for (let d = 1; d <= lastDay.getDate(); d++) {
      days.push(new Date(year, month, d));
    }
    
    return days;
  };

  const getAppointmentsForDate = (date) => {
    if (!date) return [];
    const dateStr = date.toISOString().split('T')[0];
    return appointments.filter(apt => {
      // Handle both string dates and Date objects from database
      const aptDate = typeof apt.appointment_date === 'string' 
        ? apt.appointment_date.split('T')[0] 
        : new Date(apt.appointment_date).toISOString().split('T')[0];
      return aptDate === dateStr;
    });
  };

  const formatMonth = (date) => {
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  };

  const prevMonth = () => {
    setSelectedDate(new Date(selectedDate.getFullYear(), selectedDate.getMonth() - 1, 1));
  };

  const nextMonth = () => {
    setSelectedDate(new Date(selectedDate.getFullYear(), selectedDate.getMonth() + 1, 1));
  };

  const days = getDaysInMonth(selectedDate);
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const getStatusColor = (status) => {
    switch (status) {
      case 'approved': return '#22c55e';
      case 'pending': return '#f59e0b';
      case 'rejected': return '#ef4444';
      default: return '#6b7280';
    }
  };

  if (loading) {
    return <div className="dashboard"><p>Loading...</p></div>;
  }

  return (
    <div className="dashboard" style={{ padding: '2rem', maxWidth: '1200px', margin: '0 auto' }}>
      <h1>Doctor Dashboard</h1>
      <p style={{ color: 'var(--text-muted)', marginBottom: '2rem' }}>Welcome, Dr. {user.email}</p>
      <Notifications />

      <div style={{ display: 'flex', gap: '1rem', marginBottom: '2rem' }}>
        <button 
          onClick={() => setActiveTab('calendar')}
          style={{ 
            backgroundColor: activeTab === 'calendar' ? 'var(--primary)' : 'var(--bg-secondary)',
            color: activeTab === 'calendar' ? 'white' : 'var(--text)'
          }}
        >
          Appointment Calendar
        </button>
        <button 
          onClick={() => setActiveTab('patients')}
          style={{ 
            backgroundColor: activeTab === 'patients' ? 'var(--primary)' : 'var(--bg-secondary)',
            color: activeTab === 'patients' ? 'white' : 'var(--text)'
          }}
        >
          Patient Records
        </button>
      </div>

      {activeTab === 'calendar' && (
        <div className="card" style={{ padding: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <button onClick={prevMonth} style={{ width: 'auto', padding: '0.5rem 1rem' }}>&lt; Prev</button>
            <h2 style={{ margin: 0 }}>{formatMonth(selectedDate)}</h2>
            <button onClick={nextMonth} style={{ width: 'auto', padding: '0.5rem 1rem' }}>Next &gt;</button>
          </div>

          <div style={{ 
            display: 'grid', 
            gridTemplateColumns: 'repeat(7, 1fr)', 
            gap: '2px',
            backgroundColor: 'var(--border)'
          }}>
            {weekdays.map(day => (
              <div key={day} style={{ 
                padding: '0.5rem', 
                textAlign: 'center', 
                fontWeight: 'bold',
                backgroundColor: 'var(--bg-secondary)'
              }}>
                {day}
              </div>
            ))}
            {days.map((day, idx) => {
              const dayAppointments = day ? getAppointmentsForDate(day) : [];
              const isToday = day && day.toDateString() === new Date().toDateString();
              return (
                <div 
                  key={idx} 
                  style={{ 
                    minHeight: '80px',
                    padding: '0.25rem',
                    backgroundColor: isToday ? 'rgba(59, 130, 246, 0.1)' : 'var(--bg)',
                    border: isToday ? '2px solid var(--primary)' : 'none'
                  }}
                >
                  {day && (
                    <>
                      <div style={{ fontWeight: isToday ? 'bold' : 'normal', marginBottom: '0.25rem' }}>
                        {day.getDate()}
                      </div>
                      {dayAppointments.slice(0, 3).map((apt, i) => (
                        <div 
                          key={i}
                          onClick={() => handleAppointmentClick(apt)}
                          style={{
                            fontSize: '0.7rem',
                            padding: '2px 4px',
                            marginBottom: '2px',
                            borderRadius: '3px',
                            backgroundColor: getStatusColor(apt.status),
                            color: 'white',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            cursor: 'pointer'
                          }}
                          title={`${apt.appointment_time?.slice(0,5)} - ${apt.patient_name} (${apt.status})`}
                        >
                          {apt.appointment_time?.slice(0,5)} {apt.patient_name?.split('@')[0]}
                        </div>
                      ))}
                      {dayAppointments.length > 3 && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                          +{dayAppointments.length - 3} more
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ marginTop: '1.5rem' }}>
            <h3>Today's Appointments</h3>
            {getAppointmentsForDate(new Date()).length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No appointments today</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {getAppointmentsForDate(new Date()).map(apt => (
                  <div 
                    key={apt.id} 
                    className="card" 
                    style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                    onClick={() => handleAppointmentClick(apt)}
                  >
                    <div>
                      <strong>{apt.appointment_time?.slice(0,5)} - {apt.appointment_end_time?.slice(0,5)}</strong>
                      <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)' }}>{apt.patient_name}</p>
                      {apt.description && <p style={{ margin: '0.25rem 0 0', fontSize: '0.875rem' }}>{apt.description}</p>}
                    </div>
                    <span style={{
                      padding: '0.25rem 0.75rem',
                      borderRadius: '9999px',
                      fontSize: '0.75rem',
                      backgroundColor: getStatusColor(apt.status),
                      color: 'white'
                    }}>
                      {apt.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Appointment Detail Modal */}
          {selectedAppointment && (
            <div 
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'rgba(0,0,0,0.5)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000
              }}
              onClick={() => setSelectedAppointment(null)}
            >
              <div 
                className="card" 
                style={{ 
                  maxWidth: '600px', 
                  width: '90%', 
                  maxHeight: '80vh', 
                  overflow: 'auto',
                  padding: '2rem'
                }}
                onClick={e => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem' }}>
                  <h2 style={{ margin: 0 }}>Appointment Details</h2>
                  <button 
                    onClick={() => setSelectedAppointment(null)}
                    style={{ width: 'auto', padding: '0.25rem 0.75rem', backgroundColor: 'var(--bg-secondary)' }}
                  >
                    X
                  </button>
                </div>

                <div style={{ marginBottom: '1.5rem' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Patient</p>
                      <p style={{ fontWeight: 'bold', margin: 0 }}>{selectedAppointment.patient_name}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Status</p>
                      <span style={{
                        padding: '0.25rem 0.75rem',
                        borderRadius: '9999px',
                        fontSize: '0.875rem',
                        backgroundColor: getStatusColor(selectedAppointment.status),
                        color: 'white'
                      }}>
                        {selectedAppointment.status}
                      </span>
                    </div>
                    <div>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Date</p>
                      <p style={{ fontWeight: 'bold', margin: 0 }}>{selectedAppointment.appointment_date}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Time</p>
                      <p style={{ fontWeight: 'bold', margin: 0 }}>
                        {selectedAppointment.appointment_time?.slice(0,5)} - {selectedAppointment.appointment_end_time?.slice(0,5)}
                      </p>
                    </div>
                  </div>
                  {selectedAppointment.description && (
                    <div style={{ marginTop: '1rem' }}>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Reason for Visit</p>
                      <p style={{ margin: 0 }}>{selectedAppointment.description}</p>
                    </div>
                  )}
                  {selectedAppointment.phone_number && (
                    <div style={{ marginTop: '1rem' }}>
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.25rem' }}>Phone</p>
                      <p style={{ margin: 0 }}>{selectedAppointment.phone_number}</p>
                    </div>
                  )}
                </div>

                {/* Patient Health Stats */}
                <div style={{ marginBottom: '1.5rem' }}>
                  <h3 style={{ marginBottom: '1rem' }}>Patient Health Statistics</h3>
                  {appointmentPatientStats ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.75rem' }}>
                      <StatCard label="Blood Pressure" value={appointmentPatientStats.blood_pressure_systolic && appointmentPatientStats.blood_pressure_diastolic ? `${appointmentPatientStats.blood_pressure_systolic}/${appointmentPatientStats.blood_pressure_diastolic}` : 'N/A'} unit="mmHg" />
                      <StatCard label="Heart Rate" value={appointmentPatientStats.heart_rate || 'N/A'} unit="bpm" />
                      <StatCard label="Blood Sugar" value={appointmentPatientStats.blood_sugar || 'N/A'} unit="mg/dL" />
                      <StatCard label="Cholesterol" value={appointmentPatientStats.cholesterol || 'N/A'} unit="mg/dL" />
                      <StatCard label="Weight" value={appointmentPatientStats.weight || 'N/A'} unit="kg" />
                      <StatCard label="Sleep" value={appointmentPatientStats.sleep_hours || 'N/A'} unit="hrs" />
                    </div>
                  ) : (
                    <p style={{ color: 'var(--text-muted)', padding: '1rem', backgroundColor: 'var(--bg-secondary)', borderRadius: '6px' }}>
                      No health record to show. Either none is recorded yet, or this patient is not assigned to you.
                    </p>
                  )}
                </div>

                {/* Action Buttons */}
                {selectedAppointment.status === 'pending' && (
                  <div style={{ display: 'flex', gap: '1rem' }}>
                    <button
                      onClick={() => updateAppointmentStatus(selectedAppointment.id, 'approved')}
                      style={{ flex: 1, backgroundColor: '#22c55e' }}
                    >
                      Approve Appointment
                    </button>
                    <button
                      onClick={() => updateAppointmentStatus(selectedAppointment.id, 'rejected')}
                      style={{ flex: 1, backgroundColor: '#ef4444' }}
                    >
                      Reject Appointment
                    </button>
                  </div>
                )}
                {selectedAppointment.status === 'approved' && (
                  <p style={{ color: '#22c55e', textAlign: 'center', fontWeight: 'bold' }}>
                    This appointment is confirmed
                  </p>
                )}
                {selectedAppointment.status === 'rejected' && (
                  <p style={{ color: '#ef4444', textAlign: 'center', fontWeight: 'bold' }}>
                    This appointment was rejected
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'patients' && (
        <div style={{ display: 'grid', gridTemplateColumns: selectedPatient ? '300px 1fr' : '1fr', gap: '1.5rem' }}>
          <div className="card" style={{ padding: '1rem' }}>
            <h3>My Patients</h3>
            {patients.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No patients assigned to you yet. An admin assigns patients from the Admin Dashboard.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {patients.map(patient => (
                  <button
                    key={patient.id}
                    onClick={() => {
                      setSelectedPatient(patient);
                      fetchPatientStats(patient.id);
                      setEditingStats(false);
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '0.75rem',
                      backgroundColor: selectedPatient?.id === patient.id ? 'var(--primary)' : 'var(--bg-secondary)',
                      color: selectedPatient?.id === patient.id ? 'white' : 'var(--text)',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer'
                    }}
                  >
                    {patient.displayName || patient.email}
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedPatient && (
            <div className="card" style={{ padding: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h3 style={{ margin: 0 }}>Patient: {selectedPatient.email}</h3>
                <button 
                  onClick={() => setEditingStats(!editingStats)}
                  style={{ width: 'auto' }}
                >
                  {editingStats ? 'Cancel' : 'Edit Statistics'}
                </button>
              </div>

              {editingStats ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1rem' }}>
                  <div className="form-group">
                    <label>Blood Pressure (Systolic)</label>
                    <input 
                      type="number" 
                      value={statsForm.blood_pressure_systolic}
                      onChange={e => setStatsForm({...statsForm, blood_pressure_systolic: e.target.value})}
                      placeholder="120"
                    />
                  </div>
                  <div className="form-group">
                    <label>Blood Pressure (Diastolic)</label>
                    <input 
                      type="number" 
                      value={statsForm.blood_pressure_diastolic}
                      onChange={e => setStatsForm({...statsForm, blood_pressure_diastolic: e.target.value})}
                      placeholder="80"
                    />
                  </div>
                  <div className="form-group">
                    <label>Heart Rate (bpm)</label>
                    <input 
                      type="number" 
                      value={statsForm.heart_rate}
                      onChange={e => setStatsForm({...statsForm, heart_rate: e.target.value})}
                      placeholder="72"
                    />
                  </div>
                  <div className="form-group">
                    <label>Weight (kg)</label>
                    <input 
                      type="number" 
                      step="0.1"
                      value={statsForm.weight}
                      onChange={e => setStatsForm({...statsForm, weight: e.target.value})}
                      placeholder="70"
                    />
                  </div>
                  <div className="form-group">
                    <label>Height (cm)</label>
                    <input 
                      type="number" 
                      step="0.1"
                      value={statsForm.height}
                      onChange={e => setStatsForm({...statsForm, height: e.target.value})}
                      placeholder="170"
                    />
                  </div>
                  <div className="form-group">
                    <label>Blood Sugar (mg/dL)</label>
                    <input 
                      type="number" 
                      value={statsForm.blood_sugar}
                      onChange={e => setStatsForm({...statsForm, blood_sugar: e.target.value})}
                      placeholder="100"
                    />
                  </div>
                  <div className="form-group">
                    <label>Cholesterol (mg/dL)</label>
                    <input 
                      type="number" 
                      value={statsForm.cholesterol}
                      onChange={e => setStatsForm({...statsForm, cholesterol: e.target.value})}
                      placeholder="200"
                    />
                  </div>
                  <div className="form-group">
                    <label>Sleep Hours</label>
                    <input 
                      type="number" 
                      step="0.5"
                      value={statsForm.sleep_hours}
                      onChange={e => setStatsForm({...statsForm, sleep_hours: e.target.value})}
                      placeholder="7"
                    />
                  </div>
                  <div className="form-group">
                    <label>Exercise (minutes/week)</label>
                    <input 
                      type="number" 
                      value={statsForm.exercise_minutes}
                      onChange={e => setStatsForm({...statsForm, exercise_minutes: e.target.value})}
                      placeholder="150"
                    />
                  </div>
                  <div className="form-group">
                    <label>Stress Level (1-10)</label>
                    <input 
                      type="number" 
                      min="1" 
                      max="10"
                      value={statsForm.stress_level}
                      onChange={e => setStatsForm({...statsForm, stress_level: e.target.value})}
                      placeholder="5"
                    />
                  </div>
                  <div className="form-group">
                    <label>Last Checkup</label>
                    <input 
                      type="date" 
                      value={statsForm.last_checkup}
                      onChange={e => setStatsForm({...statsForm, last_checkup: e.target.value})}
                    />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 2' }}>
                    <label>Notes</label>
                    <textarea 
                      value={statsForm.notes}
                      onChange={e => setStatsForm({...statsForm, notes: e.target.value})}
                      rows="3"
                      placeholder="Additional notes..."
                    />
                  </div>
                  <button onClick={savePatientStats} style={{ gridColumn: 'span 2' }}>
                    Save Statistics
                  </button>
                </div>
              ) : patientStats ? (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1rem', marginBottom: '1.5rem' }}>
                    <StatCard label="Blood Pressure" value={patientStats.blood_pressure_systolic && patientStats.blood_pressure_diastolic ? `${patientStats.blood_pressure_systolic}/${patientStats.blood_pressure_diastolic}` : 'N/A'} unit="mmHg" />
                    <StatCard label="Heart Rate" value={patientStats.heart_rate || 'N/A'} unit="bpm" />
                    <StatCard label="Weight" value={patientStats.weight || 'N/A'} unit="kg" />
                    <StatCard label="Height" value={patientStats.height || 'N/A'} unit="cm" />
                    <StatCard label="Blood Sugar" value={patientStats.blood_sugar || 'N/A'} unit="mg/dL" />
                    <StatCard label="Cholesterol" value={patientStats.cholesterol || 'N/A'} unit="mg/dL" />
                  </div>
                  {patientStats.notes && (
                    <div style={{ padding: '1rem', backgroundColor: 'var(--bg-secondary)', borderRadius: '6px' }}>
                      <strong>Notes:</strong>
                      <p style={{ margin: '0.5rem 0 0' }}>{patientStats.notes}</p>
                    </div>
                  )}
                  {patientStats.updated_at && (
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem', marginTop: '1rem' }}>
                      Last updated: {new Date(patientStats.updated_at).toLocaleDateString()} by {patientStats.updated_by}
                    </p>
                  )}
                </div>
              ) : (
                <p style={{ color: 'var(--text-muted)' }}>No health statistics recorded yet. Click "Edit Statistics" to add data.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, unit }) {
  return (
    <div style={{ 
      padding: '1rem', 
      backgroundColor: 'var(--bg-secondary)', 
      borderRadius: '8px',
      textAlign: 'center'
    }}>
      <div style={{ fontSize: '0.875rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>{label}</div>
      <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{value}</div>
      {value !== 'N/A' && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{unit}</div>}
    </div>
  );
}
