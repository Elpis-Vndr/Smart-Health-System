import React, { useState, useEffect } from 'react';
import { apiFetch } from '../api';

export default function Navbar({ user }) {
  const [userRole, setUserRole] = useState(null);
  const [roleChecked, setRoleChecked] = useState(false);

  useEffect(() => {
    if (user) {
      setRoleChecked(false);
      apiFetch('/api/user/role', { cache: 'no-store' })
      .then(res => res.json())
      .then(data => {
        console.log('Role check result:', data);
        setUserRole(data.role);
        setRoleChecked(true);
      })
      .catch((err) => {
        console.error('Role check error:', err);
        setUserRole('patient');
        setRoleChecked(true);
      });
    } else {
      setUserRole(null);
      setRoleChecked(true);
    }
  }, [user]);

  const handleLogout = async () => {
    const { endSession } = await import('../api');
    await endSession();
  };

  const toggleTheme = () => {
    const next =
      (localStorage.getItem('theme') || 'light') === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', next);
    document.body.classList.toggle('theme-dark', next === 'dark');
  };

  const isDark = document.body.classList.contains('theme-dark');

  return (
    <nav>
      <div className="nav-inner">
        <h1 style={{ cursor: 'pointer' }} onClick={() => window.location.href = '/'}>SmartHealth</h1>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginLeft: 'auto' }}>
          <button
            onClick={toggleTheme}
            style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: 'transparent', color: 'var(--text-main)', border: '1px solid var(--border)' }}
          >
            {isDark ? 'Light' : 'Dark'}
          </button>
          {roleChecked && userRole === 'admin' && (
            <button 
              onClick={() => window.location.href = '/admin'} 
              style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: '#64748b', float: "left" }}
            >
              Admin Panel
            </button>
          )}
          {roleChecked && userRole === 'doctor' && (
            <button 
              onClick={() => window.location.href = '/doctor'} 
              style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: '#059669', float: "left" }}
            >
              Doctor Dashboard
            </button>
          )}
          <button 
            onClick={() => window.location.href = '/contact'} 
            style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: 'transparent', color: 'var(--text-main)', border: '1px solid var(--border)' }}
          >
            Contact
          </button>
          {user ? (
            <>
              <span style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>{user.email}</span>
              <button 
                onClick={() => window.location.href = '/profile'} 
                style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: '#0f172a' }}
              >
                Profile
              </button>
              <button 
                onClick={() => window.location.href = '/dashboard'} 
                style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem' }}
              >
                Appointments
              </button>
              <button 
                onClick={handleLogout} 
                style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem', backgroundColor: '#ef4444' }}
              >
                Logout
              </button>
            </>
          ) : (
            <button 
              onClick={() => window.location.href = '/login'} 
              style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.875rem' }}
            >
              Login
            </button>
          )}
        </div>
      </div>
    </nav>
  );
}
