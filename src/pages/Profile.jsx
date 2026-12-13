import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { sendVerificationEmail, refreshVerification } from '../firebase';

export default function Profile({ user }) {
  const [displayName, setDisplayName] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [healthStats, setHealthStats] = useState(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [emailVerified, setEmailVerified] = useState(Boolean(user?.emailVerified));
  const [verifyMessage, setVerifyMessage] = useState('');

  const handleSendVerification = async () => {
    try {
      await sendVerificationEmail();
      setVerifyMessage('Verification email sent. Click the link in it, then press "I have verified".');
    } catch (err) {
      setVerifyMessage(err.message);
    }
  };

  const handleCheckVerification = async () => {
    try {
      const verified = await refreshVerification();
      setEmailVerified(verified);
      setVerifyMessage(verified ? 'Email verified.' : 'Not verified yet. Check your inbox for the link.');
      if (verified) window.location.reload();
    } catch (err) {
      setVerifyMessage(err.message);
    }
  };

  useEffect(() => {
    if (!user) return;
    const key = `profile_${user.uid}`;
    const saved = localStorage.getItem(key);
    if (saved) {
      const parsed = JSON.parse(saved);
      setDisplayName(parsed.displayName || '');
      setPhotoDataUrl(parsed.photoDataUrl || '');
      setPhoneNumber(parsed.phoneNumber || '');
    } else {
      const defaultName = user.email || '';
      setDisplayName(defaultName);
      setPhoneNumber('');
      localStorage.setItem(key, JSON.stringify({ displayName: defaultName, photoDataUrl: '', phoneNumber: '' }));
      apiFetch('/api/user/profile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ displayName: defaultName, phoneNumber: '' })
      }).catch(err => console.error('Error saving initial profile:', err));
    }

    // Fetch health statistics
    apiFetch(`/api/health-stats/${user.uid}`)
    .then(res => res.json())
    .then(data => {
      setHealthStats(data);
      setLoadingStats(false);
    })
    .catch(() => setLoadingStats(false));
  }, [user]);

  const saveProfile = async (e) => {
    e.preventDefault();
    if (!user) return;
    const key = `profile_${user.uid}`;
    const profileData = {
      displayName,
      photoDataUrl,
      phoneNumber,
    };
    localStorage.setItem(key, JSON.stringify(profileData));
    
    // Also save to server
    try {
      await apiFetch('/api/user/profile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ displayName, phoneNumber })
      });
    } catch (err) {
      console.error('Error saving profile to server:', err);
    }
    
    alert('Profile updated');
  };

  const handlePhotoChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setPhotoDataUrl(reader.result.toString());
    };
    reader.readAsDataURL(file);
  };

  const initials = (displayName || user?.email || '?')
    .split(' ')
    .filter(Boolean)
    .map((p) => p[0]?.toUpperCase())
    .slice(0, 2)
    .join('');

  return (
    <div style={{ padding: '2rem 0' }}>
      <div className="card" style={{ maxWidth: '500px', margin: '0 auto' }}>
        <h2>My Profile</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', margin: '1rem 0' }}>
          <div
            style={{
              width: 72,
              height: 72,
              borderRadius: '999px',
              overflow: 'hidden',
              backgroundColor: '#e5e7eb',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: '1.25rem',
              color: '#111827',
            }}
          >
            {photoDataUrl ? (
              <img
                src={photoDataUrl}
                alt="Profile"
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              initials
            )}
          </div>
          <div style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>
            <div>{user?.email}</div>
            {!emailVerified && (
              <div style={{ marginTop: '0.5rem' }}>
                <div>Email not verified. Admin and doctor access needs a verified email.</div>
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
                  <button type="button" onClick={handleSendVerification}>Send verification email</button>
                  <button type="button" onClick={handleCheckVerification}>I have verified</button>
                </div>
                {verifyMessage && <div style={{ marginTop: '0.5rem' }}>{verifyMessage}</div>}
              </div>
            )}
          </div>
        </div>

        <form onSubmit={saveProfile}>
          <div className="form-group">
            <label>Full name</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your name"
            />
          </div>
          <div className="form-group">
            <label>Profile picture</label>
            <input type="file" accept="image/*" onChange={handlePhotoChange} />
          </div>
          <div className="form-group">
            <label>Phone Number (for SMS reminders)</label>
            <input
              type="tel"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="+1234567890"
            />
          </div>
          <button type="submit">Save Profile</button>
        </form>
      </div>

      <div className="card" style={{ maxWidth: '800px', margin: '2rem auto' }}>
        <h2>My Health Statistics</h2>
        {loadingStats ? (
          <p style={{ color: 'var(--text-muted)' }}>Loading health data...</p>
        ) : healthStats ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
              <HealthBar 
                label="Blood Pressure" 
                value={healthStats.blood_pressure_systolic} 
                max={180} 
                optimal={{ min: 90, max: 120 }}
                unit="mmHg (systolic)"
              />
              <HealthBar 
                label="Heart Rate" 
                value={healthStats.heart_rate} 
                max={120} 
                optimal={{ min: 60, max: 100 }}
                unit="bpm"
              />
              <HealthBar 
                label="Blood Sugar" 
                value={healthStats.blood_sugar} 
                max={200} 
                optimal={{ min: 70, max: 100 }}
                unit="mg/dL"
              />
              <HealthBar 
                label="Cholesterol" 
                value={healthStats.cholesterol} 
                max={300} 
                optimal={{ min: 0, max: 200 }}
                unit="mg/dL"
              />
              <HealthBar 
                label="Sleep" 
                value={healthStats.sleep_hours} 
                max={12} 
                optimal={{ min: 7, max: 9 }}
                unit="hours"
              />
              <HealthBar 
                label="Exercise" 
                value={healthStats.exercise_minutes} 
                max={300} 
                optimal={{ min: 150, max: 300 }}
                unit="min/week"
              />
              <HealthBar 
                label="Stress Level" 
                value={healthStats.stress_level} 
                max={10} 
                optimal={{ min: 1, max: 4 }}
                unit="/10"
                inverse={true}
              />
            </div>

            <HealthRecommendations stats={healthStats} />

            {healthStats.updated_at && (
              <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem', marginTop: '1rem' }}>
                Last updated: {new Date(healthStats.updated_at).toLocaleDateString()} by {healthStats.updated_by || 'Doctor'}
              </p>
            )}
          </>
        ) : (
          <div style={{ textAlign: 'center', padding: '2rem' }}>
            <p style={{ color: 'var(--text-muted)', marginBottom: '1rem' }}>
              No health statistics recorded yet. Visit a doctor to get your health data recorded.
            </p>
            <button 
              onClick={() => window.location.href = '/dashboard'}
              style={{ width: 'auto', padding: '0.75rem 1.5rem' }}
            >
              Book an Appointment
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function HealthBar({ label, value, max, optimal, unit, inverse = false }) {
  if (value === null || value === undefined) {
    return (
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
          <span style={{ fontWeight: '500' }}>{label}</span>
          <span style={{ color: 'var(--text-muted)' }}>No data</span>
        </div>
        <div style={{ height: '24px', backgroundColor: 'var(--bg-secondary)', borderRadius: '4px' }} />
      </div>
    );
  }

  const percentage = Math.min((value / max) * 100, 100);
  
  let status = 'good';
  if (inverse) {
    if (value > optimal.max) status = 'warning';
    if (value > optimal.max + 2) status = 'danger';
  } else {
    if (value < optimal.min || value > optimal.max) status = 'warning';
    if (value < optimal.min * 0.7 || value > optimal.max * 1.3) status = 'danger';
  }

  const colors = {
    good: '#22c55e',
    warning: '#f59e0b',
    danger: '#ef4444'
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
        <span style={{ fontWeight: '500' }}>{label}</span>
        <span style={{ color: colors[status], fontWeight: 'bold' }}>{value} {unit}</span>
      </div>
      <div style={{ height: '24px', backgroundColor: 'var(--bg-secondary)', borderRadius: '4px', overflow: 'hidden', position: 'relative' }}>
        <div style={{
          position: 'absolute',
          left: `${(optimal.min / max) * 100}%`,
          width: `${((optimal.max - optimal.min) / max) * 100}%`,
          height: '100%',
          backgroundColor: 'rgba(34, 197, 94, 0.2)',
          borderLeft: '2px solid #22c55e',
          borderRight: '2px solid #22c55e'
        }} />
        <div style={{
          height: '100%',
          width: `${percentage}%`,
          backgroundColor: colors[status],
          borderRadius: '4px',
          transition: 'width 0.5s ease'
        }} />
      </div>
      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
        Optimal: {optimal.min}-{optimal.max} {unit}
      </div>
    </div>
  );
}

function HealthRecommendations({ stats }) {
  const recommendations = [];

  if (stats.blood_pressure_systolic > 130) {
    recommendations.push({
      type: 'warning',
      title: 'High Blood Pressure',
      message: 'Your blood pressure is elevated. Consider reducing salt intake and scheduling a checkup.',
      action: 'Book a cardiology appointment'
    });
  }

  if (stats.blood_sugar > 126) {
    recommendations.push({
      type: 'warning',
      title: 'Elevated Blood Sugar',
      message: 'Your blood sugar levels are high. Monitor your diet and consult a specialist.',
      action: 'Book an endocrinology appointment'
    });
  }

  if (stats.cholesterol > 240) {
    recommendations.push({
      type: 'danger',
      title: 'High Cholesterol',
      message: 'Your cholesterol is above recommended levels. Dietary changes and medication may help.',
      action: 'Book a cardiology appointment'
    });
  }

  if (stats.sleep_hours && stats.sleep_hours < 6) {
    recommendations.push({
      type: 'warning',
      title: 'Insufficient Sleep',
      message: 'You\'re getting less than 6 hours of sleep. Aim for 7-9 hours for optimal health.',
      action: null
    });
  }

  if (stats.exercise_minutes && stats.exercise_minutes < 75) {
    recommendations.push({
      type: 'info',
      title: 'Low Physical Activity',
      message: 'Increase your weekly exercise to at least 150 minutes for better health outcomes.',
      action: null
    });
  }

  if (stats.stress_level && stats.stress_level > 7) {
    recommendations.push({
      type: 'warning',
      title: 'High Stress Level',
      message: 'Your stress level is high. Consider relaxation techniques or speaking with a professional.',
      action: 'Book a consultation'
    });
  }

  if (stats.last_checkup) {
    const lastCheckup = new Date(stats.last_checkup);
    const monthsAgo = (new Date() - lastCheckup) / (1000 * 60 * 60 * 24 * 30);
    if (monthsAgo > 6) {
      recommendations.push({
        type: 'info',
        title: 'Schedule a Checkup',
        message: `It's been ${Math.round(monthsAgo)} months since your last checkup. Regular checkups help catch issues early.`,
        action: 'Book a general checkup'
      });
    }
  }

  if (recommendations.length === 0) {
    return (
      <div style={{ padding: '1rem', backgroundColor: 'rgba(34, 197, 94, 0.1)', borderRadius: '8px', border: '1px solid #22c55e' }}>
        <strong style={{ color: '#22c55e' }}>Great job!</strong>
        <p style={{ margin: '0.5rem 0 0' }}>Your health metrics are within normal ranges. Keep up the good work!</p>
      </div>
    );
  }

  const typeColors = {
    info: { bg: 'rgba(59, 130, 246, 0.1)', border: '#3b82f6', text: '#3b82f6' },
    warning: { bg: 'rgba(245, 158, 11, 0.1)', border: '#f59e0b', text: '#f59e0b' },
    danger: { bg: 'rgba(239, 68, 68, 0.1)', border: '#ef4444', text: '#ef4444' }
  };

  return (
    <div>
      <h3 style={{ marginBottom: '1rem' }}>Recommendations</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {recommendations.map((rec, idx) => (
          <div 
            key={idx}
            style={{ 
              padding: '1rem', 
              backgroundColor: typeColors[rec.type].bg, 
              borderRadius: '8px',
              borderLeft: `4px solid ${typeColors[rec.type].border}`
            }}
          >
            <strong style={{ color: typeColors[rec.type].text }}>{rec.title}</strong>
            <p style={{ margin: '0.5rem 0' }}>{rec.message}</p>
            {rec.action && (
              <button 
                onClick={() => window.location.href = '/dashboard'}
                style={{ 
                  width: 'auto', 
                  padding: '0.5rem 1rem', 
                  fontSize: '0.875rem',
                  marginTop: '0.5rem'
                }}
              >
                {rec.action}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}


