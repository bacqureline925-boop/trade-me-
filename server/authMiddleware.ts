import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedFirebaseAuth {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      verifiedAuth?: VerifiedFirebaseAuth;
    }
  }
}

let cachedAdminApp: App | null = null;
let cachedProjectId: string | null = null;

function resolveFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  if (process.env.FIREBASE_PROJECT_ID) {
    cachedProjectId = process.env.FIREBASE_PROJECT_ID.trim();
    return cachedProjectId;
  }
  if (process.env.GOOGLE_CLOUD_PROJECT) {
    cachedProjectId = process.env.GOOGLE_CLOUD_PROJECT.trim();
    return cachedProjectId;
  }
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) {
        cachedProjectId = parsed.projectId.trim();
        return cachedProjectId;
      }
    }
  } catch {
    // Ignore config read error; handled below
  }
  throw new Error('Firebase projectId is not configured in firebase-applet-config.json or FIREBASE_PROJECT_ID.');
}

function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps();
  if (existing.length > 0) {
    cachedAdminApp = existing[0];
    return cachedAdminApp;
  }
  // Safe on ANY project (including AI Studio Starter Tier):
  // verifyIdToken() validates RS256 signatures against Google's public certs and requires NO IAM.
  // Do NOT initialize Firestore Admin or Auth Admin user-management calls here without confirmed IAM.
  const projectId = resolveFirebaseProjectId();
  cachedAdminApp = initializeApp({ projectId });
  return cachedAdminApp;
}

export interface BearerTokenVerificationResult {
  ok: boolean;
  status: number;
  error?: string;
  auth?: VerifiedFirebaseAuth;
}

export function extractBearerToken(authorizationHeader?: string): string | null {
  if (!authorizationHeader || typeof authorizationHeader !== 'string') return null;
  const match = authorizationHeader.match(/^Bearer\s+([A-Za-z0-9._\-]+)$/i);
  return match?.[1] || null;
}

/**
 * Verifies a Firebase ID token from an Authorization Bearer header.
 * Never trusts unsigned JWTs, query params, or client-supplied ownerId fields.
 */
export async function verifyBearerIdToken(
  authorizationHeader?: string,
  opts?: { requireEmailVerified?: boolean; verifier?: (token: string) => Promise<{ uid: string; email?: string; email_verified?: boolean }> },
): Promise<BearerTokenVerificationResult> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication required. Provide a valid Authorization: Bearer <Firebase ID token> header.',
    };
  }

  try {
    const decoded = opts?.verifier
      ? await opts.verifier(token)
      : await getAuth(getFirebaseAdminApp()).verifyIdToken(token, false);

    if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid.trim()) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid Firebase ID token: missing user identifier.',
      };
    }

    const requireVerified = opts?.requireEmailVerified !== false;
    const isVerified = Boolean(decoded.email_verified);
    if (requireVerified && !isVerified) {
      return {
        ok: false,
        status: 403,
        error: 'Verified email address is required for protected knowledge and ingestion operations.',
      };
    }

    return {
      ok: true,
      status: 200,
      auth: {
        uid: decoded.uid.trim(),
        email: typeof decoded.email === 'string' ? decoded.email : undefined,
        emailVerified: isVerified,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: `Invalid or expired Firebase ID token: ${err instanceof Error ? err.message : 'verification failed'}.`,
    };
  }
}

/**
 * Express middleware enforcing verified Firebase ID token auth on protected routes.
 * Rejects spoofed ownerId fields in body/query when they disagree with verified uid.
 */
export function requireFirebaseAuth(req: Request, res: Response, next: NextFunction): void {
  void verifyBearerIdToken(req.headers.authorization, { requireEmailVerified: true }).then((result) => {
    if (!result.ok || !result.auth) {
      res.status(result.status).json({ error: result.error || 'Unauthorized' });
      return;
    }

    const bodyOwner =
      req.body && typeof req.body === 'object' && 'ownerId' in req.body
        ? String((req.body as { ownerId?: unknown }).ownerId || '').trim()
        : '';
    const queryOwner =
      typeof req.query?.ownerId === 'string' ? req.query.ownerId.trim() : '';
    const suppliedOwner = bodyOwner || queryOwner;
    if (suppliedOwner && suppliedOwner !== result.auth.uid) {
      res.status(403).json({
        error: 'Owner mismatch: supplied ownerId does not match the authenticated Firebase user.',
      });
      return;
    }

    req.verifiedAuth = result.auth;
    next();
  });
}

/**
 * Verifies auth for /api/knowledge/analyze* routes:
 * - If Authorization header is present OR body.ownerId is non-guest, enforces verified Firebase ID token
 *   and rejects spoofed mismatched ownerId with 401/403.
 * - Allows unauthenticated guest preview ONLY when no Authorization header and ownerId is absent/'guest'.
 */
export async function verifyOptionalAnalyzeRequestAuth(
  req: Pick<Request, 'headers' | 'body'>,
  opts?: { verifier?: (token: string) => Promise<{ uid: string; email?: string; email_verified?: boolean }> },
): Promise<{ ok: true; ownerId: string; isAuthenticated: boolean } | { ok: false; status: number; error: string }> {
  const authHeader = req.headers.authorization;
  const rawBodyOwner =
    req.body && typeof req.body === 'object' && 'ownerId' in req.body
      ? String((req.body as { ownerId?: unknown }).ownerId || '').trim()
      : '';

  if (!authHeader && (!rawBodyOwner || rawBodyOwner === 'guest')) {
    return { ok: true, ownerId: 'guest', isAuthenticated: false };
  }

  const verified = await verifyBearerIdToken(authHeader, {
    requireEmailVerified: true,
    verifier: opts?.verifier,
  });
  if (!verified.ok || !verified.auth) {
    return { ok: false, status: verified.status, error: verified.error || 'Unauthorized' };
  }

  if (rawBodyOwner && rawBodyOwner !== 'guest' && rawBodyOwner !== verified.auth.uid) {
    return {
      ok: false,
      status: 403,
      error: 'Owner mismatch: supplied ownerId does not match the authenticated Firebase user.',
    };
  }

  return { ok: true, ownerId: verified.auth.uid, isAuthenticated: true };
}
