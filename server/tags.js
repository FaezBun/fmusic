import path from 'node:path';
import { parseFile } from 'music-metadata';

export const AUDIO_EXT = new Set([
  '.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.wma', '.aiff', '.aif',
]);

export const MIME = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
};

/**
 * Fallback parser for files without tags: "00 - Mila - Jika Kau Ubah Fikiran.flac"
 * -> { artist: "Mila", title: "Jika Kau Ubah Fikiran" }
 */
export function parseFilename(filePath) {
  let base = path.basename(filePath, path.extname(filePath));
  // strip leading track number: "00 - ", "01. ", "3) "
  base = base.replace(/^\d{1,3}\s*[-.–)]\s*/, '');
  const idx = base.indexOf(' - ');
  if (idx > 0 && idx < base.length - 3) {
    return { artist: base.slice(0, idx).trim(), title: base.slice(idx + 3).trim() };
  }
  return { artist: 'Unknown Artist', title: base.trim() };
}

export async function readTags(filePath) {
  let meta = null;
  try {
    meta = await parseFile(filePath, { duration: true });
  } catch {
    meta = null;
  }
  const c = meta?.common ?? {};
  const f = meta?.format ?? {};
  const fb = parseFilename(filePath);

  const picture = Array.isArray(c.picture) && c.picture.length > 0 ? c.picture[0] : null;

  return {
    title: String(c.title ?? fb.title).trim(),
    artist: String(c.artist ?? fb.artist).trim(),
    album: String(c.album ?? 'Singles').trim(),
    albumArtist: String(c.albumartist ?? c.artist ?? fb.artist).trim(),
    year: typeof c.year === 'number' ? c.year : null,
    trackNo: typeof c.track?.no === 'number' ? c.track.no : null,
    durationSec: Math.round(f.duration ?? 0),
    codec: f.codec ?? null,
    bitrate: Math.round(f.bitrate ?? 0),
    picture, // { format, data: Buffer }
  };
}
