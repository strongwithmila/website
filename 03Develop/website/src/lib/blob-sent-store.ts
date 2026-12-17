import { BlobNotFoundError, head, put } from '@vercel/blob';
import type { SentStore } from './tally-intake';

// Duplicate protection for the intake webhook, kept in a private Vercel Blob store.
// Each confirmed submission leaves one empty marker file named after a one-way hash of its
// submission ID. Markers contain no personal data and Vercel deletes them after 30 days
// (Tally stops retrying after about a day).

const PREFIX = 'tally-intake-sent/';
const TIMEOUT_MS = 2_500;

export function createBlobSentStore(token: string): SentStore {
  return {
    async has(key) {
      try {
        await head(PREFIX + key, { token, abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
        return true;
      } catch (err) {
        if (err instanceof BlobNotFoundError) return false;
        throw err;
      }
    },
    async mark(key) {
      await put(PREFIX + key, '', {
        access: 'private',
        token,
        addRandomSuffix: false,
        allowOverwrite: true, // a repeat mark is harmless
        contentType: 'text/plain',
        ttlDays: 30,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      });
    },
  };
}
