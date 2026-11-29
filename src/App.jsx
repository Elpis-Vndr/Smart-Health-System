import React, { useState, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './firebase';
import Navbar from './components/Navbar';
import Home from './pages/Home';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import AdminPanel from './pages/AdminPanel';
import DoctorDashboard from './pages/DoctorDashboard';
import Profile from './pages/Profile';
import Contact from './pages/Contact';
import './styles.css';

function ProtectedAdminRoute({ user, children }) {
  const [isAdmin, setIsAdmin] = useState(null);

  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      return;
    }

    if (user.email === 'admin@admin.com') {
      setIsAdmin(true);
      return;
    }

    fetch('/api/user/role', {
      headers: { 
        'x-user-id': user.uid, 
        'x-user-email': user.email 
      }
    })
    .then(res => res.json())
    .then(data => setIsAdmin(data.role === 'admin'))
    .catch(() => setIsAdmin(false));
  }, [user]);

  if (isAdmin === null) return <div className="loader">Verifying permissions...</div>;
  return isAdmin ? children : <Navigate to="/dashboard" />;
}

function ProtectedDoctorRoute({ user, children }) {
  const [isDoctor, setIsDoctor] = useState(null);

  useEffect(() => {
    if (!user) {
      setIsDoctor(false);
      return;
    }

    fetch('/api/user/role', {
      headers: { 
        'x-user-id': user.uid, 
        'x-user-email': user.email 
      }
    })
    .then(res => res.json())
    .then(data => setIsDoctor(data.role === 'doctor' || data.role === 'admin'))
    .catch(() => setIsDoctor(false));
  }, [user]);

  if (isDoctor === null) return <div className="loader">Verifying permissions...</div>;
  return isDoctor ? children : <Navigate to="/dashboard" />;
}

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      setLoading(false);
    });
  }, []);

  if (loading) return <div className="loader">Loading...</div>;

  return (
    <Router>
      <Navbar user={user} />
      <div className="container">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={user ? <Navigate to="/dashboard" /> : <Login />} />
          <Route path="/dashboard" element={user ? <Dashboard user={user} /> : <Navigate to="/login" />} />
          <Route 
            path="/admin" 
            element={
              <ProtectedAdminRoute user={user}>
                <AdminPanel user={user} />
              </ProtectedAdminRoute>
            } 
          />
          <Route 
            path="/doctor" 
            element={
              <ProtectedDoctorRoute user={user}>
                <DoctorDashboard user={user} />
              </ProtectedDoctorRoute>
            } 
          />
          <Route path="/profile" element={user ? <Profile user={user} /> : <Navigate to="/login" />} />
          <Route path="/contact" element={<Contact />} />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
