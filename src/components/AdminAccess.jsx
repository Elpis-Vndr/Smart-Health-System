import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';

// Admin sections for accounts, patients, doctor assignments and the audit
// log. Styling follows the existing sections of the Admin Dashboard.

const th = { padding: '1rem' };
const td = { padding: '1rem' };
const smallButton = { padding: '0.25rem 0.5rem', width: 'auto' };

async function readJson(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || `Request failed (HTTP ${res.status})`);
  return body;
}

export default function AdminAccess({ specialists, currentEmail }) {
  const [users, setUsers] = useState([]);
  const [patients, setPatients] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [auditLog, setAuditLog] = useState([]);
  const [canReadAudit, setCanReadAudit] = useState(true);
  const [newAssignment, setNewAssignment] = useState({ specialist_id: '', patient_id: '' });
  const [newPatient, setNewPatient] = useState({ email: '', displayName: '', phoneNumber: '', dateOfBirth: '' });

  const loadUsers = () => apiFetch('/api/admin/users').then(readJson).then(setUsers).catch(() => setUsers([]));
  const loadPatients = () => apiFetch('/api/admin/patients').then(readJson).then(setPatients).catch(() => setPatients([]));
  const loadAssignments = () =>
    apiFetch('/api/admin/assignments').then(readJson).then(setAssignments).catch(() => setAssignments([]));
  const loadAudit = () =>
    apiFetch('/api/admin/audit-log?limit=100')
      .then(async (res) => {
        if (res.status === 403) {
          setCanReadAudit(false);
          return [];
        }
        return readJson(res);
      })
      .then(setAuditLog)
      .catch(() => setAuditLog([]));

  useEffect(() => {
    loadUsers();
    loadPatients();
    loadAssignments();
    loadAudit();
  }, []);

  const doctorName = (id) => specialists.find((s) => String(s.id) === String(id))?.name || `Doctor ${id}`;
  const patientLabel = (id) => {
    const p = patients.find((x) => String(x.id) === String(id));
    return p ? `${p.displayName}${p.displayName !== p.email ? ` (${p.email})` : ''}` : id;
  };

  const setStatus = (u, status) => {
    const verb = status === 'deactivated' ? 'Deactivate' : 'Reactivate';
    if (!window.confirm(`${verb} ${u.email}?`)) return;
    apiFetch(`/api/admin/users/${encodeURIComponent(u.id)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
      .then(readJson)
      .then(() => {
        loadUsers();
        loadPatients();
        loadAudit();
      })
      .catch((err) => alert(err.message));
  };

  const setAdmin = (u, makeAdmin) => {
    if (!window.confirm(`${makeAdmin ? 'Make' : 'Remove'} ${u.email} ${makeAdmin ? 'an admin' : 'as admin'}?`)) return;
    apiFetch(makeAdmin ? '/api/admin/promote' : '/api/admin/demote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: u.email }),
    })
      .then(readJson)
      .then(() => {
        loadUsers();
        loadAudit();
      })
      .catch((err) => alert(err.message));
  };

  const assign = (e) => {
    e.preventDefault();
    if (!newAssignment.specialist_id || !newAssignment.patient_id) return;
    apiFetch('/api/admin/assignments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newAssignment),
    })
      .then(readJson)
      .then(() => {
        setNewAssignment({ specialist_id: '', patient_id: '' });
        loadAssignments();
        loadAudit();
      })
      .catch((err) => alert(err.message));
  };

  const endAssignment = (a) => {
    if (!window.confirm(`End ${doctorName(a.specialist_id)}'s access to ${patientLabel(a.patient_id)}?`)) return;
    apiFetch(`/api/admin/assignments/${a.id}/end`, { method: 'POST' })
      .then(readJson)
      .then(() => {
        loadAssignments();
        loadAudit();
      })
      .catch((err) => alert(err.message));
  };

  const registerPatient = (e) => {
    e.preventDefault();
    apiFetch('/api/admin/patients', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newPatient),
    })
      .then(readJson)
      .then(() => {
        setNewPatient({ email: '', displayName: '', phoneNumber: '', dateOfBirth: '' });
        loadPatients();
        loadAudit();
        alert('Patient registered. They can now sign up with this email to claim the record.');
      })
      .catch((err) => alert(err.message));
  };

  const signedUpPatients = patients.filter((p) => p.registered && p.status !== 'deactivated');
  const activeAssignments = assignments.filter((a) => a.status === 'active');
  const pastAssignments = assignments.filter((a) => a.status !== 'active');

  return (
    <>
      <section style={{ marginTop: '3rem' }}>
        <h2>User Accounts</h2>
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead style={{ backgroundColor: '#f1f5f9', color: '#0f172a' }}>
              <tr>
                <th style={th}>Email</th>
                <th style={th}>Role</th>
                <th style={th}>Status</th>
                <th style={th}>Last sign-in</th>
                <th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={td}>{u.email}</td>
                  <td style={td}>{u.role}{u.is_admin && u.role !== 'admin' ? ' (admin once email is verified)' : ''}</td>
                  <td style={td}>
                    <span className={`badge ${u.status === 'active' ? 'approved' : 'rejected'}`}>{u.status}</span>
                  </td>
                  <td style={td}>{u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}</td>
                  <td style={{ ...td, display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {u.email !== currentEmail && (
                      u.status === 'active' ? (
                        <button onClick={() => setStatus(u, 'deactivated')} style={{ ...smallButton, backgroundColor: '#ef4444' }}>Deactivate</button>
                      ) : (
                        <button onClick={() => setStatus(u, 'active')} style={{ ...smallButton, backgroundColor: '#22c55e' }}>Reactivate</button>
                      )
                    )}
                    {u.email !== currentEmail && (
                      u.is_admin ? (
                        <button onClick={() => setAdmin(u, false)} style={{ ...smallButton, backgroundColor: '#64748b' }}>Remove admin</button>
                      ) : (
                        <button onClick={() => setAdmin(u, true)} style={{ ...smallButton, backgroundColor: '#6366f1' }}>Make admin</button>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ marginTop: '3rem' }}>
        <h2>Doctor Assignments</h2>
        <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)', marginBottom: '1rem' }}>
          A doctor can only see and update the health records of patients assigned to them here.
        </p>
        <div className="card" style={{ marginBottom: '1rem' }}>
          <form onSubmit={assign} style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="form-group" style={{ minWidth: '200px' }}>
              <label>Doctor</label>
              <select value={newAssignment.specialist_id} onChange={(e) => setNewAssignment({ ...newAssignment, specialist_id: e.target.value })} required>
                <option value="">Select doctor</option>
                {specialists.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.specialty})</option>
                ))}
              </select>
            </div>
            <div className="form-group" style={{ minWidth: '240px' }}>
              <label>Patient</label>
              <select value={newAssignment.patient_id} onChange={(e) => setNewAssignment({ ...newAssignment, patient_id: e.target.value })} required>
                <option value="">Select patient</option>
                {signedUpPatients.map((p) => (
                  <option key={p.id} value={p.id}>{p.displayName}{p.displayName !== p.email ? ` (${p.email})` : ''}</option>
                ))}
              </select>
            </div>
            <button type="submit" style={{ width: 'auto', height: '42px' }}>Assign</button>
          </form>
        </div>
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead style={{ backgroundColor: '#f1f5f9', color: '#0f172a' }}>
              <tr>
                <th style={th}>Doctor</th>
                <th style={th}>Patient</th>
                <th style={th}>Assigned</th>
                <th style={th}>Status</th>
                <th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {[...activeAssignments, ...pastAssignments].map((a) => (
                <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={td}>{doctorName(a.specialist_id)}</td>
                  <td style={td}>{patientLabel(a.patient_id)}</td>
                  <td style={td}>
                    {new Date(a.assigned_at).toLocaleDateString()} by {a.assigned_by}
                    {a.ended_at && (
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        Ended {new Date(a.ended_at).toLocaleDateString()} by {a.ended_by}
                      </div>
                    )}
                  </td>
                  <td style={td}>
                    <span className={`badge ${a.status === 'active' ? 'approved' : 'rejected'}`}>{a.status}</span>
                  </td>
                  <td style={td}>
                    {a.status === 'active' && (
                      <button onClick={() => endAssignment(a)} style={{ ...smallButton, backgroundColor: '#ef4444' }}>End</button>
                    )}
                  </td>
                </tr>
              ))}
              {assignments.length === 0 && (
                <tr><td style={td} colSpan={5}>No assignments yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ marginTop: '3rem' }}>
        <h2>Register a Patient</h2>
        <div className="card" style={{ maxWidth: '500px' }}>
          <form onSubmit={registerPatient}>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Email</label>
              <input type="email" value={newPatient.email} onChange={(e) => setNewPatient({ ...newPatient, email: e.target.value })} placeholder="patient@example.com" required />
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Full name</label>
              <input type="text" value={newPatient.displayName} onChange={(e) => setNewPatient({ ...newPatient, displayName: e.target.value })} />
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Phone</label>
              <input type="tel" value={newPatient.phoneNumber} onChange={(e) => setNewPatient({ ...newPatient, phoneNumber: e.target.value })} />
            </div>
            <div className="form-group" style={{ marginBottom: '1rem' }}>
              <label>Date of birth</label>
              <input type="date" value={newPatient.dateOfBirth} onChange={(e) => setNewPatient({ ...newPatient, dateOfBirth: e.target.value })} />
            </div>
            <button type="submit">Register Patient</button>
          </form>
          {patients.some((p) => !p.registered) && (
            <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)', marginTop: '1rem' }}>
              Waiting to sign up: {patients.filter((p) => !p.registered).map((p) => p.email).join(', ')}
            </p>
          )}
        </div>
      </section>

      <section style={{ marginTop: '3rem' }}>
        <h2>Audit Log</h2>
        {!canReadAudit ? (
          <div className="card">Your account is not on the list of admins allowed to read the audit log.</div>
        ) : (
          <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
              <thead style={{ backgroundColor: '#f1f5f9', color: '#0f172a' }}>
                <tr>
                  <th style={th}>When</th>
                  <th style={th}>Who</th>
                  <th style={th}>Action</th>
                  <th style={th}>Record</th>
                </tr>
              </thead>
              <tbody>
                {auditLog.map((e) => (
                  <tr key={e.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={td}>{new Date(e.at).toLocaleString()}</td>
                    <td style={td}>{e.actor_email || 'unknown'}{e.actor_role ? ` (${e.actor_role})` : ''}</td>
                    <td style={td}>{e.action}</td>
                    <td style={td}>{e.resource_type ? `${e.resource_type} ${e.resource_id ?? ''}` : ''}</td>
                  </tr>
                ))}
                {auditLog.length === 0 && (
                  <tr><td style={td} colSpan={4}>No entries yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
