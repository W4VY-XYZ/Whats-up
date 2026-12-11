import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthModal } from '../AuthModal';

const mockSignInCreate = vi.fn();
const mockSignInPrepareFirstFactor = vi.fn();
const mockSignInAttemptFirstFactor = vi.fn();
const mockAuthenticateWithRedirect = vi.fn();
const mockSetSignInActive = vi.fn();

const mockSignUpCreate = vi.fn();
const mockPrepareEmailAddressVerification = vi.fn();
const mockAttemptEmailAddressVerification = vi.fn();
const mockSetSignUpActive = vi.fn();

const mockCloseAuthModal = vi.fn();

let mockSessionState = {
  isAuthModalOpen: true,
  closeAuthModal: mockCloseAuthModal,
  isClerkAvailable: true,
};

vi.mock('../../context/AppSessionContext', () => ({
  useAppSession: () => mockSessionState,
}));

vi.mock('@clerk/react/legacy', () => ({
  useSignIn: () => ({
    isLoaded: true,
    signIn: {
      create: mockSignInCreate,
      prepareFirstFactor: mockSignInPrepareFirstFactor,
      attemptFirstFactor: mockSignInAttemptFirstFactor,
      authenticateWithRedirect: mockAuthenticateWithRedirect,
    },
    setActive: mockSetSignInActive,
  }),
  useSignUp: () => ({
    isLoaded: true,
    signUp: {
      create: mockSignUpCreate,
      prepareEmailAddressVerification: mockPrepareEmailAddressVerification,
      attemptEmailAddressVerification: mockAttemptEmailAddressVerification,
    },
    setActive: mockSetSignUpActive,
  }),
}));

describe('AuthModal', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionState = {
      isAuthModalOpen: true,
      closeAuthModal: mockCloseAuthModal,
      isClerkAvailable: true,
    };
  });

  it('renders nothing when isAuthModalOpen is false', () => {
    mockSessionState.isAuthModalOpen = false;
    const { container } = render(<AuthModal />);
    expect(container.firstChild).toBeNull();
  });

  it('shows Clerk configuration message when isClerkAvailable is false', () => {
    mockSessionState.isClerkAvailable = false;
    render(<AuthModal />);
    expect(screen.getByText(/Clerk configuration required/i)).toBeInTheDocument();
    expect(screen.getByText(/VITE_CLERK_PUBLISHABLE_KEY/i)).toBeInTheDocument();
  });

  it('closes on Escape key', async () => {
    const user = userEvent.setup();
    render(<AuthModal />);
    await user.keyboard('{Escape}');
    expect(mockCloseAuthModal).toHaveBeenCalledTimes(1);
  });

  it('signs in with email and password and activates session', async () => {
    const user = userEvent.setup();
    mockSignInCreate.mockResolvedValueOnce({
      status: 'complete',
      createdSessionId: 'sess_123',
    });
    mockSetSignInActive.mockResolvedValueOnce(undefined);

    render(<AuthModal />);

    await user.type(
      screen.getByLabelText(/Email or Username/i),
      'writer@example.com',
    );
    await user.type(screen.getByLabelText(/^Password$/i), 'super-secret');
    await user.click(screen.getByRole('button', { name: /^Sign In$/i }));

    await waitFor(() => {
      expect(mockSignInCreate).toHaveBeenCalledWith({
        identifier: 'writer@example.com',
        password: 'super-secret',
      });
    });
    expect(mockSetSignInActive).toHaveBeenCalledWith({ session: 'sess_123' });
    expect(mockCloseAuthModal).toHaveBeenCalledTimes(1);
  });

  it('starts Google OAuth redirect flow', async () => {
    const user = userEvent.setup();
    mockAuthenticateWithRedirect.mockResolvedValueOnce(undefined);

    render(<AuthModal />);
    await user.click(screen.getByRole('button', { name: /Continue with Google/i }));

    await waitFor(() => {
      expect(mockAuthenticateWithRedirect).toHaveBeenCalledWith({
        strategy: 'oauth_google',
        redirectUrl: window.location.origin,
        redirectUrlComplete: window.location.origin,
      });
    });
  });

  it('handles Create Account and email verification code step', async () => {
    const user = userEvent.setup();
    mockSignUpCreate.mockResolvedValueOnce({ status: 'missing_requirements' });
    mockPrepareEmailAddressVerification.mockResolvedValueOnce(undefined);
    mockAttemptEmailAddressVerification.mockResolvedValueOnce({
      status: 'complete',
      createdSessionId: 'sess_signup_456',
    });
    mockSetSignUpActive.mockResolvedValueOnce(undefined);

    render(<AuthModal />);
    await user.click(screen.getByRole('tab', { name: /Create Account/i }));

    await user.type(screen.getByLabelText(/^Email$/i), 'new@example.com');
    await user.type(screen.getByLabelText(/^Username$/i), 'new_writer');
    await user.type(screen.getByLabelText(/^Password$/i), 'password123');
    await user.click(screen.getByRole('button', { name: /Create Account/i }));

    await waitFor(() => {
      expect(mockSignUpCreate).toHaveBeenCalledWith({
        emailAddress: 'new@example.com',
        username: 'new_writer',
        password: 'password123',
      });
    });
    expect(mockPrepareEmailAddressVerification).toHaveBeenCalledWith({
      strategy: 'email_code',
    });

    await user.type(screen.getByLabelText(/Email Verification Code/i), '654321');
    await user.click(screen.getByRole('button', { name: /Verify Email/i }));

    await waitFor(() => {
      expect(mockAttemptEmailAddressVerification).toHaveBeenCalledWith({
        code: '654321',
      });
    });
    expect(mockSetSignUpActive).toHaveBeenCalledWith({
      session: 'sess_signup_456',
    });
    expect(mockCloseAuthModal).toHaveBeenCalledTimes(1);
  });

  it('displays inline error alert when sign-in fails', async () => {
    const user = userEvent.setup();
    mockSignInCreate.mockRejectedValueOnce({
      errors: [{ longMessage: 'Invalid password. Please try again.' }],
    });

    render(<AuthModal />);
    await user.type(
      screen.getByLabelText(/Email or Username/i),
      'writer@example.com',
    );
    await user.type(screen.getByLabelText(/^Password$/i), 'wrong');
    await user.click(screen.getByRole('button', { name: /^Sign In$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Invalid password. Please try again.');
  });
});
