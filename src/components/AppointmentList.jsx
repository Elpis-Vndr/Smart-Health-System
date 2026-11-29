export default function AppointmentList({ appointments }) {
  if (appointments.length === 0) {
    return (
      <div className="card" style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
        No appointments scheduled yet.
      </div>
    );
  }

  return (
    <div className="appointment-grid">
      {appointments.map((apt, index) => (
        <div key={index} className="card appointment-card">
          <p style={{ textTransform: 'uppercase', fontSize: '0.75rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.25rem' }}>
            {apt.date}
          </p>
          <h3>{apt.name}</h3>
          <p><strong>Specialist:</strong> {apt.doctor}</p>
        </div>
      ))}
    </div>
  );
}
