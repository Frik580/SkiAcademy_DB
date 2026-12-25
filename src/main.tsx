import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.tsx';
import { loadFirstLanguage, showStartFailure, startFirstRequests } from './app/startup';
import { registerChunkLoadRecovery } from './lib/chunkLoadRecovery';
import './infrastructure/firebase/firebaseApp';
import './index.css';

registerChunkLoadRecovery();
startFirstRequests();

const root = document.getElementById('root')!;
void loadFirstLanguage().then(
  () =>
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </React.StrictMode>
    ),
  () => showStartFailure(root)
);
