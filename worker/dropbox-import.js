// dropbox_to_portfolio (architect, 2026-12-04, decision A): copy an audio file from the person's
// connected Dropbox into their own audio portfolio.
//
// Why a tool of our own: Dropbox's MCP server marks download_link (and file_preview) as not
// read-only, so the connector allowlist leaves them off, and no read-only Dropbox tool returns
// the bytes of an audio file. This worker already holds the person's Dropbox token (connectors.js),
// so it asks Dropbox for a temporary link itself — files.content.read, a scope the connection
// already has — and hands that link to the same import the MCP tool import_recording_from_url
// uses. Dropbox is only read; the link never passes through the model.
import { getAccessToken } from './connectors.js'
import { importRecordingFromUrl, AUDIO_EXT } from './recording-import.js'

const TEMP_LINK = 'https://api.dropboxapi.com/2/files/get_temporary_link'

export const DROPBOX_TO_PORTFOLIO = {
  name: 'dropbox_to_portfolio',
  description:
    "Copy ONE audio file from the person's connected Dropbox into their own audio portfolio (VEGR.AI recordings). " +
    'Find the file first with the Dropbox search or list_folder tools, then pass its file id (id:…) or its path. ' +
    `Audio only: ${AUDIO_EXT.map((e) => '.' + e).join(', ')}, up to 400 MB. Dropbox is only read; nothing there changes. ` +
    'Each call adds a new recording, so check list_recordings first if it may be there already. ' +
    'Returns the recordingId, which transcribe_contact_recording takes to get the text. When adding an "audio" node for this recording to a graph, include the recordingId (rec_…) in the node info and metadata.recordingId.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The Dropbox file id ("id:…", preferred) or path ("/Folder/file.m4a"), as a Dropbox tool returned it.' },
      name: { type: 'string', description: 'Name in the portfolio, with extension. Default: the Dropbox file name.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Tags to file it under.' },
    },
    required: ['path'],
  },
}

export const dropboxRule = '\n- Dropbox audio into the audio portfolio: find the file with the Dropbox tools, then call dropbox_to_portfolio with its file id. Do it when the person asks to copy, import, fetch or transcribe a recording from Dropbox; there is no download link to make first.'

/** → { success: true, recordingId, name, fileName, dropboxPath, size } or { success: false, error }. */
export async function dropboxToPortfolio(env, { userId, email }, input, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const tokenFor = deps.getToken || getAccessToken
  const path = String(input?.path || '').trim()
  if (!path) return { success: false, error: 'path is required: the Dropbox file id or path.' }

  const ask = (token) => fetchFn(TEMP_LINK, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
  let token = await tokenFor(env, userId, 'dropbox', deps)
  if (!token) return { success: false, error: 'Dropbox is not connected, or the connection has expired. Connect it under Tilkoblinger (vegr.ai/?view=connections).' }
  let r = await ask(token)
  if (r.status === 401) {
    token = await tokenFor(env, userId, 'dropbox', deps, { force: true })
    if (!token) return { success: false, error: 'The Dropbox connection has expired. Connect it again under Tilkoblinger (vegr.ai/?view=connections).' }
    r = await ask(token)
  }
  const text = await r.text()
  let j = {}
  try { j = JSON.parse(text) } catch { /* Dropbox answers errors as text sometimes */ }
  if (!r.ok || !j.link) {
    const why = j.error_summary || text.slice(0, 200) || `HTTP ${r.status}`
    if (/not_found/.test(why)) return { success: false, error: `Dropbox has no file at ${path}. Nothing was imported.` }
    if (/is_folder|not_file/.test(why)) return { success: false, error: `${path} is a folder, not a file. Nothing was imported.` }
    return { success: false, error: `Dropbox did not give a download link (${why}). Nothing was imported.` }
  }
  const meta = j.metadata || {}
  const fileName = String(input?.name || '').trim() || String(meta.name || '')
  const imported = await importRecordingFromUrl(env, {
    userId, email, url: j.link, name: fileName,
    tags: ['dropbox', ...(Array.isArray(input?.tags) ? input.tags : [])],
  }, deps.run)
  if (!imported.ok) return { success: false, error: imported.error }
  console.log(`[dropbox_to_portfolio] user ${userId} imported ${meta.size || '?'} bytes as ${imported.recordingId}`)
  return {
    success: true, recordingId: imported.recordingId, name: imported.name, fileName: imported.fileName,
    dropboxPath: meta.path_display || path, size: meta.size ?? null, audioUrl: imported.audioUrl || null,
  }
}
