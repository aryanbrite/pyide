import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import mono400 from './styles/fonts/jetbrains-mono-400.woff2?url';
import './styles/theme.css';
import './styles/app.css';

// preload the UI font so the first paint already has the right metrics
const preload = document.createElement('link');
preload.rel = 'preload';
preload.as = 'font';
preload.type = 'font/woff2';
preload.crossOrigin = '';
preload.href = mono400;
document.head.appendChild(preload);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
