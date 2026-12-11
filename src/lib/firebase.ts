import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  RecaptchaVerifier,
  createUserWithEmailAndPassword,
  getAuth,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  sendSignInLinkToEmail,
  signInWithEmailAndPassword,
  signInWithEmailLink,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
  updateProfile,
  type ConfirmationResult,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type DocumentData,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AgentRole, ChatMessage, Conversation } from '../types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

const EMAIL_LINK_STORAGE_KEY = 'vellum_email_for_signin';

// ===============================================================
// Connection Verification
// ===============================================================

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

// ===============================================================
// Structured Firestore Error Handling
// ===============================================================

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ===============================================================
// Auth Helpers (Google, Email Link, Email/Password, Phone OTP)
// ===============================================================

export function subscribeAuthState(
  callback: (user: User | null) => void
): () => void {
  return onAuthStateChanged(auth, callback);
}

export function detectAuthProviderLabel(
  user: User | null
): 'google' | 'email-link' | 'password' | 'phone' | 'unknown' {
  if (!user) return 'unknown';
  const ids = user.providerData.map((p) => p.providerId);
  if (ids.includes('google.com')) return 'google';
  if (ids.includes('phone') || user.phoneNumber) return 'phone';
  if (ids.includes('password')) return 'password';
  if (ids.includes('emailLink')) return 'email-link';
  return user.email ? 'email-link' : 'unknown';
}

export function isUserSyncEligible(user: User | null): boolean {
  if (!user) return false;
  if (user.emailVerified) return true;
  return Boolean(
    user.phoneNumber || user.providerData.some((p) => p.providerId === 'phone')
  );
}

export function formatFirebaseAuthError(error: unknown): string {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const codeMatch = rawMessage.match(/\((auth\/[^)]+)\)/);
  const code =
    (typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '') ||
    (codeMatch ? codeMatch[1] : '');

  switch (code) {
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled yet in Firebase Console -> Authentication -> Sign-in method.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing authentication.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in popup is already open.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Try resetting your password or use Email Link sign-in.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-phone-number':
      return 'Enter your phone number in international E.164 format, e.g. +14155552671.';
    case 'auth/invalid-verification-code':
      return 'Invalid 6-digit OTP code. Check the SMS and try again.';
    case 'auth/code-expired':
      return 'This OTP code expired. Request a fresh code.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/billing-not-enabled':
      return 'Live SMS delivery requires Firebase Blaze billing, OR add test phone numbers + fixed OTP codes in Firebase Console -> Authentication -> Sign-in method -> Phone.';
    case 'auth/captcha-check-failed':
      return 'reCAPTCHA verification failed. Please reload and retry.';
    case 'auth/unauthorized-domain':
      return `Add "${typeof window !== 'undefined' ? window.location.hostname : 'this domain'}" to Firebase Console -> Authentication -> Settings -> Authorized domains.`;
    default:
      return rawMessage.replace(/^Firebase:\s*/i, '').trim() || 'Authentication failed.';
  }
}

export async function signInWithGooglePopup(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, provider);
  return credential.user;
}

export async function sendPasswordlessEmailLink(email: string): Promise<void> {
  const cleanEmail = email.trim().slice(0, 320);
  const redirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'http://localhost:3000/';
  await sendSignInLinkToEmail(auth, cleanEmail, {
    url: redirectUrl,
    handleCodeInApp: true,
  });
  try {
    localStorage.setItem(EMAIL_LINK_STORAGE_KEY, cleanEmail);
  } catch {
    // Ignore storage errors
  }
}

export function isIncomingEmailLinkUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return isSignInWithEmailLink(auth, window.location.href);
}

