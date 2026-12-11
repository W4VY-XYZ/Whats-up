import { ClerkProvider } from '@clerk/react';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import {
  AppSessionProvider,
  ClerkSessionBridge,
} from './context/AppSessionContext';
import './styles/tokens.css';
import './styles/global.css';

const PUBLIC_CLERK_PUBLISHABLE_KEY =
  'pk_live_Y2xlcmsud2hhdHN1cC53NHZ5Lnh5eiQ';
const clerkPublishableKey =
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY?.trim() ||
  PUBLIC_CLERK_PUBLISHABLE_KEY;

function Root() {
  return (
    <MotionConfig reducedMotion="user">
      {clerkPublishableKey ? (
        <ClerkProvider publishableKey={clerkPublishableKey}>
          <ClerkSessionBridge>
            <App />
          </ClerkSessionBridge>
        </ClerkProvider>
      ) : (
        <AppSessionProvider>
          <App />
        </AppSessionProvider>
      )}
    </MotionConfig>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
