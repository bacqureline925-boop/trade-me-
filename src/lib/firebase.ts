import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type UserCredential,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  setLogLevel,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

try {
  setLogLevel('silent');
} catch {
  // Ignore if log level setting fails
}

if (typeof window !== 'undefined') {
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    const firstStr = typeof args[0] === 'string' ? args[0] : '';
    if (
      firstStr.includes('Disconnecting idle stream') ||
      firstStr.includes('Timed out waiting for new targets') ||
      (args[1] && typeof args[1] === 'string' && args[1].includes('Disconnecting idle stream'))
    ) {
      return;
    }
    origConsoleError.apply(console, args);
  };
}

const app = initializeApp(firebaseConfig);

function createResilientFirestore(): Firestore {
  try {
    const hasIndexedDb = typeof window !== 'undefined' && Boolean(window.indexedDB);
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true,
        localCache: hasIndexedDb
          ? persistentLocalCache({
              tabManager: persistentMultipleTabManager(),
            })
          : memoryLocalCache(),
      },
      firebaseConfig.firestoreDatabaseId,
    );
  } catch {
    try {
      return initializeFirestore(
        app,
        {
          experimentalAutoDetectLongPolling: true,
          localCache: memoryLocalCache(),
        },
        firebaseConfig.firestoreDatabaseId,
      );
    } catch {
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
}

export const db = createResilientFirestore();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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

export function isFirestoreOfflineError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '').toLowerCase()
      : '';
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'auth/network-request-failed' ||
    msg.includes('the client is offline') ||
    msg.includes('client is offline') ||
    msg.includes('auth/network-request-failed') ||
    msg.includes('network-request-failed')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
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

export async function testFirestoreConnection(): Promise<void> {
  try {
    await auth.authStateReady();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      // Retry once after transient auth token refresh or preview iframe startup settles
      await new Promise((r) => setTimeout(r, 1500));
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (retryError) {
        if (isFirestoreOfflineError(retryError)) {
          console.error('Please check your Firebase configuration.');
        }
      }
    }
  }
}

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  switch (code) {
    case 'auth/unauthorized-domain':
      return `Google sign-in is blocked for "${host}". Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`;
    case 'auth/operation-not-allowed':
      return 'Google Sign-In provider is not enabled yet. Enable Google under Firebase Console → Authentication → Sign-in method.';
    case 'auth/popup-blocked':
      return 'Popup was blocked by the browser. Attempting redirect sign-in instead...';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in window was closed before completing sign-in.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in popup was already open. Please try clicking Sign in once.';
    case 'auth/network-request-failed':
      return 'Network error during Google sign-in. Check your connection and try again.';
    case 'auth/internal-error':
      return 'Browser blocked third-party auth cookies in preview. Try opening the app in its own tab or allow popups/cookies.';
    default:
      return error instanceof Error ? error.message : 'Google sign-in failed. Please try again.';
  }
}

export async function handleGoogleRedirectResult(): Promise<UserCredential | null> {
  try {
    return await getRedirectResult(auth);
  } catch (error) {
    console.warn('Google redirect sign-in result error:', error);
    throw new Error(formatFirebaseAuthError(error));
  }
}

export async function signInWithGooglePopup(): Promise<UserCredential | null> {
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';

    if (code === 'auth/popup-blocked') {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }

    throw new Error(formatFirebaseAuthError(error));
  }
}

export async function signOutUser() {
  return signOut(auth);
}

testFirestoreConnection();