export function getPendingEmailLinkAddress(): string {
  try {
    return localStorage.getItem(EMAIL_LINK_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function clearPendingEmailLinkAddress(): void {
  try {
    localStorage.removeItem(EMAIL_LINK_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export async function completePasswordlessEmailLink(
  emailOverride?: string
): Promise<{ user: User | null; needsEmailPrompt: boolean }> {
  if (typeof window === 'undefined' || !isSignInWithEmailLink(auth, window.location.href)) {
    return { user: null, needsEmailPrompt: false };
  }

  const storedEmail = (emailOverride || getPendingEmailLinkAddress()).trim();
  if (!storedEmail) {
    return { user: null, needsEmailPrompt: true };
  }

  const result = await signInWithEmailLink(auth, storedEmail, window.location.href);
  clearPendingEmailLinkAddress();

  try {
    const url = new URL(window.location.href);
    ['apiKey', 'oobCode', 'mode', 'lang', 'continueUrl'].forEach((param) =>
      url.searchParams.delete(param)
    );
    const cleaned =
      url.pathname +
      (url.searchParams.toString() ? `?${url.searchParams.toString()}` : '') +
      url.hash;
    window.history.replaceState({}, document.title, cleaned);
  } catch {
    // Ignore URL cleanup errors
  }

  return { user: result.user, needsEmailPrompt: false };
}

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<User> {
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  return credential.user;
}

export async function signUpWithEmailPassword(
  email: string,
  password: string,
  displayName?: string
): Promise<User> {
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const cleanName = (displayName || '').trim().slice(0, 120);
  if (cleanName) {
    await updateProfile(credential.user, { displayName: cleanName });
  }
  await sendEmailVerification(credential.user);
  return credential.user;
}

export async function resendAccountEmailVerification(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('No active user session.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function reloadSignedInUser(): Promise<User | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  return auth.currentUser;
}

export async function sendAccountPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export function createPhoneRecaptchaVerifier(
  container: HTMLElement
): RecaptchaVerifier {
  return new RecaptchaVerifier(auth, container, {
    size: 'normal',
  });
}

export async function sendPhoneOtpCode(
  phoneE164: string,
  verifier: RecaptchaVerifier
): Promise<ConfirmationResult> {
  return signInWithPhoneNumber(auth, phoneE164.trim(), verifier);
}

export async function verifyPhoneOtpCode(
  confirmationResult: ConfirmationResult,
  otpCode: string
): Promise<User> {
  const cred = await confirmationResult.confirm(otpCode.trim());
  return cred.user;
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

// ===============================================================
// Firestore Sync Helpers (Blueprint-aligned validation & bounds)
// ===============================================================

const MAX_CLOUD_MESSAGES = 150;
const MAX_SINGLE_MESSAGE_CHARS = 32000;

function sanitizeIdForDoc(rawId: string, fallbackPrefix: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `${fallbackPrefix}_${Date.now()}`;
}

function sanitizeMessagesForFirestore(messages: ChatMessage[]): Record<string, unknown>[] {
  const completed = messages.filter((m) => !m.isStreaming);
  const sliced =
    completed.length > MAX_CLOUD_MESSAGES
      ? completed.slice(completed.length - MAX_CLOUD_MESSAGES)
      : completed;

  return sliced.map((msg) => {
    const out: Record<string, unknown> = {
      id: String(msg.id || `msg_${Date.now()}`).slice(0, 128),
      role: msg.role === 'user' ? 'user' : 'assistant',
      content: String(msg.content || '').slice(0, MAX_SINGLE_MESSAGE_CHARS),
      createdAt: typeof msg.createdAt === 'number' && msg.createdAt > 0 ? msg.createdAt : Date.now(),
    };
    if (msg.thinking) {
      out.thinking = String(msg.thinking).slice(0, 12000);
    }
    if (typeof msg.thinkingSeconds === 'number') {
      out.thinkingSeconds = msg.thinkingSeconds;
    }
    if (msg.model) {
      out.model = String(msg.model).slice(0, 160);
    }
    if (msg.error) {
      out.error = String(msg.error).slice(0, 1000);
    }
    if (msg.interrupted) {
      out.interrupted = true;
    }
    if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      out.attachments = msg.attachments.slice(0, 6).map((a) => ({
        id: String(a.id || '').slice(0, 128),
        name: String(a.name || '').slice(0, 200),
        size: typeof a.size === 'number' ? a.size : 0,
        content: String(a.content || '').slice(0, 4000),
      }));
    }
    return out;
  });
}

function resolveTimestampMs(value: unknown, fallbackMs: number): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (
    typeof value === 'object' &&
    value !== null &&
    'toMillis' in value &&
    typeof (value as { toMillis?: unknown }).toMillis === 'function'
  ) {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return fallbackMs;
}

export async function syncUserProfileToFirestore(user: User): Promise<void> {
  if (!isUserSyncEligible(user)) return;
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);

  const profilePayload = {
    uid: user.uid.slice(0, 128),
    displayName: (
      user.displayName ||
      user.email?.split('@')[0] ||
      user.phoneNumber ||
      'Vellum User'
    ).slice(0, 120),
    email: (user.email || '').slice(0, 320),
    phoneNumber: (user.phoneNumber || '').slice(0, 40),
    photoURL: (user.photoURL || '').slice(0, 1024),
    authProvider: detectAuthProviderLabel(user),
    updatedAt: serverTimestamp(),
  };

  let exists = false;
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  try {
    if (!exists) {
      await setDoc(ref, {
        ...profilePayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, profilePayload);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      exists ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

function parseConversationDoc(
  docId: string,
  data: DocumentData
): Conversation {
  const convId = String(data.id || docId);
  const rawMessages = Array.isArray(data.messages) ? data.messages : [];
  const parsedMessages: ChatMessage[] = rawMessages.map(
    (m: Record<string, unknown>, idx: number) => ({
      id: String(m.id || `${convId}_m_${idx}`),
      role: m.role === 'user' ? 'user' : 'assistant',
      content: String(m.content || ''),
      thinking: typeof m.thinking === 'string' ? m.thinking : undefined,
      thinkingSeconds:
        typeof m.thinkingSeconds === 'number' ? m.thinkingSeconds : undefined,
      model: typeof m.model === 'string' ? m.model : undefined,
      error: typeof m.error === 'string' ? m.error : undefined,
      interrupted: m.interrupted === true ? true : undefined,
      attachments: Array.isArray(m.attachments)
        ? (m.attachments as ChatMessage['attachments'])
        : undefined,
      createdAt:
        typeof m.createdAt === 'number' && m.createdAt > 0
          ? m.createdAt
          : Date.now(),
      isStreaming: false,
    })
  );
  return {
    id: convId,
    title: String(data.title || 'New chat'),
    roleId: String(data.roleId || 'general'),
    model: String(data.model || ''),
    messages: parsedMessages,
    updatedAt: resolveTimestampMs(data.updatedAt, Date.now()),
  };
}

function parseRoleDoc(docId: string, data: DocumentData): AgentRole {
  const roleId = String(data.id || docId);
  return {
    id: roleId,
    name: String(data.name || 'Custom Role'),
    tagline: String(data.tagline || ''),
    instructions: String(data.instructions || ''),
    temperature:
      typeof data.temperature === 'number'
        ? Math.min(2, Math.max(0, data.temperature))
        : 0.7,
    isCustom: true,
  };
}

export function subscribeCloudConversations(
  uid: string,
  onUpdate: (
    conversations: Conversation[],
    knownIds: Set<string>,
    removedIds: Set<string>
  ) => void,
  onError: (error: unknown) => void
): () => void {
  const convPath = `users/${uid}/conversations`;
  const convQuery = query(
    collection(db, 'users', uid, 'conversations'),
    orderBy('updatedAt', 'desc'),
    limit(40)
  );
  return onSnapshot(
    convQuery,
    (snapshot) => {
      const conversations: Conversation[] = [];
      const knownIds = new Set<string>();
      const removedIds = new Set<string>();

      snapshot.forEach((docSnap) => {
        const parsed = parseConversationDoc(docSnap.id, docSnap.data());
        knownIds.add(parsed.id);
        conversations.push(parsed);
      });

      snapshot.docChanges().forEach((change) => {
        if (change.type === 'removed') {
          removedIds.add(String(change.doc.data().id || change.doc.id));
        }
      });

      onUpdate(conversations, knownIds, removedIds);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, convPath);
      } catch (wrapped) {
        onError(wrapped);
      }
    }
  );
}

export function subscribeCloudRoles(
  uid: string,
  onUpdate: (
    roles: AgentRole[],
    knownIds: Set<string>,
    removedIds: Set<string>
  ) => void,
  onError: (error: unknown) => void
): () => void {
  const rolesPath = `users/${uid}/roles`;
  const rolesQuery = query(collection(db, 'users', uid, 'roles'), limit(40));
  return onSnapshot(
    rolesQuery,
    (snapshot) => {
      const roles: AgentRole[] = [];
      const knownIds = new Set<string>();
      const removedIds = new Set<string>();

      snapshot.forEach((docSnap) => {
        const parsed = parseRoleDoc(docSnap.id, docSnap.data());
        knownIds.add(parsed.id);
        roles.push(parsed);
      });

      snapshot.docChanges().forEach((change) => {
        if (change.type === 'removed') {
          removedIds.add(String(change.doc.data().id || change.doc.id));
        }
      });

      onUpdate(roles, knownIds, removedIds);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, rolesPath);
      } catch (wrapped) {
        onError(wrapped);
      }
    }
  );
}

export async function fetchCloudWorkspace(uid: string): Promise<{
  conversations: Conversation[];
  roles: AgentRole[];
  knownConvIds: Set<string>;
  knownRoleIds: Set<string>;
}> {
  const convPath = `users/${uid}/conversations`;
  const rolesPath = `users/${uid}/roles`;

  const conversations: Conversation[] = [];
  const roles: AgentRole[] = [];
  const knownConvIds = new Set<string>();
  const knownRoleIds = new Set<string>();

  try {
    const convQuery = query(
      collection(db, 'users', uid, 'conversations'),
      orderBy('updatedAt', 'desc'),
      limit(40)
    );
    const convSnap = await getDocs(convQuery);
    convSnap.forEach((docSnap) => {
      const parsed = parseConversationDoc(docSnap.id, docSnap.data());
      knownConvIds.add(parsed.id);
      conversations.push(parsed);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, convPath);
  }

  try {
    const rolesQuery = query(collection(db, 'users', uid, 'roles'), limit(40));
    const rolesSnap = await getDocs(rolesQuery);
    rolesSnap.forEach((docSnap) => {
      const parsed = parseRoleDoc(docSnap.id, docSnap.data());
      knownRoleIds.add(parsed.id);
      roles.push(parsed);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, rolesPath);
  }

  return { conversations, roles, knownConvIds, knownRoleIds };
}

export async function saveCloudConversation(
  uid: string,
  conv: Conversation,
  knownConvIds: Set<string>
): Promise<void> {
  const cleanId = sanitizeIdForDoc(conv.id, 'chat');
  const path = `users/${uid}/conversations/${cleanId}`;
  const ref = doc(db, 'users', uid, 'conversations', cleanId);

  const mutableFields = {
    title: String(conv.title || 'New chat').slice(0, 240),
    roleId: String(conv.roleId || 'general').slice(0, 128),
    model: String(conv.model || '').slice(0, 160),
    messages: sanitizeMessagesForFirestore(conv.messages),
    updatedAt: serverTimestamp(),
  };

  const exists = knownConvIds.has(cleanId);
  try {
    if (exists) {
      try {
        await updateDoc(ref, mutableFields);
      } catch (updateErr) {
        const code =
          typeof updateErr === 'object' &&
          updateErr !== null &&
          'code' in updateErr
            ? String((updateErr as { code?: unknown }).code)
            : '';
        if (code === 'not-found') {
          await setDoc(ref, {
            id: cleanId,
            ownerId: uid.slice(0, 128),
            ...mutableFields,
          });
          knownConvIds.add(cleanId);
        } else {
          throw updateErr;
        }
      }
    } else {
      await setDoc(ref, {
        id: cleanId,
        ownerId: uid.slice(0, 128),
        ...mutableFields,
      });
      knownConvIds.add(cleanId);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      exists ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

export async function deleteCloudConversation(
  uid: string,
  convId: string,
  knownConvIds?: Set<string>
): Promise<void> {
  const cleanId = sanitizeIdForDoc(convId, 'chat');
  const path = `users/${uid}/conversations/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'conversations', cleanId));
    knownConvIds?.delete(cleanId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveCloudRole(
  uid: string,
  role: AgentRole,
  knownRoleIds: Set<string>
): Promise<void> {
  const cleanId = sanitizeIdForDoc(role.id, 'role');
  const path = `users/${uid}/roles/${cleanId}`;
  const ref = doc(db, 'users', uid, 'roles', cleanId);

  const mutableFields = {
    name: String(role.name || 'Custom Role').trim().slice(0, 80) || 'Custom Role',
    tagline: String(role.tagline || '').slice(0, 160),
    instructions: String(role.instructions || '').slice(0, 8000),
    temperature: Math.min(
      2,
      Math.max(0, typeof role.temperature === 'number' ? role.temperature : 0.7)
    ),
    updatedAt: serverTimestamp(),
  };

  const exists = knownRoleIds.has(cleanId);
  try {
    if (exists) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        id: cleanId,
        ownerId: uid.slice(0, 128),
        ...mutableFields,
      });
      knownRoleIds.add(cleanId);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      exists ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

export async function deleteCloudRole(
  uid: string,
  roleId: string,
  knownRoleIds?: Set<string>
): Promise<void> {
  const cleanId = sanitizeIdForDoc(roleId, 'role');
  const path = `users/${uid}/roles/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'roles', cleanId));
    knownRoleIds?.delete(cleanId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
