import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';

// Assignment and appointment updates for the signed-in user.
export default function Notifications() {
  const [items, setItems] = useState([]);

  const load = () =>
    apiFetch('/api/notifications')
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => setItems(Array.isArray(data) ? data : []))
      .catch(() => setItems([]));

  useEffect(() => {
    load();
  }, []);

  const markRead = (id) => {
    apiFetch(`/api/notifications/${id}/read`, { method: 'POST' }).then(load);
  };

  const unread = items.filter((n) => !n.read_at);
  if (items.length === 0) return null;

  return (
    <div className="card" style={{ marginBottom: '2rem' }}>
      <h3>Notifications{unread.length > 0 ? ` (${unread.length} new)` : ''}</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
        {items.slice(0, 10).map((n) => (
          <div
            key={n.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '1rem',
              padding: '0.75rem',
              borderRadius: '6px',
              backgroundColor: 'var(--bg-secondary)',
              opacity: n.read_at ? 0.7 : 1,
            }}
          >
            <div>
              <div style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.message}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {new Date(n.created_at).toLocaleString()}
              </div>
            </div>
            {!n.read_at && (
              <button onClick={() => markRead(n.id)} style={{ width: 'auto', padding: '0.25rem 0.5rem', backgroundColor: '#64748b' }}>
                Mark read
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
