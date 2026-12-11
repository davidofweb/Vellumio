import React, { useEffect, useRef, useState } from 'react';
import type { ConfirmationResult, RecaptchaVerifier, User as FirebaseUser } from 'firebase/auth';
import {
  AlertCircle,
  Check,
  Cloud,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Smartphone,
  User as UserIcon,
  X,
} from './RareIcons';
import {
  FIREBASE_PROJECT_ID,
  clearPendingEmailLinkAddress,
  completePasswordlessEmailLink,
  createPhoneRecaptchaVerifier,
  detectAuthProviderLabel,
  formatFirebaseAuthError,
  getPendingEmailLinkAddress,
  isUserSyncEligible,
  reloadSignedInUser,
  resendAccountEmailVerification,
  sendAccountPasswordReset,
  sendPasswordlessEmailLink,
  sendPhoneOtpCode,
  signInWithEmailPassword,
  signInWithGooglePopup,
  signOutAccount,
  signUpWithEmailPassword,
  verifyPhoneOtpCode,
} from '../lib/firebase';

type AuthTab = 'google' | 'email' | 'phone';
type EmailMode = 'link' | 'password';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: FirebaseUser | null;
  pendingEmailLinkPrompt: boolean;
  onClearPendingEmailLinkPrompt: () => void;
  isSyncingCloud: boolean;
  lastCloudSyncAt: number | null;
  cloudSyncError: string | null;
  onTriggerManualSync: () => Promise<void>;
}

