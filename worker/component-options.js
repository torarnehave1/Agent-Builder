// What a World's founder may change on a served component, per page (2026-12-06).
//
// A served component (graph-portfolio, …) is ONE piece of code for every site. What differs from
// page to page is the marker element's data- attributes: the page's own settings. set_component_option
// changes exactly one of those and nothing else on the page, so it can be given to a World's
// founder without giving them the page's HTML.
//
// THIS LIST IS THE WHOLE PERMISSION. An option that is not here cannot be set through the tool,
// whoever asks. Left out on purpose, because each decides WHAT IS SHOWN OR TO WHOM rather than how:
//   data-world, data-token-from, data-include, data-endpoint, data-viewer, data-portfolio-graph,
//   data-vegvisr-portfolio (the meta areas), data-match, data-display, data-open, data-share-url.
// Adding an option: add it to the component first (worker/components/<name>.js, its usage comment),
// publish the component, then add the line here. test-set-component-option.mjs fails when an
// attribute named here is not read by the component's source.

const oneOf = (values) => ({ kind: 'enum', values })
const whole = (min, max) => ({ kind: 'int', min, max })

export const COMPONENT_OPTIONS = {
  'graph-portfolio': {
    marker: 'data-vegvisr-portfolio',
    options: {
      search: { attr: 'data-search', ...oneOf(['on', 'off']), default: 'off', about: 'A search field above the grid (title and description).' },
      filters: { attr: 'data-filters', ...oneOf(['auto', 'on', 'off']), default: 'auto', about: 'The meta-area chips above the grid. auto shows them when the grid has more than one area.' },
      sort: { attr: 'data-sort', ...oneOf(['updated', 'title', 'nodes']), default: 'updated', about: 'The order of the cards.' },
      columns: { attr: 'data-columns', kind: 'columns', default: 'auto', about: '"auto" or a number of columns, 1–6.' },
      gap: { attr: 'data-gap', ...whole(0, 64), default: '16', about: 'Pixels between the cards.' },
      limit: { attr: 'data-limit', ...whole(0, 500), default: '0', about: 'Show at most this many cards; 0 shows all.' },
      badges: { attr: 'data-badges', kind: 'count-or-all', max: 20, default: '3', about: 'How many meta-area badges a card shows: a number, or "all". When a graph has more, the card says how many are hidden (+2).' },
      categories: { attr: 'data-categories', kind: 'count-or-all', max: 20, default: '0', about: 'How many category badges (the graph\'s own # categories) a card shows: a number, or "all". 0 shows none.' },
      lang: { attr: 'data-lang', ...oneOf(['no', 'en']), default: 'no', about: "The language of the component's own words." },
      title: { attr: 'data-title', kind: 'text', max: 120, default: '', about: 'A heading above the grid; empty removes it.' },
      hidden: { attr: 'data-hidden', kind: 'id-list', max: 200, default: '', about: 'Comma-separated graph IDs hidden from visitors on this page; empty shows all. Superadmin still sees them dimmed with an eye toggle.' },
      'default-hidden': { attr: 'data-default-hidden', ...oneOf(['on', 'off']), default: 'off', about: 'When "on", graphs are hidden from visitors by default until approved with the eye toggle (stored in data-shown). Default "off" shows all graphs unless listed in data-hidden.' },
      shown: { attr: 'data-shown', kind: 'id-list', max: 200, default: '', about: 'Comma-separated graph IDs explicitly shown to visitors when data-default-hidden="on". Superadmin sees all graphs and clicks the eye toggle to add or remove IDs.' },
    },
  },
}

/** The options of one component, for an error message or a listing. */
export function describeComponentOptions(component) {
  const c = COMPONENT_OPTIONS[component]
  if (!c) return []
  return Object.entries(c.options).map(([name, o]) => ({
    option: name,
    default: o.default,
    allowed: o.kind === 'enum' ? o.values.join(' | ')
      : o.kind === 'int' ? `a whole number ${o.min}–${o.max}`
        : o.kind === 'columns' ? 'auto | 1–6'
          : o.kind === 'count-or-all' ? `all | 0–${o.max}`
            : o.kind === 'id-list' ? `comma-separated graph IDs (up to ${o.max}), or empty`
            : `text, at most ${o.max} characters`,
    about: o.about,
  }))
}

