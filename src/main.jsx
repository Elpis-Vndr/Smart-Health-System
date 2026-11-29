import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

const savedTheme = localStorage.getItem('theme') || 'light';
document.body.classList.toggle('theme-dark', savedTheme === 'dark');

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);