function getProviderBadgeText(user: FirebaseUser): string {
  const kind = detectAuthProviderLabel(user);
  switch (kind) {
    case 'google':
      return 'Google Account';
    case 'email-link':
      return 'Email Sign-In Link';
    case 'password':
      return 'Email & Password';
    case 'phone':
      return 'Phone SMS OTP';
    default:
      return 'Authenticated';
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  user,
  pendingEmailLinkPrompt,
  onClearPendingEmailLinkPrompt,
  isSyncingCloud,
  lastCloudSyncAt,
  cloudSyncError,
  onTriggerManualSync,
}) => {
  const [activeTab, setActiveTab] = useState<AuthTab>('google');
  const [emailMode, setEmailMode] = useState<EmailMode>('link');
  const [passwordFlow, setPasswordFlow] = useState<'signin' | 'signup'>('signin');

  const [email, setEmail] = useState<string>(() => getPendingEmailLinkAddress());
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [phoneInput, setPhoneInput] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmationResult | null>(null);
  const [otpCooldown, setOtpCooldown] = useState(0);

  const [emailLinkSentTo, setEmailLinkSentTo] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);

  const recaptchaHostRef = useRef<HTMLDivElement | null>(null);
  const recaptchaVerifierRef = useRef<RecaptchaVerifier | null>(null);

  const clearRecaptcha = () => {
    if (recaptchaVerifierRef.current) {
      try {
        recaptchaVerifierRef.current.clear();
      } catch {
        // Ignore cleanup errors
      }
      recaptchaVerifierRef.current = null;
    }
    if (recaptchaHostRef.current) {
      recaptchaHostRef.current.innerHTML = '';
    }
  };

  useEffect(() => {
    if (!isOpen) {
      clearRecaptcha();
      return;
    }
    if (pendingEmailLinkPrompt) {
      setActiveTab('email');
      setEmailMode('link');
    }
  }, [isOpen, pendingEmailLinkPrompt]);

  useEffect(() => {
    if (activeTab !== 'phone' || user) {
      clearRecaptcha();
    }
  }, [activeTab, user]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpCooldown]);

  if (!isOpen) return null;

  const resetMessages = () => {
    setFeedbackError(null);
    setFeedbackSuccess(null);
  };

  const handleGoogleSignIn = async () => {
    resetMessages();
    setBusyAction('google');
    try {
      await signInWithGooglePopup();
      onClose();
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendEmailLink = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const clean = email.trim();
    if (!clean) {
      setFeedbackError('Enter your email address.');
      return;
    }

    if (pendingEmailLinkPrompt) {
      setBusyAction('complete-link');
      try {
        await completePasswordlessEmailLink(clean);
        onClearPendingEmailLinkPrompt();
        setFeedbackSuccess('Signed in via Email Link.');
        onClose();
      } catch (err) {
        setFeedbackError(formatFirebaseAuthError(err));
      } finally {
        setBusyAction(null);
      }
      return;
    }

    setBusyAction('email-link');
    try {
      await sendPasswordlessEmailLink(clean);
      setEmailLinkSentTo(clean);
      setFeedbackSuccess(
        `Sign-in link sent to ${clean}. Open it on this device to finish signing in.`
      );
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleEmailPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!email.trim() || !password) {
      setFeedbackError('Enter both email and password.');
      return;
    }

    setBusyAction('password');
    try {
      if (passwordFlow === 'signup') {
        await signUpWithEmailPassword(email, password, displayName);
        setFeedbackSuccess(
          'Account created. Check your inbox and click the verification link to unlock cloud sync.'
        );
      } else {
        await signInWithEmailPassword(email, password);
        onClose();
      }
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleForgotPassword = async () => {
    resetMessages();
    if (!email.trim()) {
      setFeedbackError('Enter your email address first to receive a password reset link.');
      return;
    }
    setBusyAction('reset-pw');
    try {
      await sendAccountPasswordReset(email);
      setFeedbackSuccess(`Password reset email sent to ${email.trim()}.`);
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const cleaned = phoneInput.replace(/[\s()-]/g, '');
    if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) {
      setFeedbackError(
        'Include your country code in E.164 format, e.g. +14155552671 or +447700900123.'
      );
      return;
    }

    setBusyAction('send-otp');
    try {
      clearRecaptcha();
      if (!recaptchaHostRef.current) {
        throw new Error('Verification widget is not ready yet.');
      }
      const verifier = createPhoneRecaptchaVerifier(recaptchaHostRef.current);
      recaptchaVerifierRef.current = verifier;
      const result = await sendPhoneOtpCode(cleaned, verifier);
      setConfirmationResult(result);
      setOtpCode('');
      setOtpCooldown(45);
      setFeedbackSuccess(`6-digit OTP code sent to ${cleaned}.`);
    } catch (err) {
      clearRecaptcha();
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!confirmationResult) {
      setFeedbackError('Request an OTP code first.');
      return;
    }
    const cleanOtp = otpCode.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setFeedbackError('Enter the 6-digit verification code.');
      return;
    }

    setBusyAction('verify-otp');
    try {
      await verifyPhoneOtpCode(confirmationResult, cleanOtp);
      clearRecaptcha();
      setConfirmationResult(null);
      setOtpCode('');
      onClose();
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResendVerification = async () => {
    resetMessages();
    setBusyAction('resend-verify');
    try {
      await resendAccountEmailVerification();
      setFeedbackSuccess('Verification email sent. Check your inbox and spam folder.');
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshVerification = async () => {
    resetMessages();
    setBusyAction('refresh-user');
    try {
      const updated = await reloadSignedInUser();
      if (updated && isUserSyncEligible(updated)) {
        setFeedbackSuccess('Email verified. Cloud sync is now active.');
        await onTriggerManualSync();
      } else {
        setFeedbackError(
          'Email is not verified yet. Open the verification link in your inbox first.'
        );
      }
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignOut = async () => {
    resetMessages();
    setBusyAction('signout');
    try {
      await signOutAccount();
      onClose();
    } catch (err) {
      setFeedbackError(formatFirebaseAuthError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const syncEligible = isUserSyncEligible(user);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Account and Cloud Sync"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[460px] max-h-[92dvh] overflow-y-auto rounded-t-[28px] sm:rounded-[28px] liquid-glass-strong p-5 sm:p-6 space-y-5 animate-optimus-in"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="font-mono text-[11px] text-muted-foreground block mb-1">
              {user ? 'Account & Cloud Vault' : 'Sign In to Vellum'}
            </span>
            <h2 className="font-display text-2xl sm:text-[28px] leading-tight text-foreground">
              {user
                ? user.displayName || user.email || user.phoneNumber || 'Signed In'
                : 'Sync chats across devices'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="min-h-[38px] min-w-[38px] rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Feedback Banners */}
        {feedbackError && (
          <div className="p-3.5 rounded-2xl border border-destructive/40 bg-destructive/10 text-xs text-destructive flex items-start gap-2.5 leading-relaxed">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{feedbackError}</span>
          </div>
        )}

        {feedbackSuccess && (
          <div className="p-3.5 rounded-2xl liquid-glass-subtle text-xs text-foreground flex items-start gap-2.5 leading-relaxed">
            <Check className="w-4 h-4 shrink-0 mt-0.5 text-foreground" />
            <span className="min-w-0 break-words">{feedbackSuccess}</span>
          </div>
        )}

        {user ? (
          /* Signed-In Account Management Panel */
          <div className="space-y-4">
            <div className="p-4 rounded-2xl liquid-glass-subtle flex items-center gap-3.5">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Account avatar'}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-full object-cover border border-[var(--glass-border)] shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-full liquid-glass flex items-center justify-center text-foreground shrink-0">
                  <UserIcon className="w-5 h-5" />
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-sm font-semibold text-foreground truncate">
                  {user.displayName || user.email || user.phoneNumber || 'Vellum Member'}
                </div>
                {(user.email || user.phoneNumber) && (
                  <div className="text-xs font-mono text-muted-foreground truncate">
                    {user.email || user.phoneNumber}
                  </div>
                )}
                <div className="text-[11px] font-mono text-muted-foreground">
                  {getProviderBadgeText(user)}
                </div>
              </div>
            </div>

            {!syncEligible ? (
              <div className="p-4 rounded-2xl border border-foreground/20 bg-foreground/[0.04] space-y-3">
                <div className="text-xs text-foreground leading-relaxed">
                  Verify your email address first to unlock Firestore cloud sync across devices. Your chats stay safely saved on this device in the meantime.
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleRefreshVerification}
                    className="min-h-[38px] px-3.5 rounded-full bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    {busyAction === 'refresh-user' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>I Verified</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleResendVerification}
                    className="min-h-[38px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-xs font-medium text-foreground transition-colors disabled:opacity-50"
                  >
                    {busyAction === 'resend-verify' ? 'Sending...' : 'Resend Email'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-2xl liquid-glass-subtle space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Cloud className="w-4 h-4 text-foreground shrink-0" />
                    <span className="text-xs font-medium text-foreground">
                      Firestore Cloud Sync Active
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isSyncingCloud}
                    onClick={() => void onTriggerManualSync()}
                    className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-[11px] font-mono font-medium text-foreground inline-flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
                  >
                    {isSyncingCloud ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>{isSyncingCloud ? 'Syncing' : 'Sync now'}</span>
                  </button>
                </div>

                <p className="text-[11px] font-mono text-muted-foreground">
                  {lastCloudSyncAt
                    ? `Last synced ${new Date(lastCloudSyncAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : 'Private chats and custom roles sync automatically on completion.'}
                </p>

                {cloudSyncError && (
                  <p className="text-[11px] text-destructive break-words">
                    {cloudSyncError}
                  </p>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleSignOut}
              className="w-full min-h-[44px] px-4 rounded-2xl liquid-glass-subtle hover:bg-destructive/10 hover:text-destructive text-xs font-semibold text-foreground inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              {busyAction === 'signout' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogOut className="w-4 h-4" />
              )}
              <span>Sign out</span>
            </button>
          </div>
        ) : (
          /* Signed-Out Sign-In Options (Google | Email | Phone OTP) */
          <div className="space-y-4">
            <div
              role="tablist"
              aria-label="Sign-in method"
              className="p-1 rounded-full liquid-glass-tab-track grid grid-cols-3 gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'google'}
                onClick={() => {
                  resetMessages();
                  setActiveTab('google');
                }}
                className={`min-h-[36px] px-2.5 rounded-full text-xs whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${
                  activeTab === 'google'
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
              >
                <span>Google</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'email'}
                onClick={() => {
                  resetMessages();
                  setActiveTab('email');
                }}
                className={`min-h-[36px] px-2.5 rounded-full text-xs whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${
                  activeTab === 'email'
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
              >
                <Mail className="w-3.5 h-3.5 shrink-0" />
                <span>Email</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'phone'}
                onClick={() => {
                  resetMessages();
                  setActiveTab('phone');
                }}
                className={`min-h-[36px] px-2.5 rounded-full text-xs whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${
                  activeTab === 'phone'
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5 shrink-0" />
                <span>OTP</span>
              </button>
            </div>

            {activeTab === 'google' && (
              <div className="space-y-4 pt-1">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  One-tap popup sign-in with your Google account. Your conversations and custom roles sync privately to Firestore.
                </p>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleGoogleSignIn}
                  className="w-full min-h-[48px] px-5 rounded-2xl bg-foreground text-background hover:bg-foreground/90 text-sm font-semibold inline-flex items-center justify-center gap-3 transition-colors disabled:opacity-50"
                >
                  {busyAction === 'google' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                      />
                    </svg>
                  )}
                  <span>
                    {busyAction === 'google' ? 'Connecting...' : 'Continue with Google'}
                  </span>
                </button>
              </div>
            )}

            {activeTab === 'email' && (
              <div className="space-y-4">
                <div className="p-1 rounded-full liquid-glass-tab-track grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setEmailMode('link');
                    }}
                    className={`min-h-[34px] px-3 rounded-full text-xs whitespace-nowrap ${
                      emailMode === 'link'
                        ? 'liquid-glass-tab-active'
                        : 'liquid-glass-tab'
                    }`}
                  >
                    Email Link
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setEmailMode('password');
                    }}
                    className={`min-h-[34px] px-3 rounded-full text-xs whitespace-nowrap ${
                      emailMode === 'password'
                        ? 'liquid-glass-tab-active'
                        : 'liquid-glass-tab'
                    }`}
                  >
                    Email &amp; Password
                  </button>
                </div>

                {emailMode === 'link' ? (
                  <form onSubmit={handleSendEmailLink} className="space-y-3.5">
                    {pendingEmailLinkPrompt && (
                      <div className="p-3 rounded-xl liquid-glass-subtle text-xs text-foreground leading-relaxed">
                        Confirm the email address that received this sign-in link to complete signing in.
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <label className="block font-mono text-xs text-muted-foreground">
                        Email address
                      </label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@domain.com"
                        autoComplete="email"
                        required
                        className="w-full h-11 px-3.5 rounded-xl liquid-glass-subtle text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="w-full min-h-[46px] px-5 rounded-2xl bg-foreground text-background hover:bg-foreground/90 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {busyAction === 'email-link' || busyAction === 'complete-link' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Mail className="w-4 h-4" />
                      )}
                      <span>
                        {pendingEmailLinkPrompt
                          ? 'Complete Email Link Sign-In'
                          : emailLinkSentTo
                            ? 'Resend Sign-In Link'
                            : 'Send Passwordless Sign-In Link'}
                      </span>
                    </button>

                    {pendingEmailLinkPrompt && (
                      <button
                        type="button"
                        onClick={() => {
                          clearPendingEmailLinkAddress();
                          onClearPendingEmailLinkPrompt();
                        }}
                        className="w-full min-h-[36px] text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Cancel email link completion
                      </button>
                    )}

                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Requires <span className="font-mono">Email/Password</span> +{' '}
                      <span className="font-mono">Email link (passwordless)</span> enabled in Firebase Console (<span className="font-mono">{FIREBASE_PROJECT_ID}</span>).
                    </p>
                  </form>
                ) : (
                  <form onSubmit={handleEmailPasswordSubmit} className="space-y-3.5">
                    {passwordFlow === 'signup' && (
                      <div className="space-y-1.5">
                        <label className="block font-mono text-xs text-muted-foreground">
                          Display name (optional)
                        </label>
                        <input
                          type="text"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="Your name"
                          maxLength={120}
                          className="w-full h-11 px-3.5 rounded-xl liquid-glass-subtle text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                        />
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <label className="block font-mono text-xs text-muted-foreground">
                        Email address
                      </label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@domain.com"
                        autoComplete="email"
                        required
                        className="w-full h-11 px-3.5 rounded-xl liquid-glass-subtle text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="block font-mono text-xs text-muted-foreground">
                          Password
                        </label>
                        {passwordFlow === 'signin' && (
                          <button
                            type="button"
                            onClick={handleForgotPassword}
                            className="text-[11px] font-mono text-muted-foreground hover:text-foreground transition-colors"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="At least 6 characters"
                          autoComplete={
                            passwordFlow === 'signup' ? 'new-password' : 'current-password'
                          }
                          required
                          className="w-full h-11 pl-3.5 pr-11 rounded-xl liquid-glass-subtle text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1 top-1 h-9 w-9 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="w-full min-h-[46px] px-5 rounded-2xl bg-foreground text-background hover:bg-foreground/90 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {busyAction === 'password' && (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      )}
                      <span>
                        {passwordFlow === 'signup' ? 'Create Account' : 'Sign In'}
                      </span>
                    </button>

                    <div className="flex items-center justify-between text-xs pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          resetMessages();
                          setPasswordFlow((m) => (m === 'signin' ? 'signup' : 'signin'));
                        }}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {passwordFlow === 'signin'
                          ? 'Need an account? Sign up'
                          : 'Already have an account? Sign in'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {activeTab === 'phone' && (
              <div className="space-y-4">
                {!confirmationResult ? (
                  <form onSubmit={handleSendPhoneOtp} className="space-y-3.5">
                    <div className="space-y-1.5">
                      <label className="block font-mono text-xs text-muted-foreground">
                        Phone number (international format)
                      </label>
                      <input
                        type="tel"
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        placeholder="+14155552671"
                        autoComplete="tel"
                        required
                        className="w-full h-11 px-3.5 rounded-xl liquid-glass-subtle font-mono text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>

                    <div
                      ref={recaptchaHostRef}
                      className="min-h-[20px] flex justify-center overflow-x-auto"
                    />

                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="w-full min-h-[46px] px-5 rounded-2xl bg-foreground text-background hover:bg-foreground/90 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {busyAction === 'send-otp' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Smartphone className="w-4 h-4" />
                      )}
                      <span>
                        {busyAction === 'send-otp'
                          ? 'Sending OTP...'
                          : 'Send 6-Digit SMS OTP'}
                      </span>
                    </button>

                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Requires <span className="font-mono">Phone</span> enabled in Firebase Console -&gt; Authentication -&gt; Sign-in method (<span className="font-mono">{FIREBASE_PROJECT_ID}</span>).
                    </p>
                  </form>
                ) : (
                  <form onSubmit={handleVerifyPhoneOtp} className="space-y-3.5">
                    <div className="space-y-1.5">
                      <label className="block font-mono text-xs text-muted-foreground">
                        6-digit verification code
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="123456"
                        required
                        className="w-full h-12 px-4 rounded-xl liquid-glass-subtle font-mono text-center tracking-[0.35em] text-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="w-full min-h-[46px] px-5 rounded-2xl bg-foreground text-background hover:bg-foreground/90 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {busyAction === 'verify-otp' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Check className="w-4 h-4" />
                      )}
                      <span>
                        {busyAction === 'verify-otp'
                          ? 'Verifying...'
                          : 'Verify OTP & Sign In'}
                      </span>
                    </button>

                    <div className="flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          resetMessages();
                          clearRecaptcha();
                          setConfirmationResult(null);
                          setOtpCode('');
                        }}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Change phone number
                      </button>
                      <span className="font-mono text-muted-foreground tabular-nums">
                        {otpCooldown > 0 ? `Retry in ${otpCooldown}s` : 'Ready'}
                      </span>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
