/**
 * supabase.js — Supabase Storage Client & Resilient Audio Helpers
 */

import { createClient } from '@supabase/supabase-js';
import { log } from './logger.js';

const BUCKET = 'recordings';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

/**
 * Uploads an audio buffer to Supabase Storage with retry on transient network failures.
 * Returns { fileName, playableUrl, storedUrl }.
 */
export async function uploadAudioWithRetry(fileName, buffer, contentType = 'audio/webm', retries = 3) {
  let lastError = null;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const { error } = await supabase.storage
        .from(BUCKET)
        .upload(fileName, buffer, { contentType });

      if (!error) {
        const playableUrl = await getPlayableAudioUrl(fileName);
        return {
          fileName,
          storedUrl: fileName,
          playableUrl,
        };
      }
      lastError = new Error(error.message || 'Storage upload returned error');
    } catch (err) {
      lastError = err;
    }

    if (attempt < retries) {
      log.warn(`Supabase Storage upload attempt ${attempt} failed (${lastError.message}). Retrying...`);
      await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }

  throw new Error(`Supabase upload failed: ${lastError?.message || 'Unknown storage error'}`);
}

/**
 * Resolves a playable HTTP 200 URL for either a private or public recordings bucket
 * using short-lived signed URLs (1 hour expiry).
 */
export async function getPlayableAudioUrl(storedUrlOrPath) {
  if (!storedUrlOrPath) return null;

  let objectPath = storedUrlOrPath;
  if (storedUrlOrPath.includes(`/object/`)) {
    const marker = `/${BUCKET}/`;
    const idx = storedUrlOrPath.indexOf(marker);
    if (idx !== -1) {
      objectPath = storedUrlOrPath.slice(idx + marker.length).split('?')[0];
    }
  }

  try {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(objectPath, 3600);

    if (!error && data?.signedUrl) {
      return data.signedUrl;
    }
  } catch (err) {
    log.warn(`Signed URL creation failed for ${objectPath}: ${err.message}`);
  }

  const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(objectPath);
  return pub?.publicUrl || storedUrlOrPath;
}

export default supabase;
