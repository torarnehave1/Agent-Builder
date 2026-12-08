// Copy an audio file from an https URL into a person's audio portfolio (2026-11-15, moved here
// 2026-12-04 so two callers share it): the /contacts/recordings/import door (the MCP server's
// import_recording_from_url) and dropbox_to_portfolio in /converse.
//
// It runs upload_portfolio_recording, the executor the Agent-Builder chat uses, so there is one
// implementation of "bytes -> R2 -> portfolio metadata". Whose portfolio is written is decided by
// the caller's verified userId. The stored file name is reduced to ASCII letters, digits, dot, dash
// and underscore because the upload worker uses it in the R2 key as sent; the name the person sees
// stays as given.
import { executeTool } from './tool-executors.js'

export const AUDIO_EXT = ['m4a', 'mp3', 'wav', 'webm', 'flac', 'ogg', 'opus']

/** → { ok: true, recordingId, name, fileName } or { ok: false, status, error }. */
export async function importRecordingFromUrl(env, { userId, email, url, name, tags }, run = executeTool) {
  const bad = (error, status = 400) => ({ ok: false, status, error })
  const sourceUrl = typeof url === 'string' ? url.trim() : ''
  let parsed
  try { parsed = new URL(sourceUrl) } catch { parsed = null }
  if (!parsed || parsed.protocol !== 'https:') return bad('url must be an https URL of an audio file. Nothing was imported.')
  let rawName = typeof name === 'string' && name.trim() ? name.trim() : ''
  if (!rawName) {
    try { rawName = decodeURIComponent(parsed.pathname.split('/').pop() || '') } catch { rawName = parsed.pathname.split('/').pop() || '' }
  }
  const fromUrlExt = (parsed.pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1]
  const ext = ((rawName.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || fromUrlExt || '').toLowerCase()
  if (!AUDIO_EXT.includes(ext)) {
    return bad(`The file must be one of ${AUDIO_EXT.map((e) => '.' + e).join(', ')} — give name with its extension if the URL has none. Nothing was imported.`)
  }
  const displayName = (rawName.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || 'Imported recording').slice(0, 200)
  const safeStem = displayName.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'recording'
  const cleanTags = (Array.isArray(tags) ? tags : []).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 60)).slice(0, 10)
  try {
    const r = await run('upload_portfolio_recording', {
      userId,
      ...(email ? { userEmail: email } : {}),
      sourceUrl,
      filename: `${safeStem}.${ext}`,
      displayName,
      tags: ['url-import', ...cleanTags],
    }, env, {})
    if (!r || r.success === false) return bad(r?.error || 'The import failed. Nothing was saved.')
    // The caller is told what it needs for the next step; the public audio URL stays here.
    return { ok: true, recordingId: r.recordingId || null, name: displayName, fileName: r.fileName || `${safeStem}.${ext}`, audioUrl: r.audioUrl || r.r2Url || null }
  } catch (e) {
    return bad(e?.message || String(e), 502)
  }
}
