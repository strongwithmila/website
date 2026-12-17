import { BlobNotFoundError, head as blobHead, put as blobPut } from '@vercel/blob';
import type { SentStore } from './tally-intake';

// Duplicate protection for the intake webhook, kept in a private Vercel Blob store.
// Each confirmed submission leaves one empty marker file named after a one-way hash of its
// submission ID. Markers contain no personal data and Vercel deletes them after 30 days
// (Tally stops retrying after about a day).
//
// Authentication, in this order:
// 1. OIDC (Vercel's default for new Blob connections): the short-lived token Vercel adds to each
//    request (x-vercel-oidc-token header) plus BLOB_STORE_ID. No long-lived secret is stored.
//    If the header is missing, the SDK looks for the token itself (request context or
//    VERCEL_OIDC_TOKEN).
// 2. A static BLOB_READ_WRITE_TOKEN, only if one is set (older Blob connections).

const PREFIX = 'tally-intake-sent/';
const TIMEOUT_MS = 2_500;

export type BlobAuth = { token: string } | { storeId: string; oidcToken?: string };

/** Picks the credentials, or null if neither OIDC (store ID) nor a static token is configured. */
export function resolveBlobAuth(env: { storeId?: string; readWriteToken?: string }, request?: Request): BlobAuth | null {
  if (env.storeId) {
    const oidcToken = request?.headers.get('x-vercel-oidc-token')?.trim() || undefined;
    return oidcToken ? { storeId: env.storeId, oidcToken } : { storeId: env.storeId };
  }
  if (env.readWriteToken) return { token: env.readWriteToken };
  return null;
}

/** The two SDK calls used; replaceable in tests. */
export interface BlobApi {
  head: typeof blobHead;
  put: typeof blobPut;
}

export function createBlobSentStore(auth: BlobAuth, api: BlobApi = { head: blobHead, put: blobPut }): SentStore {
  return {
    async has(key) {
      try {
        await api.head(PREFIX + key, { ...auth, abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
        return true;
      } catch (err) {
        if (err instanceof BlobNotFoundError) return false;
        throw err;
      }
    },
    async mark(key) {
      await api.put(PREFIX + key, '', {
        ...auth,
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true, // a repeat mark is harmless
        contentType: 'text/plain',
        ttlDays: 30,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      });
    },
  };
}
