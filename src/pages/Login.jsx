import React, { useState } from 'react';
import { loginWithEmail, registerWithEmail, loginWithGoogle, resetPassword } from '../firebase';

export default function Login() {
  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const handleForgotPassword = async () => {
    if (!email) {
      setError('Please enter your email address first');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await resetPassword(email);
      setResetSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (isRegister) {
        await registerWithEmail(email, password);
      } else {
        await loginWithEmail(email, password);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setLoading(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card" style={{ maxWidth: '400px', margin: '100px auto', textAlign: 'center' }}>
      <h2>{isRegister ? 'Create Account' : 'Welcome Back'}</h2>
      <p style={{ marginBottom: '2rem' }}>
        {isRegister ? 'Register to start booking appointments' : 'Sign in to manage your appointments'}
      </p>
      
      {error && <p style={{ color: '#ef4444', marginBottom: '1rem', fontSize: '0.875rem' }}>{error}</p>}

      <button 
        type="button" 
        onClick={handleGoogleSignIn} 
        disabled={loading}
        style={{ 
          backgroundColor: '#fff', 
          color: '#374151', 
          border: '1px solid #d1d5db', 
          marginBottom: '1.5rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '10px'
        }}
      >
        <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="Google" style={{ width: '18px' }} />
        {isRegister ? 'Sign up with Google' : 'Sign in with Google'}
      </button>

      <div style={{ display: 'flex', alignItems: 'center', margin: '1.5rem 0', gap: '10px' }}>
        <hr style={{ flex: 1, border: 'none', borderTop: '1px solid var(--border)' }} />
        <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>OR</span>
        <hr style={{ flex: 1, border: 'none', borderTop: '1px solid var(--border)' }} />
      </div>

      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label>Email Address</label>
          <input 
            type="email" 
            value={email} 
            onChange={(e) => setEmail(e.target.value)} 
            required 
            placeholder="your@email.com"
          />
        </div>
        <div className="form-group">
          <label>Password</label>
          <input 
            type="password" 
            value={password} 
            onChange={(e) => setPassword(e.target.value)} 
            required 
            placeholder="••••••••"
          />
        </div>
        {!isRegister && (
          <p style={{ textAlign: 'right', marginBottom: '1rem', marginTop: '-0.5rem' }}>
            <span 
              style={{ color: 'var(--primary)', cursor: 'pointer', fontSize: '0.875rem' }}
              onClick={handleForgotPassword}
            >
              Forgot Password?
            </span>
          </p>
        )}
        {resetSent && (
          <p style={{ color: '#16a34a', marginBottom: '1rem', fontSize: '0.875rem' }}>
            Password reset email sent! Check your inbox.
          </p>
        )}
        <button type="submit" disabled={loading}>
          {loading ? 'Processing...' : (isRegister ? 'Register' : 'Sign In')}
        </button>
      </form>

      <p style={{ marginTop: '1.5rem', fontSize: '0.875rem' }}>
        {isRegister ? 'Already have an account?' : "Don't have an account?"}{' '}
        <span 
          style={{ color: 'var(--primary)', cursor: 'pointer', fontWeight: 600 }}
          onClick={() => setIsRegister(!isRegister)}
        >
          {isRegister ? 'Sign In' : 'Register Now'}
        </span>
      </p>
    </div>
  );
}