/**
 * Check a requested change against the list. Returns { ok, marker, attr, value } with the value
 * exactly as it will be written, or { ok:false, error }.
 */
export function resolveComponentOption(component, option, value) {
  const name = String(component || '').trim().toLowerCase()
  const c = COMPONENT_OPTIONS[name]
  if (!c) {
    return { ok: false, error: `"${component}" has no options that can be set this way. Components that have: ${Object.keys(COMPONENT_OPTIONS).join(', ')}.` }
  }
  const key = String(option || '').trim().toLowerCase().replace(/^data-/, '')
  const o = c.options[key]
  if (!o) {
    return {
      ok: false,
      error: `"${option}" is not an option of ${name} that can be set this way. Options: ${describeComponentOptions(name).map((d) => `${d.option} (${d.allowed})`).join('; ')}.`,
    }
  }
  const raw = value === undefined || value === null ? '' : String(value).trim()
  let out
  if (o.kind === 'enum') {
    out = raw.toLowerCase()
    // "på"/"av", true/false: only for an option that is itself on/off ("no" is a language elsewhere).
    if (o.values.includes('on') && o.values.includes('off')) {
      if (['true', 'yes', 'ja', 'på'].includes(out)) out = 'on'
      if (['false', 'nei', 'av'].includes(out)) out = 'off'
    }
    if (!o.values.includes(out)) return { ok: false, error: `${key} must be one of: ${o.values.join(', ')} (got "${raw}").` }
  } else if (o.kind === 'int') {
    if (!/^\d+$/.test(raw)) return { ok: false, error: `${key} must be a whole number ${o.min}–${o.max} (got "${raw}").` }
    const n = parseInt(raw, 10)
    if (n < o.min || n > o.max) return { ok: false, error: `${key} must be a whole number ${o.min}–${o.max} (got ${n}).` }
    out = String(n)
  } else if (o.kind === 'columns') {
    out = raw.toLowerCase()
    if (out !== 'auto' && !/^[1-6]$/.test(out)) return { ok: false, error: `${key} must be "auto" or a number 1–6 (got "${raw}").` }
  } else if (o.kind === 'count-or-all') {
    out = raw.toLowerCase()
    if (out === 'alle') out = 'all'
    if (out !== 'all') {
      if (!/^\d+$/.test(out) || parseInt(out, 10) > o.max) return { ok: false, error: `${key} must be "all" or a whole number 0–${o.max} (got "${raw}").` }
      out = String(parseInt(out, 10))
    }
  } else if (o.kind === 'id-list') {
    const low = raw.toLowerCase()
    if (!raw || low === 'none' || low === 'ingen') {
      out = ''
    } else {
      const seen = new Set()
      const ids = []
      for (const part of raw.split(/[\s,]+/)) {
        const id = part.trim()
        if (!id) continue
        if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) {
          return { ok: false, error: `${key} contains an invalid graph ID "${id}" (letters, digits, _, ., :, - only).` }
        }
        if (!seen.has(id)) { seen.add(id); ids.push(id) }
      }
      if (ids.length > o.max) return { ok: false, error: `${key} can list at most ${o.max} graph IDs (got ${ids.length}).` }
      out = ids.join(',')
    }
  } else {
    // Text lands inside a double-quoted attribute. Markup and control characters are refused rather
    // than escaped away: a heading has no use for them, and refusing is easier to reason about.
    if (raw.length > o.max) return { ok: false, error: `${key} can be at most ${o.max} characters (got ${raw.length}).` }
    if (/[<>"\u0000-\u001f]/.test(raw)) return { ok: false, error: `${key} cannot contain <, >, a double quote or a line break.` }
    out = raw.replace(/&/g, '&amp;')
  }
  return { ok: true, component: name, option: key, marker: c.marker, attr: o.attr, value: out }
}

// Every opening tag that carries the marker attribute, outside <script>, <style> and comments.
function findMarkerTags(html, marker) {
  const src = String(html || '')
  const skip = []
  for (const m of src.matchAll(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi)) {
    skip.push([m.index, m.index + m[0].length])
  }
  const inSkip = (i) => skip.some(([a, b]) => i >= a && i < b)
  const tags = []
  // An opening tag: attribute values may hold ">" only inside quotes.
  const tagRe = /<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>=\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g
  const has = new RegExp(`(?:^|\\s)${marker}(?=\\s|=|$)`, 'i')
  let m
  while ((m = tagRe.exec(src))) {
    if (inSkip(m.index)) continue
    if (!has.test(m[2].replace(/"[^"]*"|'[^']*'/g, '""'))) continue
    tags.push({ start: m.index, end: m.index + m[0].length, text: m[0], tag: m[1].toLowerCase() })
  }
  return tags
}

function readAttr(tagText, attr) {
  const m = tagText.match(new RegExp(`\\s${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'))
  if (m) return m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]
  return new RegExp(`\\s${attr}(?=\\s|/?>)`, 'i').test(tagText) ? '' : null
}

/**
 * What the page says today: every component on the list that is on the page, each instance, and
 * each option with the value in force. `set:false` means the attribute is absent and the
 * component's own default applies. Reads only; the read half of set_component_option.
 */
export function readComponentOptions(html) {
  const found = []
  for (const [name, c] of Object.entries(COMPONENT_OPTIONS)) {
    const tags = findMarkerTags(html, c.marker)
    tags.forEach((t, i) => {
      found.push({
        component: name,
        instance: i + 1,
        instances: tags.length,
        options: describeComponentOptions(name).map((d) => {
          const raw = readAttr(t.text, c.options[d.option].attr)
          return { option: d.option, value: raw === null ? d.default : raw.replace(/&amp;/g, '&'), set: raw !== null, default: d.default, allowed: d.allowed, about: d.about }
        }),
      })
    })
  }
  return found
}

/**
 * Set ONE attribute on the component's marker element and change nothing else in the page.
 * Returns { ok, html, previous, changed, instances } or { ok:false, error }.
 * instance (1-based) picks one marker when the page has several.
 */
export function setMarkerAttribute(html, marker, attr, value, instance) {
  const src = String(html || '')
  const tags = findMarkerTags(src, marker)
  if (!tags.length) return { ok: false, error: `The page has no element with ${marker}, so this component is not on it.`, instances: 0 }
  let pick
  if (tags.length === 1 && !instance) pick = tags[0]
  else {
    const n = Number(instance)
    if (!Number.isInteger(n) || n < 1 || n > tags.length) {
      return {
        ok: false,
        instances: tags.length,
        error: `The page has ${tags.length} of this component. Say which one with instance (1–${tags.length}): ` +
          tags.map((t, i) => `${i + 1}: ${t.text.replace(/\s+/g, ' ').slice(0, 140)}`).join(' | '),
      }
    }
    pick = tags[n - 1]
  }
  const previous = readAttr(pick.text, attr)
  if (previous === value) return { ok: true, html: src, previous, changed: false, instances: tags.length }
  let next
  if (previous !== null) {
    next = pick.text.replace(
      new RegExp(`(\\s)${attr}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?(?=\\s|/?>)`, 'i'),
      (_, sp) => `${sp}${attr}="${value}"`,
    )
  } else {
    // Appended after the last attribute, on the tag's own indentation when it is written one
    // attribute per line, so the page's source stays readable.
    const close = pick.text.match(/\s*\/?>$/)[0]
    const body = pick.text.slice(0, pick.text.length - close.length)
    const lineBreak = body.match(/\n[ \t]+(?=[^\n]*$)/)
    next = `${body}${lineBreak ? lineBreak[0] : ' '}${attr}="${value}"${close.trimStart()}`
  }
  return {
    ok: true,
    html: src.slice(0, pick.start) + next + src.slice(pick.end),
    previous,
    changed: true,
    instances: tags.length,
  }
}
