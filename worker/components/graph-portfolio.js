// graph-portfolio — component (SSOT), served from the Component Registry graph
// node's metadata.impl at api.vegvisr.org/components/graph-portfolio.js.
//
// Renders a card grid of PUBLISHED knowledge graphs, filtered on one or more
// meta areas, for embedding on any website. The page needs no login and no API
// token: it reads knowledge.vegvisr.org/getknowgraphsummaries anonymously.
//
// Self-mounting: drop a marker anywhere and this script (loaded with
// <script src=".../components/graph-portfolio.js" defer>) fetches, injects its
// CSS and builds the grid.
//
// Usage:
//   <div data-vegvisr-portfolio="NIBI, BLOGG"   (meta areas, comma separated; empty = every published graph)
//        data-columns="auto"     (optional — "auto" or a number, default auto)
//        data-gap="16"           (optional — px between cards, default 16)
//        data-limit=""           (optional — show at most N cards)
//        data-sort="updated"     (optional — "updated" | "title" | "nodes", default updated)
//        data-filters="auto"     (optional — "auto" | "on" | "off"; auto = chips when >1 area)
//        data-search="off"       (optional — "on" | "off" (default); a search field above the grid)
//        data-badges="3"         (optional — how many meta-area badges a card shows: a number, or "all"; default 3)
//        data-categories="0"     (optional — how many category badges a card shows: a number, or "all"; default 0 = none)
//        data-include="published" (optional — "published" (default) | "public", see below)
//        data-title=""           (optional — heading above the grid)
//        data-hidden=""          (optional — comma-separated graph IDs hidden from visitors; Superadmin sees them dimmed with an eye toggle)
//        data-default-hidden="off" (optional — "on" | "off" (default); when "on", graphs are hidden until approved in data-shown)
//        data-shown=""           (optional — comma-separated graph IDs shown to visitors when data-default-hidden="on")
//        data-lang="no"          (optional — "no" | "en", default no)
//        data-open="modal"       (optional — "modal" (default) | "page" | "self")
//        data-target="_blank"    (optional — link target for data-open="page", default _blank)
//        data-share-url=""       (optional — the page address shared links point at; default = this page)
//        data-viewer="https://www.vegvisr.org/gnew-viewer?graphId="
//        data-endpoint="https://knowledge.vegvisr.org/getknowgraphsummaries">
//   </div>
//
// WORLD MODE (2026-10-15, first use: the Kunnskapsgrafer tab on me.sodesign.no). A World
// keeps its graphs in its own store; the knowledge worker lists them at
// /getknowgraphs?world=<domain>, in the same row shape as getknowgraphsummaries, and only
// to someone allowed into that World. So World mode is the one mode that sends a token:
//        data-world="sodesign.no"                        (lists that World's graphs, one request)
//        data-token-from="localStorage:<key>"            (sent as X-API-Token on the list AND the
//                                                         dialog's graph read; never a literal token)
//        data-include="all"                              (World-mode default: private graphs too)
// The meta-area attribute still filters, here in the browser (the listing is one set).
// Without data-world nothing changes: no token is read and nothing is sent but before.
//
// SEARCH (2026-12-06, first use: gruppesamtaler.enkelendring.no). data-search="on" puts one
// text field above the grid. It narrows the cards already loaded, in the browser, on the
// graph's TITLE and DESCRIPTION — the whole description, not the shortened one on the card.
// Every word typed must occur; upper and lower case are alike. It sends nothing to any server
// and it works together with the area chips: the chip picks the set, the field narrows it.
// data-limit applies after the search, so a match that was cut off the grid can be found.
// Off unless asked for: a page that does not set the attribute looks exactly as before.
//
// BADGES (2026-12-06). A card shows the graph's first data-badges meta areas (default 3, as it
// always has). When a graph has more, a last badge says how many are not shown ("+2") and names
// them when pointed at — a card that showed three of five used to look as if the graph had three,
// and a tag someone knew was on the graph seemed to be missing. data-badges="all" shows every one.
// The area chips never depended on this: they count every area a graph has.
//
// CATEGORIES (2026-12-06). A graph's categories (metadata.category, "#Fred #Speilbilder") are the
// green tags of the Graph Portfolio in the app. data-categories="all" (or a number) shows them on
// the card too, before the meta areas and in their own colour, with the same "+N" when some are
// left out. Default 0: a page that does not set the attribute looks exactly as before. "Uncategorized",
// the app's placeholder for a graph without any, is never shown.
//
// THE CARD KEEPS THE READER ON THIS SITE. data-open="modal" (the default) reads the
// graph and renders it in a dialog on the page — the visitor never leaves the
// domain the grid is embedded on. In that mode a card is a <button>, not a link,
// so there is no href that a middle-click or cmd-click could follow off-site
// either. data-open="page"/"self" is the deliberate opt-in to sending the reader
// to data-viewer (vegvisr.org's viewer unless you point it at your own page).
//
// EVERY ARTICLE CAN BE SHARED, AND THE LINK COMES BACK HERE. The dialog's Share menu
// (the device's own share sheet where there is one, copy link, Facebook, LinkedIn, X,
// e-mail — plain links, no third-party script) shares THIS page's address plus
// ?vgp=<graph id>. Opening that link loads the page and opens the article's dialog.
// It opens only a graph that is published and in this grid, so a hand-edited link
// cannot surface a draft. Social previews show the host page's own preview, not the
// article's: their crawlers do not run this script.
//
// The dialog renders graph content with the 'vegvisr-fulltext' registry component,
// loaded lazily from our own origin the first time a card is opened, so the grid
// itself stays light. That component is generated verbatim from GNewDefaultNode.vue
// — the renderer the real viewer uses — so the dialog and the viewer agree about
// what the markup means. Node `info` already carries its own heading, so the node
// label is NOT rendered as one; doing that prints every title twice.
//
// ONE REQUEST PER META AREA, merged by id. The endpoint's metaArea filter takes a
// SINGLE term — "NIBI,BLOGG" and "NIBI BLOGG" both match zero rows (verified
// 2026-09-12) — and it filters server-side, so each area is fetched whole (paged
// at the server's 250-row cap) rather than one page being filtered in the browser.
//
// PUBLISHED ONLY, twice over. The anonymous endpoint is supposed to return only
// published graphs, but its rule is `publicationState = 'published' OR seoSlug IS
// NOT NULL`, and a graph saved with seoSlug "" satisfies IS NOT NULL — so 134 of
// the 211 rows it returns anonymously are drafts (verified 2026-09-12). This
// component therefore keeps only rows whose own metadata says published. That
// filter runs over each area's COMPLETE result set, never over one page of it,
// so the counts on the filter chips match the cards actually on screen.
//
// The consequence is visible, so it is worth stating: an area whose graphs are all
// still drafts renders an EMPTY grid, not a full one (NIBI: 3 rows anonymously,
// 0 of them published; LIVINGART: 52 and 0 — both verified 2026-09-12). Publish
// the graphs to fill it. data-include="public" deliberately shows everything the
// API hands an anonymous caller, drafts included — only for a page where that is
// genuinely wanted.

(function () {
  'use strict'

  var ENDPOINT = 'https://knowledge.vegvisr.org/getknowgraphsummaries'
  var OPTION_ENDPOINT = 'https://agent.vegvisr.org/component/option'
  var GRAPH_ENDPOINT = 'https://knowledge.vegvisr.org/getknowgraph?id='
  var VIEWER = 'https://www.vegvisr.org/gnew-viewer?graphId='
  var FULLTEXT_URL = 'https://api.vegvisr.org/components/vegvisr-fulltext.js'
  // The rendering engine for REGISTERED node types (micro-story, work-context, …): the
  // <vegvisr-node> element runs a type's APPROVED renderer in an isolated frame — the same
  // element GNewViewer uses, so the dialog and the viewer show such a node alike. Loaded
  // with the first opened card, like vegvisr-fulltext.
  var NODE_URL = 'https://api.vegvisr.org/components/vegvisr-node.js'
  // mermaid 11.9.0, the same version the Vue viewer bundles, served from OUR OWN
  // origin (the web-components R2 bucket) — not a third-party CDN, which a
  // component running on a customer's page must never pull in. It is 2.7MB, so it
  // is fetched only when an opened graph actually contains a diagram.
  var MERMAID_URL = 'https://api.vegvisr.org/components/mermaid.min.js'
  var STYLE_ID = 'vgp-style'
  // A QUERY parameter, not a #hash: html-node tabs already own the hash
  // (#tab-kunnskapsportefoelje), and one link has to carry both — the tab holding the
  // grid and the article in it. vegr.ai serves the same page with it (checked 2026-09-14).
  var SHARE_PARAM = 'vgp'
  var PAGE = 250 // the endpoint caps limit at 250 whatever you ask for
  var CEILING = 1000 // stop paging one area after this many rows
  var MIN_CARD = 240 // px — never squeeze a card narrower than this
  var DESC_MAX = 180

  var TEXT = {
    no: {
      empty: 'Ingen publiserte grafer her ennå.',
      emptyWorld: 'Du har ingen grafer ennå. Lag den første – den lagres i din egen konto.',
      error: 'Kunne ikke laste porteføljen akkurat nå.',
      all: 'Alle',
      nodes: 'noder',
      updated: 'Oppdatert',
      loading: 'Laster …',
      noConfig: 'Porteføljen er ikke konfigurert.',
      close: 'Lukk',
      loadingGraph: 'Laster innhold …',
      graphError: 'Kunne ikke laste denne grafen.',
      emptyGraph: 'Denne grafen har ikke noe innhold å vise.',
      diagram: 'Diagram',
      diagramNote: 'Vis diagramkilde',
      share: 'Del',
      shareMenu: 'Del artikkelen',
      shareVia: 'Del via …',
      copy: 'Kopier lenke',
      copied: 'Lenke kopiert',
      copyManual: 'Kopier lenken:',
      email: 'E-post',
      locked: 'Denne artikkelen er passordbeskyttet.',
      password: 'Passord',
      unlock: 'Åpne',
      wrongPassword: 'Feil passord. Prøv igjen.',
      noPassword: 'Skriv inn passordet.',
      search: 'Søk i tittel og beskrivelse',
      noMatch: 'Ingen treff.',
      hideCard: 'Skjul artikkel fra porteføljen',
      showCard: 'Vis artikkel i porteføljen',
      hiddenBadge: 'Skjult',
      toggleError: 'Kunne ikke oppdatere synlighet:',
      print: 'Skriv ut',
      fullView: 'Fullskjermvisning',
      exitFullView: 'Lukk fullvisning',
    },
    en: {
      empty: 'No published graphs here yet.',
      emptyWorld: 'You have no graphs yet. Make the first one – it is stored in your own account.',
      error: 'Could not load the portfolio right now.',
      all: 'All',
      nodes: 'nodes',
      updated: 'Updated',
      loading: 'Loading …',
      noConfig: 'Portfolio is not configured.',
      close: 'Close',
      loadingGraph: 'Loading content …',
      graphError: 'Could not load this graph.',
      emptyGraph: 'This graph has no content to show.',
      diagram: 'Diagram',
      diagramNote: 'Show diagram source',
      share: 'Share',
      shareMenu: 'Share this article',
      shareVia: 'Share via …',
      copy: 'Copy link',
      copied: 'Link copied',
      copyManual: 'Copy the link:',
      email: 'Email',
      locked: 'This article is password protected.',
      password: 'Password',
      unlock: 'Open',
      wrongPassword: 'Wrong password. Try again.',
      noPassword: 'Enter the password.',
      search: 'Search title and description',
      noMatch: 'No matches.',
      hideCard: 'Hide article from portfolio',
      showCard: 'Show article in portfolio',
      hiddenBadge: 'Hidden',
      toggleError: 'Could not update visibility:',
      print: 'Print',
      fullView: 'Full-page view',
      exitFullView: 'Exit full view',
    },
  }

  // Prefix has to go INSIDE the format string, or console treats it as its own
  // argument and every %s in the real message is printed literally.
  function log () {
    var a = [].slice.call(arguments)
    if (typeof a[0] === 'string') a[0] = '[graph-portfolio] ' + a[0]
    else a.unshift('[graph-portfolio]')
    console.log.apply(console, a)
  }

  // ---- pure helpers (unit-tested by worker/test-graph-portfolio.mjs) ----

  // "NIBI, #BLOGG" -> ['NIBI','BLOGG']. Split on comma and '#' only: a real area
  // can contain a space ("BUSINESS DEVELOPMENT"), so splitting on whitespace
  // would shatter it into two areas that match nothing.
  function parseAreas (raw) {
    var out = []
    String(raw == null ? '' : raw).split(/[#,\n]+/).forEach(function (part) {
      var t = part.trim().toUpperCase()
      if (t && out.indexOf(t) === -1) out.push(t)
    })
    return out
  }

  // A row's own areas, from metadata.metaArea ("#VEGR.AI #BLOGG" or "NIBI, PROFF").
  function graphAreas (row) {
    var md = (row && row.metadata) || {}
    return parseAreas(md.metaArea || '')
  }

  // A row's categories, from metadata.category ("#Fred #Speilbilder"). Split on '#' only, as the
  // app's Graph Portfolio does, and kept as written: a category is a word someone chose, not a
  // key, so its case is theirs. The app's placeholder "Uncategorized" is no category.
  function graphCategories (row) {
    var md = (row && row.metadata) || {}
    var out = []
    String(md.category == null ? '' : md.category).split('#').forEach(function (part) {
      var t = part.trim()
      if (t && t.toLowerCase() !== 'uncategorized' && out.indexOf(t) === -1) out.push(t)
    })
    return out
  }

  // Mirror the server's LIKE %term% so a chip never hides a card the server
  // returned for that very area (e.g. area "AI" inside "VEGR.AI").
  function matchesArea (row, area) {
    var want = String(area || '').trim().toUpperCase()
    if (!want) return true
    if (graphAreas(row).indexOf(want) !== -1) return true
    var md = (row && row.metadata) || {}
    return String(md.metaArea || '').toUpperCase().indexOf(want) !== -1
  }

  // The endpoint's anonymous gate lets drafts through (see header note), so the
  // component decides for itself what counts as published.
  function isPublished (row) {
    var md = (row && row.metadata) || {}
    return String(md.publicationState || '').toLowerCase() === 'published'
  }

  // "published" (default) = the strict rule above. "public" = whatever the API
  // hands an anonymous caller, which today includes drafts.
  function visibleRows (rows, include) {
    var inc = String(include || '').toLowerCase()
    if (inc === 'public' || inc === 'all') return (rows || []).slice()
    return (rows || []).filter(isPublished)
  }

  // data-hidden="id1,id2" -> ['id1', 'id2']. De-duplicated, order preserved.
  function parseHiddenIds (raw) {
    var out = []
    String(raw == null ? '' : raw).split(/[\s,]+/).forEach(function (part) {
      var id = part.trim()
      if (id && out.indexOf(id) === -1) out.push(id)
    })
    return out
  }

  // Toggle one graph id in or out of a hidden-id list without mutating the input array.
  function toggleHiddenId (ids, id) {
    var target = String(id || '').trim()
    var list = (ids || []).slice()
    if (!target) return list
    var i = list.indexOf(target)
    if (i !== -1) list.splice(i, 1)
    else list.push(target)
    return list
  }

  // Filter out rows whose id is in hiddenIds (for normal visitors).
  function excludeHiddenRows (rows, hiddenIds) {
    var hide = hiddenIds || []
    if (!hide.length) return (rows || []).slice()
    return (rows || []).filter(function (row) {
      return row && hide.indexOf(row.id) === -1
    })
  }

  // Keep only rows whose id is in shownIds (for normal visitors when data-default-hidden="on").
  function filterAllowedRows (rows, shownIds) {
    var allow = shownIds || []
    if (!allow.length) return []
    return (rows || []).filter(function (row) {
      return row && allow.indexOf(row.id) !== -1
    })
  }

  // Merge per-area result sets, first occurrence wins. A graph tagged with two
  // requested areas comes back from two requests and must appear once.
  function mergeById (lists) {
    var seen = {}
    var out = []
    ;(lists || []).forEach(function (list) {
      ;(list || []).forEach(function (row) {
        var id = row && row.id
        if (!id || seen[id]) return
        seen[id] = true
        out.push(row)
      })
    })
    return out
  }

  function sortRows (rows, mode) {
    var copy = (rows || []).slice()
    var by = String(mode || 'updated').toLowerCase()
    if (by === 'title') {
      return copy.sort(function (a, b) {
        return String(a.title || '').localeCompare(String(b.title || ''), 'no')
      })
    }
    if (by === 'nodes') {
      return copy.sort(function (a, b) { return (b.nodeCount || 0) - (a.nodeCount || 0) })
    }
    return copy.sort(function (a, b) {
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    })
  }

  // Only 4 of 211 published graphs carry portfolioImagePath (verified
  // 2026-09-12), so the card cannot lean on an image. Every other card gets a
  // stable colour derived from its id — same graph, same hue on every visit.
  function hueFor (id) {
    var h = 0
    var s = String(id || '')
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360
    return h
  }

  function initialsFor (title) {
    var words = String(title || '').trim().split(/\s+/).filter(Boolean)
    if (!words.length) return '•'
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
    return (words[0][0] + words[1][0]).toUpperCase()
  }

  function summarize (text, max) {
    var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
    var cap = max || DESC_MAX
    if (t.length <= cap) return t
    var cut = t.slice(0, cap)
    var sp = cut.lastIndexOf(' ')
    return (sp > cap * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;:.\-]$/, '') + '…'
  }

  function fmtDate (iso, lang) {
    if (!iso) return ''
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    try {
      return d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'nb-NO', {
        year: 'numeric', month: 'short', day: 'numeric',
      })
    } catch (e) {
      return String(iso).slice(0, 10)
    }
  }

  // One row -> everything the card needs. Kept pure so the mapping is testable
  // without a DOM.
  function cardData (row, opts) {
    var o = opts || {}
    var md = (row && row.metadata) || {}
    var title = String(row.title || md.title || '').trim() || '(uten tittel)'
    return {
      id: row.id,
      title: title,
      description: summarize(md.description || '', o.descMax),
      areas: graphAreas(row),
      categories: graphCategories(row),
      nodeCount: row.nodeCount || 0,
      updated: fmtDate(row.updatedAt, o.lang),
      image: row.portfolioImagePath || '',
      initials: initialsFor(title),
      hue: hueFor(row.id),
      href: (o.viewer || VIEWER) + encodeURIComponent(row.id),
    }
  }

  // A graph's nodes minus the ones hidden in the editor, in the order the READER sees in
  // the viewer — by node.order, not by array position. The viewer (GNewViewer.vue
  // sortedNodes) gives a node without a numeric order its position among the visible
  // nodes + 1, then sorts by (order || 0); ties keep their array order. Array order put
  // a2341af7's video (order 0, fifth in the array) after four text nodes (2026-09-14).
  // The graph's own nodes are not modified.
  function visibleNodes (graph) {
    var shown = (((graph && graph.nodes) || [])).filter(function (n) { return n && n.visible !== false })
    return shown.map(function (n, i) {
      return { node: n, key: typeof n.order === 'number' ? n.order : i + 1, i: i }
    }).sort(function (a, b) {
      return ((a.key || 0) - (b.key || 0)) || (a.i - b.i)
    }).map(function (x) { return x.node })
  }

  // What the dialog should do with one node. Kept pure so the mapping is testable
  // without a DOM, and so an unknown node type degrades to something visible
  // rather than vanishing silently.
  //
  // `registered` is the Set of types with an approved renderer (VegvisrNode.approvedTypes).
  // Such a node is a DATA type — its meaning lives in metadata as much as in info — so it
  // goes to <vegvisr-node>. Before this branch a micro-story fell through to markdown and
  // the reader got its bare text: no date, no participants, none of its look (2026-10-22,
  // iiba.vegr.ai). Without the Set (vegvisr-node did not load) it still falls through, so
  // the text stays visible.
  function nodeRenderPlan (node, registered) {
    var type = String((node && node.type) || '').toLowerCase()
    var info = String((node && node.info) || '')
    var label = String((node && node.label) || '')
    if (registered && typeof registered.has === 'function' && registered.has(type)) {
      return { kind: 'registered', text: info, label: label }
    }
    if (type === 'mermaid-diagram') {
      return { kind: info.trim() ? 'mermaid' : 'skip', text: info, label: label }
    }
    // markdown-image renders from markdown in the LABEL, not info or path — the
    // viewer's own quirk, documented in CLAUDE.md.
    if (type === 'markdown-image') {
      return { kind: /!\[/.test(label) ? 'markdown' : 'skip', text: label, label: label }
    }
    // An audio node carries its recording in PATH; info is only a note about the file
    // ("Audio file: x.webm"). With no branch here it fell through to the markdown case
    // and the reader got that note and no player (seen 2026-09-14). Same rule as the
    // viewer's GNewAudioNode: the player plays path, label titles it, info sits beneath.
    // A path that is not http(s) falls through, so the note still shows.
    if (type === 'audio') {
      var src = String((node && node.path) || '').trim()
      if (/^https?:\/\//i.test(src)) return { kind: 'audio', text: info, label: label, src: src }
    }
    // A realtime-video node (a meeting recording) keeps a bucket KEY in path
    // ("recordings/video1448764609.mp4", seen 2026-09-14 on a2341af7) — or a full url.
    // With no branch the reader got only its note ("Meeting recording video from the
    // realtimevideos bucket…").
    if (type === 'realtime-video') {
      var rv = realtimeVideoUrl(node && node.path)
      if (rv) return { kind: 'recording', text: info, label: label, src: rv }
    }
    // A cloudflare-video node holds a Cloudflare Stream id — or, like realtime-video, a
    // plain MP4 file — in path. With no branch the reader got only its note and no player
    // (seen 2026-11-11 on nibi.no, graph 0564f1ab). Same rules as the viewer's
    // GNewCloudflareVideoNode.vue. A node with neither falls through, so the note shows.
    if (type === 'cloudflare-video') {
      var cf = cloudflareVideo(node)
      if (cf && cf.kind === 'stream') return { kind: 'video', text: info, label: label, src: cf.src }
      if (cf && cf.kind === 'file') return { kind: 'recording', text: info, label: label, src: cf.src }
    }
    // An album-video node carries a full public http(s) URL to a video in a Photos album
    // in path (mp4, m4v, webm or mov); info is its description. With no branch here it
    // fell through to markdown and the reader got only its note and no player (seen
    // 2026-12-23 on iiba.vegr.ai, graph 9c20c5cf). Same rule as GNewAlbumVideoNode.vue:
    // only a full http(s) URL — never rebuilt from a bucket key, because a World with its
    // own storage serves from another host. A path that is not http(s) falls through, so
    // the note still shows.
    if (type === 'album-video') {
      var av = String((node && node.path) || '').trim()
      if (/^https?:\/\//i.test(av)) return { kind: 'recording', text: info, label: label, src: av }
    }
    // A youtube-video node likewise keeps the video out of info, which holds its
    // description. Without this branch the reader got the description and no video.
    // A node whose url cannot be read falls through, so the description still shows.
    if (type === 'youtube-video') {
      var yt = youtubeEmbed(node)
      if (yt) return { kind: 'video', text: info, label: yt.title, src: yt.src }
    }
    // An html-node is a whole document with its own <style>. Rendered as markdown its
    // CSS was scrubbed and the page arrived unstyled (timestamp badges ran together as
    // "0100:45", seen 2026-09-14 on a2341af7). It gets its own sandboxed frame instead.
    if (type === 'html-node') {
      return info.trim() ? { kind: 'page', text: info, label: label } : { kind: 'skip', text: '', label: label }
    }
    if (type === 'css-node') return { kind: 'skip', text: '', label: label }
    // The editor's password control ("Add password protection to this Knowledge
    // Graph…"). The viewer hides it from readers; so does this dialog.
    if (type === 'password-protection') return { kind: 'skip', text: '', label: label }
    // A newsletter's header node is read by programs (frontPlan); its info is a note for the
    // person editing, not something for the reader.
    if (type === 'nyhetsbrev') return { kind: 'skip', text: '', label: label }
    if (info.trim()) return { kind: 'markdown', text: info, label: label }
    return { kind: 'skip', text: '', label: label }
  }

  // FRONT PAGE (2026-11-13, first use: NIBI Nyhetsbrev – Utgave 2 – 2026 on nibi.no).
  // A graph can ask to be shown as a newspaper front page instead of node under node. It
  // asks with a PLAN, held by the header node of a newsletter graph (type nyhetsbrev,
  // metadata.forside) — normally hidden in the editor, which is why frontPlan reads every
  // node and not visibleNodes(). The plan is layout only; the text stays in the fulltext
  // nodes. The plan's shape, shown here in its older json-node wrapping ("frontpage"): Same plan, same rules as the
  // editor's own front page (Knowledge-Editor, src/components/FrontPageView.tsx) — keep the
  // two in step. A graph without a plan is drawn exactly as before.
  //
  //   { "frontpage": {
  //       "masthead":  { "title": "…", "left": "…", "right": "…" },
  //       "lead":      { "label": "Hovedsak", "story": "<start of heading>", "follow": ["…"] },
  //       "editorial": { "label": "Lederen har ordet" },
  //       "bands":     ["<node id>"],            // non-fulltext nodes in full width
  //       "corner":    { "label": "…", "stories": ["…"], "caption": "…", "color": "#3f8f3a" },
  //       "beside":    ["…"],                    // stories beside the corner
  //       "pullQuote": "…",                      // story whose first [QUOTE] is shown large
  //       "columns":   [ { "groups": [ { "label": "…", "stories": ["…"],
  //                        "dates": { "title": "…", "items": [["27. november", "Julemøte"]] } } ] } ],
  //       "closing":   "…",
  //       "more":      { "label": "Flere saker" } } }
  function frontPlan (graph) {
    var nodes = (graph && graph.nodes) || []
    var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v) }
    var type = function (n) { return String((n && n.type) || '').toLowerCase() }
    // 1. A newsletter graph (graph type "Nyhetsbrevgraf", registered 2026-11-13): its header
    //    node, type nyhetsbrev, carries the plan in metadata.forside. The masthead comes from
    //    the header's own fields unless the plan sets one.
    for (var i = 0; i < nodes.length; i++) {
      if (type(nodes[i]) !== 'nyhetsbrev') continue
      var m = nodes[i].metadata
      if (!isObj(m) || !isObj(m.forside)) return null // a newsletter without a front page
      var plan = {}
      for (var k in m.forside) plan[k] = m.forside[k]
      if (!isObj(plan.masthead)) plan.masthead = { title: m.navn, left: m.utgiver, right: m.utgave }
      return plan
    }
    // 2. Before the graph type existed: a json-node whose info is JSON with a "frontpage" key.
    for (var j = 0; j < nodes.length; j++) {
      var n = nodes[j]
      if (type(n) !== 'json-node' || !n.info) continue
      try {
        var parsed = JSON.parse(String(n.info))
        if (parsed && isObj(parsed.frontpage)) return parsed.frontpage
      } catch (e) { /* not JSON, so not a plan */ }
    }
    return null
  }

  // Every "### Heading" section of a fulltext node is a story. "####" and deeper stay
  // inside the story they belong to; what stands before the first heading is `pre`.
  function splitStories (info) {
    var parts = String(info == null ? '' : info).split(/^###(?!#)[ \t]+/m)
    return {
      pre: parts[0] || '',
      stories: parts.slice(1).map(function (part) {
        var nl = part.indexOf('\n')
        return {
          title: (nl === -1 ? part : part.slice(0, nl)).trim(),
          body: nl === -1 ? '' : part.slice(nl + 1).trim(),
        }
      }),
    }
  }

  // The graph as front page material, in reading order. The text before the first heading
  // of the first fulltext node is the editorial, and a ![Header|…](url) image there is the
  // masthead image. Every other visible node that the dialog can draw is a panel.
  function readFront (graph, registered) {
    var HEADER = /^!\[Header[^\]]*\]\(([^)\s]+)\)[ \t]*$/im
    var out = { image: '', editorial: '', stories: [], panels: [], texts: [] }
    var seen = false
    visibleNodes(graph).forEach(function (node) {
      if (String(node.type || '').toLowerCase() !== 'fulltext') {
        if (nodeRenderPlan(node, registered).kind !== 'skip') out.panels.push(node)
        return
      }
      var split = splitStories(node.info)
      var pre = split.pre
      if (!seen) {
        var header = pre.match(HEADER)
        if (header) {
          out.image = header[1]
          pre = pre.replace(HEADER, '')
        }
      }
      pre = pre.trim()
      if (pre) {
        if (!seen && split.stories.length) out.editorial = pre
        else out.texts.push({ key: 'text-' + node.id, body: pre })
      }
      seen = true
      split.stories.forEach(function (st, i) {
        out.stories.push({ key: node.id + '::' + i, title: st.title, body: st.body })
      })
    })
    return out
  }

  // Where each story goes. A story is named in the plan by the START of its heading and is
  // placed once, in the plan's own order of precedence (lead, follow, corner, beside,
  // closing, columns). A story the plan does not name is never dropped: it lands in `more`.
  // The pull quote and the corner portrait are LIFTED out of their story's text, so neither
  // is shown twice. Returns copies; the graph is not modified.
  function placeFront (plan, read) {
    var QUOTE = /\[QUOTE\s*\|\s*Cited\s*=\s*['"]?(.*?)['"]?\]([\s\S]*?)\[END QUOTE\]/i
    var SIDE = /^!\[(?:Leftside|Rightside)[^\]]*\]\(([^)\s]+)\)[ \t]*\n?/im
    var p = (plan && typeof plan === 'object') ? plan : {}
    var obj = function (v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {} }
    var list = function (v) { return Array.isArray(v) ? v : [] }
    var str = function (v) { return typeof v === 'string' ? v.trim() : '' }
    var stories = list(read && read.stories).map(function (st) {
      return { key: st.key, title: st.title, body: st.body }
    })
    var used = {}
    var take = function (start) {
      start = str(start)
      if (!start) return null
      for (var i = 0; i < stories.length; i++) {
        if (!used[stories[i].key] && stories[i].title.indexOf(start) === 0) {
          used[stories[i].key] = true
          return stories[i]
        }
      }
      return null
    }
    var takeAll = function (starts) {
      return list(starts).map(take).filter(function (st) { return !!st })
    }
    var leadPlan = obj(p.lead)
    var cornerPlan = obj(p.corner)
    var out = {
      masthead: {
        title: str(obj(p.masthead).title), left: str(obj(p.masthead).left), right: str(obj(p.masthead).right),
        image: str(read && read.image),
      },
      leadLabel: str(leadPlan.label),
      lead: take(leadPlan.story),
      follow: takeAll(leadPlan.follow),
      editorialLabel: str(obj(p.editorial).label),
      editorial: str(read && read.editorial),
      corner: {
        label: str(cornerPlan.label), caption: str(cornerPlan.caption),
        color: /^#[0-9a-f]{6}$/i.test(str(cornerPlan.color)) ? str(cornerPlan.color) : '#3f8f3a',
        image: '', stories: takeAll(cornerPlan.stories),
      },
      beside: takeAll(p.beside),
      pull: null,
      columns: [],
      closing: take(p.closing),
      moreLabel: str(obj(p.more).label),
      more: [],
      texts: list(read && read.texts),
      bands: [],
      panels: [],
    }
    out.columns = list(p.columns).map(function (column) {
      return list(obj(column).groups).map(function (group) {
        var g = obj(group)
        var dates = obj(g.dates)
        return {
          label: str(g.label),
          datesTitle: str(dates.title),
          dates: list(dates.items).filter(function (it) { return Array.isArray(it) && it.length >= 2 })
            .map(function (it) { return [String(it[0]), String(it[1])] }),
          stories: takeAll(g.stories),
        }
      }).filter(function (g) { return g.label || g.dates.length || g.stories.length })
    }).filter(function (groups) { return groups.length })
    out.more = stories.filter(function (st) { return !used[st.key] })

    var pullStart = str(p.pullQuote)
    if (pullStart) {
      for (var i = 0; i < stories.length; i++) {
        if (stories[i].title.indexOf(pullStart) !== 0) continue
        var q = stories[i].body.match(QUOTE)
        if (q) {
          out.pull = { cited: q[1].trim(), text: q[2].trim() }
          stories[i].body = stories[i].body.replace(QUOTE, '').trim()
        }
        break
      }
    }
    for (var c = 0; c < out.corner.stories.length; c++) {
      var side = out.corner.stories[c].body.match(SIDE)
      if (side) {
        out.corner.image = side[1]
        out.corner.stories[c].body = out.corner.stories[c].body.replace(SIDE, '').trim()
        break
      }
    }
    // "**Utgave 2 – 2026**" on a line of its own is already in the masthead.
    if (out.masthead.right && out.editorial) {
      var nl = out.editorial.indexOf('\n')
      var first = (nl === -1 ? out.editorial : out.editorial.slice(0, nl)).replace(/\*/g, '').trim()
      if (first === out.masthead.right) out.editorial = nl === -1 ? '' : out.editorial.slice(nl + 1).trim()
    }
    var bandIds = list(p.bands).map(String)
    var panels = list(read && read.panels)
    bandIds.forEach(function (id) {
      for (var j = 0; j < panels.length; j++) {
        if (String(panels[j].id) === id) { out.bands.push(panels[j]); break }
      }
    })
    out.panels = panels.filter(function (n) { return bandIds.indexOf(String(n.id)) === -1 })
    return out
  }

  // The viewer's rule (GNewRealtimeVideoNode.vue): a full http(s) url is used as it is;
  // a bare key is served from the realtimevideos bucket, under recordings/ unless the
  // key already starts there. The host is fixed, so a key cannot point the player
  // anywhere else.
  function realtimeVideoUrl (raw) {
    var v = String(raw == null ? '' : raw).trim()
    if (!v) return ''
    if (/^https?:\/\//i.test(v)) return v
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return '' // javascript:, data: … are not keys
    var key = v.replace(/^\/+/, '')
    return 'https://realtimevideos.vegvisr.org/' + (key.indexOf('recordings/') === 0 ? key : 'recordings/' + key)
  }

  // The viewer's rule (GNewCloudflareVideoNode.vue). A Stream id is exactly 32 hex
  // characters — in path, in metadata.videoId, or inside a cloudflarestream.com /
  // videodelivery.net url (a pasted <iframe> snippet included, in path or info) — and plays
  // in Stream's own iframe on the account's fixed subdomain, so the id cannot point the
  // player anywhere else. Otherwise a path ending in a video file extension is a plain
  // file and goes through the realtime-video key rule.
  function cloudflareVideo (node) {
    function streamId (raw) {
      var v = String(raw == null ? '' : raw).trim()
      if (/^[a-f0-9]{32}$/.test(v)) return v
      var m = v.match(/(?:cloudflarestream\.com|videodelivery\.net)\/([a-f0-9]{32})(?![a-f0-9])/)
      return m ? m[1] : ''
    }
    var path = String((node && node.path) || '').trim()
    var meta = (node && node.metadata) || {}
    var id = streamId(path) || streamId(meta.videoId) || streamId(node && node.info)
    if (id) return { kind: 'stream', src: 'https://customer-7tiaylt74yxtwkg8.cloudflarestream.com/' + id + '/iframe' }
    if (/\.(mp4|webm|mov|m4v)($|[?#])/i.test(path)) {
      var file = realtimeVideoUrl(path)
      if (file) return { kind: 'file', src: file }
    }
    return null
  }

  // The YouTube url rules are the viewer's (GNewVideoNode + src/utils/youtube.js in
  // vegvisr-frontend), so the dialog embeds exactly what the viewer embeds. Real data
  // measured 2026-09-14 over all 37 youtube-video nodes: 20 carry the video in the
  // LABEL as "![YOUTUBE src=<embed url>]Title[END YOUTUBE]", 16 carry a url in PATH
  // (youtu.be 12, watch?v= 3, shorts 1). Path wins over label, as in the viewer.

  // A plain url, or the src of a pasted <iframe> snippet, with &amp; decoded.
  function normalizeVideoUrl (raw) {
    var url = String(raw == null ? '' : raw).trim()
    var src = url.match(/src=["']([^"']+)["']/)
    if (src) url = src[1]
    return url.replace(/&amp;/g, '&')
  }

  // Ids go into an embed url on somebody else's page, so anything that is not a
  // plain YouTube id character is refused rather than encoded into it.
  function youtubeVideoId (url) {
    var u = normalizeVideoUrl(url)
    var patterns = [
      /youtube\.com\/watch\?v=([^&\n?#/]+)/,
      /youtube\.com\/embed\/([^&\n?#/]+)/,
      /youtube\.com\/shorts\/([^&\n?#/]+)/,
      /youtube\.com\/live\/([^&\n?#/]+)/,
      /youtu\.be\/([^&\n?#/]+)/,
      /youtube\.com\/watch\?.*[?&]v=([^&\n?#/]+)/,
    ]
    for (var i = 0; i < patterns.length; i++) {
      var m = u.match(patterns[i])
      if (m && m[1]) return /^[\w-]+$/.test(m[1]) ? m[1] : ''
    }
    return ''
  }

  function youtubeParam (url, name) {
    var m = normalizeVideoUrl(url).match(new RegExp('[?&]' + name + '=([^&\\n#]+)'))
    return m && /^[\w-]+$/.test(m[1]) ? m[1] : ''
  }

  // node -> { src, title } for the embed, or null when no video or playlist can be
  // read from it.
  function youtubeEmbed (node) {
    var path = String((node && node.path) || '').trim()
    var label = String((node && node.label) || '')
    var gv = label.match(/!\[YOUTUBE src=(.+?)\](.+?)\[END YOUTUBE\]/)
    var labelUrl = gv ? gv[1] : label
    var id = youtubeVideoId(path) || youtubeVideoId(labelUrl)
    var from = path || labelUrl
    var list = youtubeParam(from, 'list')
    var clip = youtubeParam(from, 'clip')
    var clipt = youtubeParam(from, 'clipt')
    var base = 'https://www.youtube.com/embed'
    var src
    if (id && clip && clipt) src = base + '/' + id + '?clip=' + clip + '&clipt=' + clipt + '&rel=0&modestbranding=1'
    else if (id && list) src = base + '/' + id + '?list=' + list + '&rel=0&modestbranding=1'
    else if (id) src = base + '/' + id + '?rel=0&modestbranding=1'
    else if (list) src = base + '?listType=playlist&list=' + list + '&rel=0&modestbranding=1'
    else return null
    var title = gv
      ? gv[2].trim()
      : label.replace(/https?:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/)[\w-]+/, '').trim()
    return { src: src, title: title }
  }

  // A meta area can hold graphs written by other accounts, and this grid renders
  // them on SOMEBODY ELSE'S site, so rendered markdown is scrubbed before it is
  // inserted (marked passes raw HTML through by design). These two are the pure,
  // testable half; scrubInto() below does the DOM walk.
  var UNSAFE_TAGS = ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'style']

  // The dialog puts the graph title in its title bar, and the first node's `info`
  // usually opens with that same title as a markdown heading — so it printed twice.
  // Compared loosely (case, whitespace and trailing punctuation ignored) because
  // the two are typed in different places by hand.
  function sameHeading (a, b) {
    var norm = function (s) {
      return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.:;!?–—-]+$/, '').trim()
    }
    var x = norm(a)
    return x !== '' && x === norm(b)
  }

  function isUnsafeUrl (value) {
    // Everything from NUL through space is stripped first: "java\tscript:alert(1)" is a
    // url the browser happily follows but a naive prefix test walks straight past.
    var v = String(value == null ? '' : value).replace(/[ - ]/g, '').toLowerCase()
    return v.indexOf('javascript:') === 0 || v.indexOf('data:text/html') === 0 || v.indexOf('vbscript:') === 0
  }

  // The link that opens one article: base page + ?vgp=<id>, every other part of the
  // address (other parameters, the tab #hash) kept. '' when the base is not an http(s)
  // page — inside the viewer or a builder preview this script runs in a blob: or
  // about:srcdoc frame, and a link to that reaches nobody.
  function shareLink (base, id) {
    try {
      var u = new URL(String(base || ''))
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return ''
      u.searchParams.set(SHARE_PARAM, String(id))
      return u.toString()
    } catch (e) {
      return ''
    }
  }

  // The graph id a page was opened with, or ''.
  function deepLinkId (href) {
    try {
      return (new URL(String(href || '')).searchParams.get(SHARE_PARAM) || '').trim()
    } catch (e) {
      return ''
    }
  }

  // The same address without the article parameter, so a reload after closing the
  // article shows the grid rather than reopening it.
  function withoutDeepLink (href) {
    try {
      var u = new URL(String(href || ''))
      u.searchParams.delete(SHARE_PARAM)
      return u.toString()
    } catch (e) {
      return String(href || '')
    }
  }

  // Plain share links, no SDKs: nothing third-party loads on the host page until the
  // reader picks a service. Endpoints probed 2026-09-14: LinkedIn share-offsite
  // redirects to its share form, x.com/intent/tweet answers 200 (twitter.com 301s to
  // it); Facebook's sharer answers a bare curl with 400 and was checked in a browser.
  function shareTargets (url, title, t) {
    var u = encodeURIComponent(url)
    var ti = encodeURIComponent(title || '')
    return [
      { key: 'facebook', label: 'Facebook', href: 'https://www.facebook.com/sharer/sharer.php?u=' + u },
      { key: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/sharing/share-offsite/?url=' + u },
      { key: 'x', label: 'X', href: 'https://x.com/intent/tweet?url=' + u + (title ? '&text=' + ti : '') },
      {
        key: 'email',
        label: t.email,
        href: 'mailto:?subject=' + ti + '&body=' + encodeURIComponent((title ? title + '\n\n' : '') + url),
      },
    ]
  }

  // The css-nodes the viewer adds to an html-node (GNewHtmlNode.vue collectCssNodes): a
  // 'styles' edge css-node -> html-node, or metadata.appliesTo naming the node or '*',
  // lowest metadata.priority first (default 999). No published graph uses one today
  // (checked 2026-09-14); kept for parity so a styled page does not lose its sheet here.
  function cssForHtmlNode (graph, nodeId) {
    var nodes = (graph && graph.nodes) || []
    var edges = (graph && graph.edges) || []
    var fromEdges = {}
    edges.forEach(function (e) {
      if (e && String(e.label || e.type || '').toLowerCase() === 'styles' && e.target === nodeId && e.source) {
        fromEdges[e.source] = true
      }
    })
    return nodes.filter(function (n) {
      if (!n || n.type !== 'css-node') return false
      var applies = (n.metadata && n.metadata.appliesTo) || []
      return fromEdges[n.id] || applies.indexOf(nodeId) !== -1 || applies.indexOf('*') !== -1
    }).sort(function (a, b) {
      return ((a.metadata && a.metadata.priority) || 999) - ((b.metadata && b.metadata.priority) || 999)
    }).map(function (n) { return String(n.info || '') })
  }

  // PASSWORD PROTECTION — the same check the viewer makes, and only that. The editor's
  // password node stores metadata.passwordHash = btoa(password) and the viewer compares
  // btoa(input) in the browser (useGraphPasswordGate.js). That is NOT protection: the
  // anonymous getknowgraph response carries every node AND the reversible hash
  // (verified 2026-09-14 on e1c58154). This gate keeps ordinary readers out on a
  // customer page, as the viewer does; real protection needs the KG worker to withhold
  // the content — the architect chose this client-side step first (see TODO).
  function isPasswordProtected (graph) {
    var md = (graph && graph.metadata) || {}
    return !!md.passwordProtected
  }

  // btoa throws on characters outside Latin-1; the editor could never have stored such a
  // password, so such input is simply wrong, not an error.
  function passwordMatches (input, storedHash) {
    if (!storedHash) return false
    try {
      return btoa(String(input == null ? '' : input)) === String(storedHash)
    } catch (e) {
      return false
    }
  }

  // ---- DOM + network ----

  // keepStyle is for mermaid output ONLY: mermaid ships the diagram's CSS in a
  // <style> inside the SVG, so stripping it leaves solid black boxes with
  // unreadable labels — rendered, and useless (seen 2026-09-12). Mermaid runs in
  // securityLevel 'strict', which escapes the label text that CSS could hide in.
  // Page markdown never gets this exemption.
  function scrubInto (container, keepStyle) {
    (keepStyle ? UNSAFE_TAGS.filter(function (t) { return t !== 'style' }) : UNSAFE_TAGS).forEach(function (tag) {
      var found = container.querySelectorAll(tag)
      Array.prototype.forEach.call(found, function (el) { el.parentNode.removeChild(el) })
    })
    var all = container.querySelectorAll('*')
    Array.prototype.forEach.call(all, function (el) {
      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase()
        if (name.indexOf('on') === 0) el.removeAttribute(attr.name)
        else if ((name === 'href' || name === 'src' || name === 'xlink:href') && isUnsafeUrl(attr.value)) {
          el.removeAttribute(attr.name)
        }
      })
      // Anything the graph links out to opens in a new tab, so the reader keeps
      // the page they are on — the whole point of the dialog.
      if (el.tagName === 'A' && el.getAttribute('href')) {
        el.setAttribute('target', '_blank')
        el.setAttribute('rel', 'noopener noreferrer')
      }
    })
    return container
  }

  function injectStyle () {
    if (document.getElementById(STYLE_ID)) return
    var css = [
      '.vgp{margin:0;padding:0}',
      '.vgp-title{font:600 1.25rem/1.3 inherit;margin:0 0 .85rem;color:var(--v-text,inherit)}',
      '.vgp-chips{display:flex;flex-wrap:wrap;gap:.45rem;margin:0 0 1rem}',
      '.vgp-chip{font:500 .82rem/1 inherit;padding:.45rem .8rem;border-radius:999px;cursor:pointer;',
      'border:1px solid var(--v-border,rgba(127,127,127,.35));background:transparent;color:var(--v-text,inherit);opacity:.75}',
      '.vgp-chip:hover{opacity:1}',
      '.vgp-chip[aria-pressed="true"]{background:var(--v-primary,#2a9d8f);border-color:var(--v-primary,#2a9d8f);color:#fff;opacity:1}',
      '.vgp-chip-n{opacity:.65;margin-left:.35rem;font-variant-numeric:tabular-nums}',
      // 16px: a smaller font makes iOS Safari zoom the page when the field is focused.
      '.vgp-search{display:block;width:100%;max-width:28rem;box-sizing:border-box;margin:0 0 1rem;padding:.6rem .85rem;',
      'font-family:inherit;font-size:16px;line-height:1.3;color:var(--v-text,inherit);background:var(--v-surface,transparent);',
      'border:1px solid var(--v-border,rgba(127,127,127,.35));border-radius:10px}',
      '.vgp-search:focus{outline:2px solid var(--v-primary,#2a9d8f);outline-offset:1px}',
      '.vgp-grid{display:grid;width:100%}',
      // A card is a <button> in modal mode, so the button UA styles have to be
      // undone: font, text alignment, padding and cursor are NOT inherited.
      '.vgp-card{display:flex;flex-direction:column;overflow:hidden;border-radius:12px;text-decoration:none;color:inherit;',
      'background:var(--v-surface,rgba(127,127,127,.07));border:1px solid var(--v-border,rgba(127,127,127,.18));',
      'font:inherit;text-align:left;padding:0;cursor:pointer;width:100%;',
      'transition:transform .2s ease,box-shadow .2s ease}',
      '.vgp-card:hover{transform:translateY(-3px);box-shadow:0 8px 22px rgba(0,0,0,.13)}',
      '.vgp-card:focus-visible{outline:2px solid var(--v-primary,currentColor);outline-offset:2px}',
      '.vgp-card-wrap{position:relative;display:flex;flex-direction:column}',
      '.vgp-card-wrap .vgp-card{flex:1}',
      '.vgp-card-wrap.vgp-is-hidden .vgp-card{opacity:.48;border-style:dashed;border-color:rgba(127,127,127,.55)}',
      '.vgp-card-wrap.vgp-is-hidden:hover .vgp-card{opacity:.78}',
      '.vgp-eye{position:absolute;top:8px;right:8px;z-index:2;width:34px;height:34px;border-radius:999px;',
      'border:1px solid rgba(255,255,255,.35);background:rgba(15,23,42,.72);color:#fff;',
      'display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;',
      'backdrop-filter:blur(4px);transition:background .15s ease,transform .15s ease,opacity .15s ease}',
      '.vgp-eye:hover{background:rgba(15,23,42,.92);transform:scale(1.06)}',
      '.vgp-eye:focus-visible{outline:2px solid var(--v-primary,#2a9d8f);outline-offset:2px}',
      '.vgp-eye[aria-pressed="true"]{background:rgba(180,35,24,.88);border-color:rgba(255,255,255,.45)}',
      '.vgp-eye[disabled]{opacity:.55;cursor:wait;transform:none}',
      '.vgp-eye svg{width:18px;height:18px;display:block}',
      '.vgp-hidden-pill{position:absolute;top:10px;left:10px;z-index:2;padding:.22rem .55rem;border-radius:999px;',
      'background:rgba(180,35,24,.88);color:#fff;font-family:inherit;font-size:.72rem;font-weight:600;',
      'letter-spacing:.02em;pointer-events:none}',
      '.vgp-hidden-pill[hidden]{display:none}',
      '.vgp-admin-err{margin:0 0 .85rem;padding:.6rem .85rem;border-radius:8px;background:rgba(192,57,43,.1);',
      'border:1px solid rgba(192,57,43,.35);color:#c0392b;font-family:inherit;font-size:.86rem}',
      '.vgp-thumb{position:relative;aspect-ratio:16/9;overflow:hidden;display:flex;align-items:center;justify-content:center}',
      '.vgp-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
      '.vgp-mono{font:700 2rem/1 inherit;color:rgba(255,255,255,.92);letter-spacing:.04em}',
      '.vgp-body{padding:.9rem 1rem 1rem;display:flex;flex-direction:column;gap:.45rem;flex:1}',
      '.vgp-h{font:600 1.02rem/1.35 inherit;margin:0;color:var(--v-text,inherit)}',
      '.vgp-d{font:400 .88rem/1.5 inherit;margin:0;color:var(--v-muted,rgba(127,127,127,.95))}',
      '.vgp-meta{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;margin-top:auto;padding-top:.5rem;',
      'font:500 .74rem/1 inherit;color:var(--v-muted,rgba(127,127,127,.9))}',
      '.vgp-badge{padding:.28rem .5rem;border-radius:6px;background:rgba(127,127,127,.14)}',
      '.vgp-badge-more{background:transparent;border:1px solid rgba(127,127,127,.35);cursor:help}',
      '.vgp-badge-cat{background:rgba(25,135,84,.16)}',
      '.vgp-badge-cat.vgp-badge-more{background:transparent;border-color:rgba(25,135,84,.5)}',
      '.vgp-facts{white-space:nowrap}',
      '.vgp-msg{padding:1.1rem;font:400 .9rem/1.5 inherit;opacity:.75;text-align:center}',
      '.vgp-msg[data-error]{color:#c0392b;opacity:1}',
      // Dialog
      '.vgp-back{position:fixed;inset:0;z-index:2147483000;background:rgba(8,10,14,.62);display:flex;',
      'align-items:flex-start;justify-content:center;padding:4vmin 3vmin;overflow-y:auto}',
      '.vgp-back[hidden]{display:none}',
      '.vgp-dlg{position:relative;width:min(820px,100%);max-height:92vh;display:flex;flex-direction:column;',
      'background:var(--v-bg,#fff);color:var(--v-text,inherit);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.35)}',
      '.vgp-dlg-bar{display:flex;align-items:flex-start;gap:1rem;padding:1.1rem 1.3rem .8rem;',
      'border-bottom:1px solid var(--v-border,rgba(127,127,127,.2))}',
      '.vgp-dlg-h{font:600 1.25rem/1.35 inherit;margin:0;flex:1;color:var(--v-text,inherit)}',
      '.vgp-close{flex:none;width:34px;height:34px;border-radius:50%;border:0;cursor:pointer;font-size:22px;line-height:1;',
      'background:rgba(127,127,127,.16);color:inherit;display:flex;align-items:center;justify-content:center}',
      '.vgp-close:hover{background:rgba(127,127,127,.3)}',
      '.vgp-lock{max-width:340px;margin:2.2rem auto 1.4rem;display:flex;flex-direction:column;gap:.65rem;text-align:center}',
      '.vgp-lock svg{width:38px;height:38px;margin:0 auto .2rem;opacity:.65}',
      '.vgp-lock-title{margin:0 0 .4rem;font-weight:600;font-size:1.05rem}',
      '.vgp-lock-label{text-align:left;font-size:.85rem;opacity:.8}',
      // 1rem on the input: anything smaller makes iOS zoom the page when it takes focus.
      '.vgp-lock input{width:100%;box-sizing:border-box;padding:.65rem .75rem;border-radius:8px;border:1px solid rgba(127,127,127,.45);',
      'background:transparent;color:inherit;font-family:inherit;font-size:1rem}',
      '.vgp-lock input:focus{outline:2px solid var(--v-primary,#2a9d8f);outline-offset:1px}',
      '.vgp-lock button{padding:.7rem;border:0;border-radius:8px;background:var(--v-primary,#2a9d8f);color:#fff;',
      'font-family:inherit;font-size:1rem;font-weight:600;cursor:pointer}',
      '.vgp-lock-error{margin:0;color:#c0392b;font-size:.88rem;text-align:left}',
      '.vgp-lock-error[hidden]{display:none}',
      '.vgp-share{position:relative;flex:none}',
      '.vgp-share[hidden]{display:none}',
      '.vgp-share-btn{height:34px;display:inline-flex;align-items:center;gap:.4rem;padding:0 .85rem;border-radius:999px;border:0;',
      // Longhands on purpose: `font:500 .88rem/1 inherit` is INVALID (inherit cannot be a
      // family inside the shorthand), so the whole declaration is dropped and a <button>
      // keeps the browser's small UI font — seen in the first screenshot of this menu.
      'cursor:pointer;background:rgba(127,127,127,.16);color:inherit;font-family:inherit;font-size:.88rem;font-weight:500;line-height:1}',
      '.vgp-share-btn:hover,.vgp-share-btn[aria-expanded="true"]{background:rgba(127,127,127,.3)}',
      '.vgp-share-btn svg{width:16px;height:16px;flex:none}',
      '.vgp-share-menu{position:absolute;top:calc(100% + 6px);right:0;z-index:3;width:max-content;min-width:210px;',
      'max-width:min(300px,calc(100vw - 2rem));padding:.35rem;border-radius:12px;background:var(--v-bg,#fff);color:var(--v-text,inherit);',
      'border:1px solid var(--v-border,rgba(127,127,127,.25));box-shadow:0 12px 32px rgba(0,0,0,.18)}',
      '.vgp-share-menu[hidden]{display:none}',
      '.vgp-share-item{display:block;width:100%;box-sizing:border-box;text-align:left;padding:.6rem .75rem;border:0;border-radius:8px;',
      'background:transparent;color:inherit;font-family:inherit;font-size:.92rem;font-weight:400;line-height:1.3;text-decoration:none;cursor:pointer}',
      '.vgp-share-item:hover,.vgp-share-item:focus-visible{background:rgba(127,127,127,.14);outline:none}',
      '.vgp-share-sep{height:1px;margin:.3rem .4rem;background:rgba(127,127,127,.2)}',
      '.vgp-share-manual{display:block;padding:.3rem .75rem .6rem;font-size:.82rem}',
      '.vgp-share-manual input{display:block;width:100%;box-sizing:border-box;margin-top:.35rem;padding:.45rem;font-family:inherit;font-size:.8rem;',
      'border:1px solid rgba(127,127,127,.35);border-radius:6px;background:transparent;color:inherit}',
      // overflow-wrap: a long bare url in graph text pushed the dialog body 155px past a
      // 375px screen (seen 2026-09-14, graph 9779e366).
      '.vgp-dlg-body{padding:1.1rem 1.3rem 1.6rem;overflow-y:auto;font:400 1rem/1.6 inherit;overflow-wrap:anywhere}',
      '.vgp-lead{margin:0 0 1.2rem;color:var(--v-muted,rgba(127,127,127,.95));font-size:.95rem}',
      '.vgp-node{margin:0 0 1.1rem}',
      '.vgp-node img{max-width:100%;height:auto}',
      '.vgp-node pre,.vgp-node table{overflow-x:auto;max-width:100%}',
      // Front page (a graph with a "frontpage" plan). Colours follow the host page: text and
      // rules are the dialog's own colour, accents the theme's primary.
      '.vgp-dlg.vgp-dlg-front{width:min(1120px,100%)}',
      '.vgf{--vgf-serif:Georgia,"Iowan Old Style","Palatino Linotype","Times New Roman",serif;--vgf-accent:var(--v-primary,#2a6f97)}',
      '.vgf-kicker{font:700 .72rem/1.4 inherit;text-transform:uppercase;letter-spacing:.16em;margin:0 0 .5rem}',
      '.vgf-accent{color:var(--vgf-accent)}',
      '.vgf-under{border-bottom:1px solid currentColor;padding-bottom:.4rem}',
      '.vgf-mast{border-bottom:4px double currentColor;padding-bottom:.5rem;margin:0 0 1.5rem}',
      '.vgf-strip{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.75rem;border-bottom:1px solid currentColor;',
      'padding-bottom:.4rem;margin:0;opacity:.7}',
      '.vgf-title{font:700 clamp(2.1rem,7vw,3.6rem)/1 var(--vgf-serif);text-align:center;margin:0;padding:.75rem 0;text-wrap:balance}',
      '.vgf-banner{display:block;width:100%;height:auto;border-radius:4px;margin:0 0 2rem}',
      '.vgf-row{display:grid;grid-template-columns:minmax(0,1fr);gap:1.75rem;margin:0 0 2.25rem}',
      '.vgf-row>*{min-width:0}',
      '.vgf-stack{display:flex;flex-direction:column;gap:1.4rem;min-width:0}',
      '.vgf-h{font:700 1.25rem/1.3 var(--vgf-serif);margin:0 0 .5rem;text-wrap:balance;color:inherit}',
      '.vgf-h-lead{font-size:clamp(1.9rem,5vw,3rem);line-height:1.06;margin-bottom:.75rem}',
      '.vgf-story{border-top:3px solid currentColor;padding-top:.5rem;min-width:0}',
      '.vgf-story.vgf-thin{border-top-width:1px}',
      '.vgf-story.vgf-large{margin-top:1.5rem}',
      '.vgf-story.vgf-large>.vgf-h{font-size:clamp(1.5rem,3.4vw,1.9rem)}',
      '.vgf-text{margin:0;font-size:.95rem;line-height:1.6}',
      '.vgf-text>:first-child{margin-top:0}',
      '.vgf-text>:last-child{margin-bottom:0}',
      '.vgf-lead>.vgf-text{font-size:1.1rem}',
      '.vgf-editorial{align-self:start;padding:1rem 1.25rem;border-top:3px solid var(--vgf-accent);background:rgba(127,127,127,.12)}',
      '.vgf-panel{border-top:3px solid currentColor;padding-top:.5rem;margin:0 0 2.25rem}',
      '.vgf-panel>.vgp-node{margin:0}',
      '.vgf-corner{padding:1rem 1.25rem;border-top:3px solid;min-width:0}',
      '.vgf-corner-in{display:grid;grid-template-columns:minmax(0,1fr);gap:1.25rem}',
      '.vgf-fig{margin:0;justify-self:center;max-width:300px}',
      '.vgf-fig img{display:block;width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:4px}',
      '.vgf-fig figcaption{font:italic 1rem/1.4 var(--vgf-serif);text-align:center;margin-top:.4rem;opacity:.75}',
      '.vgf-pull{margin:0 0 2.25rem;padding:1.5rem .5rem;text-align:center;border:solid currentColor;border-width:1px 0}',
      '.vgf-pull p{font:italic 600 clamp(1.5rem,4.2vw,2.25rem)/1.2 var(--vgf-serif);max-width:28ch;margin:0 auto .6rem;text-wrap:balance}',
      '.vgf-pull cite{font-style:normal;opacity:.7;margin:0}',
      '.vgf-dates{border:1px solid var(--v-border,rgba(127,127,127,.4));padding:.75rem .9rem;font-size:.95rem}',
      '.vgf-dates dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.25rem .75rem;margin:0}',
      '.vgf-dates dt{font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.vgf-dates dd{margin:0}',
      '.vgf-closing{border-top:4px double currentColor;padding-top:1rem;text-align:center}',
      '.vgf-closing>.vgf-h{font-size:clamp(1.5rem,4vw,2.25rem);line-height:1.15}',
      '.vgf-closing>.vgf-text{max-width:65ch;margin:0 auto}',
      '@media (min-width:700px){.vgf-corner-pic{grid-template-columns:240px minmax(0,1fr)}.vgf-cols{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '@media (min-width:980px){.vgf-2-1{grid-template-columns:minmax(0,2fr) minmax(0,1fr)}.vgf-cols{grid-template-columns:repeat(3,minmax(0,1fr))}}',
      '.vgp-diagram{margin:0 0 1.1rem;padding:.9rem 1rem;border:1px solid var(--v-border,rgba(127,127,127,.22));border-radius:10px}',
      '.vgp-diagram[data-fallback]{border-style:dashed}',
      '.vgp-diagram figcaption{font:600 .9rem/1.4 inherit;margin-bottom:.6rem}',
      '.vgp-diagram-canvas{overflow-x:auto;margin-bottom:.5rem}',
      '.vgp-diagram-canvas svg{max-width:100%;height:auto;display:block;margin:0 auto}',
      '.vgp-diagram summary{cursor:pointer;font-size:.85rem;opacity:.75}',
      '.vgp-audio,.vgp-recording{margin:0 0 1.1rem;padding:.9rem 1rem;border:1px solid var(--v-border,rgba(127,127,127,.22));border-radius:10px}',
      '.vgp-audio figcaption,.vgp-recording figcaption{font-weight:600;font-size:.9rem;line-height:1.4;margin-bottom:.6rem}',
      '.vgp-audio audio{display:block;width:100%}',
      '.vgp-recording video{display:block;width:100%;height:auto;max-height:70vh;background:#000;border-radius:8px}',
      '.vgp-page{margin:0 0 1.1rem}',
      '.vgp-page-bar{display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-bottom:.45rem}',
      '.vgp-page-title{font:600 .95rem/1.35 inherit;color:var(--v-text,inherit);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.vgp-page-actions{display:flex;align-items:center;gap:.3rem;margin-left:auto;flex-shrink:0}',
      '.vgp-page-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:1px solid var(--v-border,rgba(127,127,127,.22));border-radius:8px;background:transparent;color:var(--v-muted,inherit);cursor:pointer;transition:color .12s,background .12s,border-color .12s}',
      '.vgp-page-btn:hover,.vgp-page-btn:focus-visible{color:var(--v-primary,currentColor);background:color-mix(in srgb,currentColor 8%,transparent);border-color:color-mix(in srgb,currentColor 28%,transparent)}',
      '.vgp-page-btn svg{width:15px;height:15px;display:block}',
      '.vgp-page iframe{display:block;width:100%;height:320px;border:0;border-radius:10px;background:transparent}',
      '.vgp-fullpage{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;background:var(--v-surface,#fff);color:var(--v-text,#1a1a1a)}',
      '.vgp-fullpage-bar{display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:.55rem .9rem;border-bottom:1px solid var(--v-border,rgba(127,127,127,.22));flex-shrink:0;background:var(--v-surface,#fff)}',
      '.vgp-fullpage-title{font:600 .92rem/1.35 inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.vgp-fullpage-actions{display:flex;align-items:center;gap:.4rem;flex-shrink:0}',
      '.vgp-fullpage-btn{display:inline-flex;align-items:center;gap:.35rem;padding:.35rem .65rem;border:1px solid var(--v-border,rgba(127,127,127,.25));border-radius:8px;background:transparent;color:inherit;font:500 .8rem/1.2 inherit;cursor:pointer}',
      '.vgp-fullpage-btn:hover,.vgp-fullpage-btn:focus-visible{background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.vgp-fullpage-btn svg{width:14px;height:14px;display:block}',
      '.vgp-fullpage iframe{flex:1;width:100%;height:100%;border:0;display:block;background:#fff}',
      '.vgp-media-note{margin-top:.5rem;font-size:.85rem;color:var(--v-muted,rgba(127,127,127,.95))}',
      '.vgp-media-note p{margin:0}',
      '.vgp-video{margin:0 0 1.1rem}',
      '.vgp-video figcaption{font:600 .95rem/1.4 inherit;margin-bottom:.6rem}',
      '.vgp-video-frame{position:relative;width:100%;aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:#000}',
      '.vgp-video-frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0}',
      '.vgp-video-about{margin-top:.7rem}',
      '.vgp-video-about img{max-width:100%;height:auto}',
      '.vgp-diagram pre{margin:.6rem 0 0;padding:.7rem;overflow-x:auto;background:rgba(127,127,127,.1);border-radius:6px;font-size:.8rem}',
      '@media (max-width:560px){.vgp-back{padding:0}.vgp-dlg{width:100%;max-height:100vh;border-radius:0;min-height:100vh}}',
      '@media (prefers-reduced-motion:reduce){.vgp-card{transition:none}.vgp-card:hover{transform:none}}',
    ].join('')
    var el = document.createElement('style')
    el.id = STYLE_ID
    el.textContent = css
    document.head.appendChild(el)
  }

  function applyGridStyle (grid, root) {
    var gap = parseInt(root.getAttribute('data-gap') || '16', 10)
    if (isNaN(gap) || gap < 0) gap = 16
    var columns = (root.getAttribute('data-columns') || 'auto').trim()
    grid.style.gap = gap + 'px'
    if (columns === 'auto' || columns === '') {
      grid.style.gridTemplateColumns = 'repeat(auto-fill,minmax(min(' + MIN_CARD + 'px,100%),1fr))'
    } else {
      var n = parseInt(columns, 10)
      if (isNaN(n) || n < 1) n = 3
      // Honour the requested count where there is room, but never below a usable
      // card width — a hard repeat(4,1fr) on a phone gives 80px cards. The track
      // floor is whichever is larger: the author's Nth of the row, or MIN_CARD,
      // so a narrow screen drops to as many columns as actually fit.
      var share = 'calc((100% - ' + (n - 1) * gap + 'px) / ' + n + ')'
      grid.style.gridTemplateColumns =
        'repeat(auto-fill,minmax(min(max(' + share + ',' + MIN_CARD + 'px),100%),1fr))'
    }
  }

  function message (root, text, isError) {
    var el = document.createElement('div')
    el.className = 'vgp-msg'
    if (isError) el.setAttribute('data-error', '')
    el.textContent = text
    root.appendChild(el)
  }

  function withAccept (headers) {
    var h = { accept: 'application/json' }
    for (var k in (headers || {})) h[k] = headers[k]
    return h
  }

  // data-token-from="localStorage:<key>" — the token the host page already keeps for its
  // signed-in user. Only that source is read; a token written into the markup is not.
  //
  // The stored value comes in two shapes, and both are read (2026-12-04):
  //  - a bare token string (me.sodesign.no keeps one under vitalinnsikt_apiToken);
  //  - the JSON record <vegvisr-auth> writes under vegvisr_user: {"email","role","token"}.
  //    Sending that whole record as X-API-Token made the knowledge worker answer 401
  //    "Invalid API token", so every page gated by <vegvisr-auth> showed the error state
  //    to a signed-in user (gruppesamtaler.enkelendring.no). The record's `token` is the
  //    magic-link session token, which the worker accepts in X-API-Token.
  function tokenHeaders (spec) {
    var m = /^localStorage:(.+)$/.exec(String(spec || '').trim())
    if (!m) return {}
    var tok = ''
    try { tok = window.localStorage.getItem(m[1].trim()) || '' } catch (e) { tok = '' }
    tok = String(tok).trim()
    if (tok.charAt(0) === '{') {
      var rec = null
      try { rec = JSON.parse(tok) } catch (e) { rec = null }
      tok = rec && typeof rec === 'object'
        ? String(rec.token || rec.emailVerificationToken || rec.apiToken || '').trim()
        : ''
    }
    if (tok === 'null' || tok === 'undefined') tok = ''
    return tok ? { 'X-API-Token': tok } : {}
  }

  // Signed-in Superadmin session from <vegvisr-auth> (localStorage.vegvisr_user).
  // Returns { token, email } when role is Superadmin and a token is present, else null.
  function superadminAuth () {
    var raw = ''
    try { raw = window.localStorage.getItem('vegvisr_user') || window.localStorage.getItem('user') || '' } catch (e) { return null }
    if (!raw || raw.charAt(0) !== '{') return null
    var rec = null
    try { rec = JSON.parse(raw) } catch (e) { return null }
    if (!rec || typeof rec !== 'object') return null
    var role = String(rec.role || rec.Role || '').trim().toLowerCase()
    if (role !== 'superadmin') return null
    var tok = String(rec.token || rec.emailVerificationToken || rec.apiToken || '').trim()
    if (!tok || tok === 'null' || tok === 'undefined') return null
    return { token: tok, email: String(rec.email || '').trim() }
  }

  // Eye / eye-off SVG built with DOM APIs (never innerHTML).
  function eyeSvg (isHidden) {
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.setAttribute('aria-hidden', 'true')
    function add (tag, attrs) {
      var el = document.createElementNS(ns, tag)
      for (var k in attrs) el.setAttribute(k, attrs[k])
      svg.appendChild(el)
    }
    if (isHidden) {
      add('path', { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94' })
      add('path', { d: 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' })
      add('path', { d: 'M14.12 14.12a3 3 0 1 1-4.24-4.24' })
      add('line', { x1: '1', y1: '1', x2: '23', y2: '23' })
    } else {
      add('path', { d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' })
      add('circle', { cx: '12', cy: '12', r: '3' })
    }
    return svg
  }

  // World mode lists one set; a meta-area attribute narrows it here, not on the server.
  function inAreas (row, areas) {
    if (!areas.length) return true
    return areas.some(function (a) { return matchesArea(row, a) })
  }

  // Fetch ONE area completely (paged), or every published graph when area is ''.
  function fetchArea (endpoint, area, onRows, headers) {
    var rows = []
    function page (offset) {
      var url = endpoint + (endpoint.indexOf('?') === -1 ? '?' : '&') +
        'offset=' + offset + '&limit=' + PAGE +
        (area ? '&metaArea=' + encodeURIComponent(area) : '')
      return fetch(url, { headers: withAccept(headers) }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      }).then(function (data) {
        var got = (data && data.results) || []
        rows = rows.concat(got)
        var more = data && data.hasMore && got.length && rows.length < CEILING
        return more ? page(offset + got.length) : rows
      })
    }
    return page(0).then(onRows || function (r) { return r })
  }

  function thumbFor (card) {
    var thumb = document.createElement('div')
    thumb.className = 'vgp-thumb'
    if (card.image) {
      var img = document.createElement('img')
      img.alt = ''
      // NOT loading="lazy", and onerror BEFORE src. Both were wrong here until
      // 2026-09-13, and together they made a card with a real portfolioImagePath
      // render as a BLANK rectangle: the lazy heuristic never started the load for
      // an image this script creates and appends (currentSrc stayed empty,
      // complete stayed false, neither load nor error ever fired), so the gradient
      // fallback below could not run either. It went unnoticed because only 4 of
      // 211 published graphs carry an image, and no card in any earlier test had
      // one. Revisit with IntersectionObserver if a grid ever carries enough
      // images to be worth deferring.
      img.onerror = function () {
        if (img.parentNode === thumb) thumb.removeChild(img)
        paintFallback(thumb, card)
      }
      img.src = card.image
      thumb.appendChild(img)
    } else {
      paintFallback(thumb, card)
    }
    return thumb
  }

  function paintFallback (thumb, card) {
    thumb.style.background =
      'linear-gradient(135deg,hsl(' + card.hue + ',52%,42%),hsl(' + ((card.hue + 38) % 360) + ',58%,30%))'
    var mono = document.createElement('span')
    mono.className = 'vgp-mono'
    mono.textContent = card.initials
    thumb.appendChild(mono)
  }

  // Built with DOM APIs, never innerHTML: titles and descriptions come from a
  // database and land on a public page.
  function cardEl (card, opts) {
    // In modal mode the card is a BUTTON, not a link: with no href there is no
    // middle-click, cmd-click or "copy link" that could still carry the reader off
    // this site. A link is used only when the author asked for one with
    // data-open="page"/"self".
    var modal = opts.open === 'modal'
    var a = document.createElement(modal ? 'button' : 'a')
    a.className = 'vgp-card'
    if (modal) {
      a.type = 'button'
      a.addEventListener('click', function () { openDialog(card, opts) })
    } else {
      a.href = card.href
      a.target = opts.open === 'self' ? '_self' : opts.target
      if (a.target === '_blank') a.rel = 'noopener noreferrer'
    }
    a.setAttribute('data-graph-id', card.id)

    a.appendChild(thumbFor(card))

    var body = document.createElement('div')
    body.className = 'vgp-body'
    var h = document.createElement('h3')
    h.className = 'vgp-h'
    h.textContent = card.title
    body.appendChild(h)

    if (card.description) {
      var p = document.createElement('p')
      p.className = 'vgp-d'
      p.textContent = card.description
      body.appendChild(p)
    }

    var meta = document.createElement('div')
    meta.className = 'vgp-meta'
    // Categories first, then meta areas; each list has its own limit and its own "+N".
    function badges (list, limit, cls) {
      var plan = badgePlan(list, limit)
      plan.shown.forEach(function (name) {
        var b = document.createElement('span')
        b.className = 'vgp-badge' + (cls ? ' ' + cls : '')
        b.textContent = name
        meta.appendChild(b)
      })
      if (plan.hidden.length) {
        var more = document.createElement('span')
        more.className = 'vgp-badge vgp-badge-more' + (cls ? ' ' + cls : '')
        more.textContent = '+' + plan.hidden.length
        more.title = plan.hidden.join(', ')
        more.setAttribute('aria-label', '+' + plan.hidden.length + ': ' + plan.hidden.join(', '))
        meta.appendChild(more)
      }
    }
    var catLimit = typeof opts.categories === 'number' ? opts.categories : 0
    if (catLimit !== 0) badges(card.categories, catLimit, 'vgp-badge-cat')
    badges(card.areas, typeof opts.badges === 'number' ? opts.badges : 3, '')
    // Count and date share ONE span so the separator can never wrap onto the next
    // line ahead of the date, which is what a separate dot element did once the
    // area badges filled the first row.
    var facts = []
    if (card.nodeCount) facts.push(card.nodeCount + ' ' + opts.t.nodes)
    if (card.updated) facts.push(opts.t.updated + ' ' + card.updated)
    if (facts.length) {
      var f = document.createElement('span')
      f.className = 'vgp-facts'
      f.textContent = facts.join(' · ')
      meta.appendChild(f)
    }
    body.appendChild(meta)
    a.appendChild(body)
    if (!opts.onToggleHidden) return a

    // Superadmin eye toggle lives as a sibling of the card <button>/<a> inside a wrapper,
    // so there is never a nested interactive <button> inside <button>/<a>.
    var wrap = document.createElement('div')
    wrap.className = 'vgp-card-wrap'
    var isHidden = !!(opts.isHidden && opts.isHidden(card.id))
    if (isHidden) wrap.classList.add('vgp-is-hidden')
    wrap.appendChild(a)

    var pill = document.createElement('span')
    pill.className = 'vgp-hidden-pill'
    pill.textContent = opts.t.hiddenBadge
    if (!isHidden) pill.setAttribute('hidden', '')
    wrap.appendChild(pill)

    var btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'vgp-eye'
    btn.setAttribute('aria-pressed', isHidden ? 'true' : 'false')
    var label = isHidden ? opts.t.showCard : opts.t.hideCard
    btn.setAttribute('aria-label', label)
    btn.title = label
    btn.appendChild(eyeSvg(isHidden))
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation()
      opts.onToggleHidden(card.id, { wrap: wrap, btn: btn, pill: pill })
    })
    wrap.appendChild(btn)
    return wrap
  }

  function renderGrid (host, rows, opts, root, emptyText) {
    host.textContent = ''
    if (!rows.length) {
      message(host, emptyText || opts.t.empty)
      return
    }
    var grid = document.createElement('div')
    grid.className = 'vgp-grid'
    applyGridStyle(grid, root)
    rows.forEach(function (row) { grid.appendChild(cardEl(cardData(row, opts), opts)) })
    host.appendChild(grid)
  }

  // Which of a card's meta areas get a badge. limit is a number, or -1 for all.
  function badgePlan (areas, limit) {
    var all = areas || []
    if (limit < 0 || all.length <= limit) return { shown: all.slice(), hidden: [] }
    return { shown: all.slice(0, limit), hidden: all.slice(limit) }
  }

  // The rows whose title or description holds EVERY word of the query, in the order given.
  // The description is the graph's whole one: the card shows a shortened copy, and a word
  // past the cut must still find its graph. An empty query keeps everything.
  function searchRows (rows, query) {
    var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return rows
    return rows.filter(function (row) {
      var md = (row && row.metadata) || {}
      var hay = (String((row && row.title) || md.title || '') + '\n' + String(md.description || '')).toLowerCase()
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) === -1) return false
      return true
    })
  }

  // onPick, when given, receives the picked chip's rows instead of the grid being drawn
  // here: with a search field on the page the grid is the chip's set narrowed by the query.
  function buildChips (root, host, all, areas, opts, onPick) {
    var bar = document.createElement('div')
    bar.className = 'vgp-chips'
    var defs = [{ key: '', label: opts.t.all, rows: all }]
    areas.forEach(function (area) {
      defs.push({
        key: area,
        label: area,
        rows: all.filter(function (r) { return matchesArea(r, area) }),
      })
    })
    var buttons = []
    defs.forEach(function (def) {
      var b = document.createElement('button')
      b.type = 'button'
      b.className = 'vgp-chip'
      b.setAttribute('aria-pressed', def.key === '' ? 'true' : 'false')
      b.appendChild(document.createTextNode(def.label))
      var n = document.createElement('span')
      n.className = 'vgp-chip-n'
      n.textContent = String(def.rows.length)
      b.appendChild(n)
      b.addEventListener('click', function () {
        buttons.forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false') })
        if (onPick) onPick(def.rows)
        else renderGrid(host, limitRows(def.rows, opts.limit), opts, root)
      })
      buttons.push(b)
      bar.appendChild(b)
    })
    return bar
  }

  function limitRows (rows, limit) {
    return limit > 0 ? rows.slice(0, limit) : rows
  }

  // ---- the dialog: the reader stays on this site ----

  var fulltextPromise = null

  // Loaded on the FIRST card open, not with the grid: a portfolio that nobody
  // clicks should not pull 42KB of renderer plus marked.
  function ensureFulltext () {
    if (fulltextPromise) return fulltextPromise
    fulltextPromise = new Promise(function (resolve, reject) {
      if (window.VegvisrFulltext) return resolve(window.VegvisrFulltext)
      var existing = document.querySelector('script[src="' + FULLTEXT_URL + '"]')
      var s = existing || document.createElement('script')
      s.addEventListener('load', function () { resolve(window.VegvisrFulltext) })
      s.addEventListener('error', function () { reject(new Error('could not load ' + FULLTEXT_URL)) })
      if (!existing) {
        s.src = FULLTEXT_URL
        document.head.appendChild(s)
      }
    }).then(function (api) {
      if (!api) throw new Error('vegvisr-fulltext loaded but exposed no VegvisrFulltext')
      return api.ready().then(function () { return api })
    })
    return fulltextPromise
  }

  // The types <vegvisr-node> can show, per World. NEVER rejects: if the element or
  // /node-types cannot be reached, the answer is an empty Set and every node renders as
  // it did before this existed.
  var nodeTypesPromises = {}
  function ensureNodeTypes (world) {
    var key = world || ''
    if (nodeTypesPromises[key]) return nodeTypesPromises[key]
    nodeTypesPromises[key] = new Promise(function (resolve, reject) {
      if (window.VegvisrNode) return resolve(window.VegvisrNode)
      var existing = document.querySelector('script[src="' + NODE_URL + '"]')
      var s = existing || document.createElement('script')
      s.addEventListener('load', function () { resolve(window.VegvisrNode) })
      s.addEventListener('error', function () { reject(new Error('could not load ' + NODE_URL)) })
      if (!existing) {
        s.src = NODE_URL
        document.head.appendChild(s)
      }
    }).then(function (VN) {
      if (!VN || typeof VN.approvedTypes !== 'function') throw new Error('vegvisr-node loaded but exposed no VegvisrNode')
      return VN.approvedTypes(undefined, key)
    }).catch(function (e) {
      console.warn('[graph-portfolio] registered node types unavailable, showing them as text:', e && e.message)
      return new Set()
    })
    return nodeTypesPromises[key]
  }

  var mermaidPromise = null

  function ensureMermaid () {
    if (mermaidPromise) return mermaidPromise
    mermaidPromise = new Promise(function (resolve, reject) {
      if (window.mermaid) return resolve(window.mermaid)
      var existing = document.querySelector('script[src="' + MERMAID_URL + '"]')
      var s = existing || document.createElement('script')
      s.addEventListener('load', function () { resolve(window.mermaid) })
      s.addEventListener('error', function () { reject(new Error('could not load ' + MERMAID_URL)) })
      if (!existing) {
        s.src = MERMAID_URL
        document.head.appendChild(s)
      }
    }).then(function (m) {
      if (!m) throw new Error('mermaid loaded but exposed no global')
      // startOnLoad would have mermaid hunt the whole page for .mermaid elements,
      // including the host site's own; this component renders its diagrams itself.
      m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' })
      return m
    })
    return mermaidPromise
  }

  var diagramSeq = 0

  var dialog = null // one dialog serves every grid on the page

  function buildDialog () {
    if (dialog) return dialog
    var back = document.createElement('div')
    back.className = 'vgp-back'
    back.setAttribute('hidden', '')
    var box = document.createElement('div')
    box.className = 'vgp-dlg'
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    var bar = document.createElement('div')
    bar.className = 'vgp-dlg-bar'
    var heading = document.createElement('h2')
    heading.className = 'vgp-dlg-h'
    heading.id = 'vgp-dlg-h'
    box.setAttribute('aria-labelledby', heading.id)
    var close = document.createElement('button')
    close.type = 'button'
    close.className = 'vgp-close'
    close.innerHTML = '&times;'
    var share = document.createElement('div')
    share.className = 'vgp-share'
    var shareBtn = document.createElement('button')
    shareBtn.type = 'button'
    shareBtn.className = 'vgp-share-btn'
    shareBtn.setAttribute('aria-haspopup', 'true')
    shareBtn.setAttribute('aria-expanded', 'false')
    shareBtn.appendChild(shareIcon())
    var shareLabel = document.createElement('span')
    shareBtn.appendChild(shareLabel)
    var menu = document.createElement('div')
    menu.className = 'vgp-share-menu'
    menu.setAttribute('hidden', '')
    share.appendChild(shareBtn)
    share.appendChild(menu)
    bar.appendChild(heading)
    bar.appendChild(share)
    bar.appendChild(close)
    var body = document.createElement('div')
    body.className = 'vgp-dlg-body'
    box.appendChild(bar)
    box.appendChild(body)
    back.appendChild(box)
    document.body.appendChild(back)
    dialog = {
      back: back, box: box, heading: heading, close: close, body: body, opener: null, open: false,
      share: share, shareBtn: shareBtn, shareLabel: shareLabel, menu: menu,
    }

    close.addEventListener('click', function () { closeDialog() })
    back.addEventListener('click', function (e) { if (e.target === back) closeDialog() })
    shareBtn.addEventListener('click', function () {
      if (menu.hasAttribute('hidden')) openShareMenu()
      else closeShareMenu(true)
    })
    // A click anywhere else in the dialog closes the menu; a click on the backdrop
    // closes the dialog, which closes the menu with it.
    box.addEventListener('click', function (e) {
      if (!menu.hasAttribute('hidden') && !share.contains(e.target)) closeShareMenu(false)
    })
    document.addEventListener('keydown', function (e) {
      if (!dialog.open) return
      if (e.key === 'Escape') {
        e.preventDefault()
        // Esc peels one layer: an open menu first, the dialog on the next press.
        if (!menu.hasAttribute('hidden')) closeShareMenu(true)
        else closeDialog()
      } else if (e.key === 'Tab') trapTab(e)
    })
    // Browser Back closes the dialog instead of leaving the site — the behaviour
    // a phone's back gesture implies. The history entry carries no url change, so
    // the host page's own address is never rewritten.
    window.addEventListener('popstate', function () { if (dialog.open) closeDialog(true) })
    return dialog
  }

  function trapTab (e) {
    // audio[controls], iframe and summary take focus too; left out, Tab walked off the
    // last one and out of the dialog.
    // Only what is actually rendered: the closed menu's items and a hidden Share button
    // are still in the DOM, and wrapping focus onto an invisible element loses it.
    var focusable = Array.prototype.filter.call(
      dialog.box.querySelectorAll('a[href], button, input, audio[controls], video[controls], iframe, summary, [tabindex]:not([tabindex="-1"])'),
      function (el) { return el.getClientRects().length > 0 }
    )
    if (!focusable.length) return
    var first = focusable[0]
    var last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  function shareIcon () {
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    ;['M12 15V3', 'M7.5 7.5 12 3l4.5 4.5', 'M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8'].forEach(function (d) {
      var p = document.createElementNS(ns, 'path')
      p.setAttribute('d', d)
      svg.appendChild(p)
    })
    return svg
  }

  // Built fresh on every open, from what the dialog is showing now.
  function openShareMenu () {
    var d = dialog
    var t = d.shareOpts.t
    var link = d.shareLink
    var menu = d.menu
    menu.textContent = ''
    menu.setAttribute('aria-label', t.shareMenu)

    function item (tag, label) {
      var el = document.createElement(tag)
      el.className = 'vgp-share-item'
      if (tag === 'button') el.type = 'button'
      el.textContent = label
      menu.appendChild(el)
      return el
    }

    // The device's own share sheet (Messenger, WhatsApp, SMS …) wherever the browser
    // offers one. Cancelling it is not an error.
    if (typeof navigator.share === 'function') {
      item('button', t.shareVia).addEventListener('click', function () {
        closeShareMenu(true)
        navigator.share({ title: d.shareTitle, url: link }).catch(function (err) {
          if (err && err.name !== 'AbortError') log('share sheet refused: ' + (err.message || err.name))
        })
      })
    }

    var copyBtn = item('button', t.copy)
    copyBtn.addEventListener('click', function () {
      var done = function () {
        copyBtn.textContent = t.copied
        setTimeout(function () { if (copyBtn.isConnected) copyBtn.textContent = t.copy }, 2000)
      }
      // No clipboard, or the page's frame is not allowed it: show the link selected so
      // the reader can copy it by hand, rather than failing silently.
      var manual = function () {
        if (menu.querySelector('.vgp-share-manual')) return
        var box = document.createElement('label')
        box.className = 'vgp-share-manual'
        box.appendChild(document.createTextNode(t.copyManual))
        var input = document.createElement('input')
        input.type = 'text'
        input.readOnly = true
        input.value = link
        box.appendChild(input)
        copyBtn.insertAdjacentElement('afterend', box)
        input.focus()
        input.select()
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(link).then(done, function (err) {
          log('clipboard refused: ' + (err && err.message ? err.message : err))
          manual()
        })
      } else {
        manual()
      }
    })

    var sep = document.createElement('div')
    sep.className = 'vgp-share-sep'
    menu.appendChild(sep)

    shareTargets(link, d.shareTitle, t).forEach(function (target) {
      var a = item('a', target.label)
      a.href = target.href
      a.setAttribute('data-share', target.key)
      if (target.key !== 'email') {
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
      }
      a.addEventListener('click', function () { closeShareMenu(false) })
    })

    menu.removeAttribute('hidden')
    d.shareBtn.setAttribute('aria-expanded', 'true')
    var first = menu.querySelector('.vgp-share-item')
    if (first) first.focus()
  }

  function closeShareMenu (refocus) {
    if (!dialog || dialog.menu.hasAttribute('hidden')) return
    dialog.menu.setAttribute('hidden', '')
    dialog.menu.textContent = ''
    dialog.shareBtn.setAttribute('aria-expanded', 'false')
    if (refocus) dialog.shareBtn.focus()
  }

  function closeDialog (fromPopstate) {
    if (!dialog || !dialog.open) return
    closeShareMenu(false)
    dialog.open = false
    dialog.back.setAttribute('hidden', '')
    dialog.body.textContent = ''
    document.documentElement.style.overflow = dialog.prevOverflow || ''
    if (!fromPopstate && dialog.pushed) window.history.back()
    dialog.pushed = false
    if (dialog.opener && dialog.opener.focus) dialog.opener.focus()
  }

  function openDialog (card, opts) {
    var d = buildDialog()
    d.opener = document.activeElement
    d.open = true
    d.heading.textContent = card.title
    d.body.textContent = ''
    d.box.classList.remove('vgp-dlg-front')
    d.close.setAttribute('aria-label', opts.t.close)
    d.close.title = opts.t.close
    closeShareMenu(false)
    // Read the address at open time, not at mount: a host page's router may have moved on.
    d.shareLink = shareLink(opts.shareUrl || window.location.href, card.id)
    d.shareTitle = card.title
    d.shareOpts = opts
    d.shareLabel.textContent = opts.t.share
    d.shareBtn.title = opts.t.shareMenu
    if (d.shareLink) d.share.removeAttribute('hidden')
    else d.share.setAttribute('hidden', '')
    d.prevOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    d.back.removeAttribute('hidden')
    d.box.scrollTop = 0
    d.close.focus()
    try {
      window.history.pushState({ vgpDialog: card.id }, '')
      d.pushed = true
    } catch (e) { d.pushed = false }

    var loading = document.createElement('div')
    loading.className = 'vgp-msg'
    loading.textContent = opts.t.loadingGraph
    d.body.appendChild(loading)

    var token = card.id
    d.token = token
    Promise.all([
      fetch(GRAPH_ENDPOINT + encodeURIComponent(card.id), { headers: withAccept(opts.headers) })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() }),
      ensureFulltext(),
      ensureNodeTypes(opts.world),
    ]).then(function (both) {
      if (!d.open || d.token !== token) return // closed, or another card opened meanwhile
      var withTitle = {}
      for (var k in opts) withTitle[k] = opts[k]
      withTitle.dialogTitle = card.title
      withTitle.registeredTypes = both[2]
      if (isPasswordProtected(both[0]) && !passwordRemembered(card.id)) {
        renderPasswordGate(d, both[0], both[1], withTitle, card.id, token)
        return
      }
      renderGraphInto(d.body, both[0], both[1], withTitle)
    }).catch(function (err) {
      console.error('[graph-portfolio] could not open graph ' + card.id + ':', err)
      if (!d.open || d.token !== token) return
      d.body.textContent = ''
      message(d.body, opts.t.graphError, true)
    })
  }

  // The viewer's session key, so the rule reads the same in both places: a correct
  // password is remembered for this browser tab only. sessionStorage can throw in a
  // sandboxed frame — then the reader is simply asked again next time.
  function passwordRemembered (id) {
    try {
      return window.sessionStorage.getItem('graph_password_verified_' + id) === 'true'
    } catch (e) {
      return false
    }
  }

  function rememberPassword (id) {
    try {
      window.sessionStorage.setItem('graph_password_verified_' + id, 'true')
    } catch (e) { /* not remembered; asked again next open */ }
  }

  // Nothing of the article is put in the page until the password matches — not the
  // description, not a node. (The fetched graph is still in memory; see the note above
  // isPasswordProtected.)
  function renderPasswordGate (d, graph, ft, opts, id, token) {
    var t = opts.t
    var body = d.body
    body.textContent = ''
    var form = document.createElement('form')
    form.className = 'vgp-lock'
    form.noValidate = true
    form.appendChild(lockIcon())
    var inputId = 'vgp-pw-' + (++diagramSeq)
    var title = document.createElement('p')
    title.className = 'vgp-lock-title'
    title.id = inputId + '-t'
    title.textContent = t.locked
    form.appendChild(title)
    var label = document.createElement('label')
    label.className = 'vgp-lock-label'
    label.htmlFor = inputId
    label.textContent = t.password
    form.appendChild(label)
    var input = document.createElement('input')
    input.type = 'password'
    input.id = inputId
    input.autocomplete = 'current-password'
    form.appendChild(input)
    var err = document.createElement('p')
    err.className = 'vgp-lock-error'
    err.setAttribute('role', 'alert')
    err.setAttribute('hidden', '')
    form.appendChild(err)
    var submit = document.createElement('button')
    submit.type = 'submit'
    submit.textContent = t.unlock
    form.appendChild(submit)
    input.setAttribute('aria-describedby', title.id)

    form.addEventListener('submit', function (e) {
      e.preventDefault()
      if (!d.open || d.token !== token) return
      var value = input.value
      if (!value) {
        err.textContent = t.noPassword
        err.removeAttribute('hidden')
        input.focus()
        return
      }
      if (passwordMatches(value, ((graph && graph.metadata) || {}).passwordHash)) {
        rememberPassword(id)
        renderGraphInto(body, graph, ft, opts)
        body.scrollTop = 0
        d.close.focus()
        return
      }
      err.textContent = t.wrongPassword
      err.removeAttribute('hidden')
      input.focus()
      input.select()
    })
    body.appendChild(form)
    input.focus()
  }

  function lockIcon () {
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.8')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    ;['M6 11h12v10H6z', 'M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11'].forEach(function (dd) {
      var p = document.createElementNS(ns, 'path')
      p.setAttribute('d', dd)
      svg.appendChild(p)
    })
    return svg
  }

  function renderGraphInto (body, graph, ft, opts) {
    body.textContent = ''
    // A graph with a front page plan is drawn as one. Anything going wrong there must not
    // cost the reader the article: the body is emptied and the graph drawn the plain way.
    var box = body.closest ? body.closest('.vgp-dlg') : null
    if (box) box.classList.remove('vgp-dlg-front')
    var plan = frontPlan(graph)
    if (plan) {
      try {
        if (renderFrontInto(body, graph, ft, opts, plan)) {
          if (box) box.classList.add('vgp-dlg-front')
          return
        }
      } catch (e) {
        console.warn('[graph-portfolio] front page did not render, showing the plain article:', e)
      }
      body.textContent = ''
    }
    var md = (graph && graph.metadata) || {}
    if (md.description) {
      var lead = document.createElement('p')
      lead.className = 'vgp-lead'
      lead.textContent = md.description
      body.appendChild(lead)
    }
    var rendered = 0
    visibleNodes(graph).forEach(function (node) {
      var el = nodeEl(node, graph, ft, opts)
      if (!el) return
      // Drop the first node's opening heading when it merely repeats the title
      // already shown in the dialog bar.
      if (rendered === 0 && el.vgpMarkdown) {
        var first = el.firstElementChild
        if (first && /^H[1-3]$/.test(first.tagName) && sameHeading(first.textContent, opts.dialogTitle)) {
          el.removeChild(first)
        }
      }
      body.appendChild(el)
      rendered += 1
    })
    if (!rendered) message(body, opts.t.emptyGraph)
  }

  // One node as the element the dialog shows for it, or null for a node it skips. Shared by
  // the plain article and the front page, so a node looks the same in both.
  function nodeEl (node, graph, ft, opts) {
    var plan = nodeRenderPlan(node, opts.registeredTypes)
    if (plan.kind === 'skip') return null
    if (plan.kind === 'registered') {
      var el = document.createElement('vegvisr-node')
      el.className = 'vgp-node'
      el.style.display = 'block'
      if (opts.world) el.world = opts.world
      // A plain copy: the element posts it into a frame, and the graph object stays ours.
      el.node = { id: node.id, label: node.label, type: node.type, info: node.info, metadata: node.metadata || {} }
      return el
    }
    if (plan.kind === 'mermaid') return diagramEl(plan, opts)
    if (plan.kind === 'audio') return mediaEl(plan, ft, 'audio')
    if (plan.kind === 'recording') return mediaEl(plan, ft, 'video')
    if (plan.kind === 'page') return pageEl(plan, cssForHtmlNode(graph, node.id), opts.pageStart, opts.t)
    if (plan.kind === 'video') return videoEl(plan, ft)
    var section = markdownEl(plan.text, ft, node.id)
    section.vgpMarkdown = true
    return section
  }

  // Fulltext (markdown + Vegvisr elements) as a scrubbed element. Text that does not render
  // is shown as it stands rather than lost.
  function markdownEl (text, ft, id) {
    var section = document.createElement('div')
    section.className = 'vgp-node'
    try {
      section.innerHTML = ft.render(text)
    } catch (e) {
      console.warn('[graph-portfolio] node ' + id + ' did not render:', e)
      section.textContent = text
    }
    scrubInto(section)
    return section
  }

  // The front page itself. Returns false when the plan places nothing (a plan in a graph
  // without "###" stories), so the caller draws the plain article instead.
  function renderFrontInto (body, graph, ft, opts, plan) {
    var f = placeFront(plan, readFront(graph, opts.registeredTypes))
    var storyCount = (f.lead ? 1 : 0) + f.follow.length + f.corner.stories.length + f.beside.length +
      (f.closing ? 1 : 0) + f.more.length
    f.columns.forEach(function (groups) { groups.forEach(function (g) { storyCount += g.stories.length }) })
    if (!storyCount) return false

    var mk = function (tag, cls, text) {
      var el = document.createElement(tag)
      if (cls) el.className = cls
      if (text != null) el.textContent = text
      return el
    }
    var httpUrl = function (u) { return /^https?:\/\//i.test(String(u || '')) && !isUnsafeUrl(u) }
    var text = function (md, id) {
      var el = markdownEl(md, ft, id)
      el.className = 'vgp-node vgf-text'
      return el
    }
    var story = function (st, cls, level) {
      var art = mk('article', 'vgf-story' + (cls ? ' ' + cls : ''))
      art.appendChild(mk(level || 'h3', 'vgf-h', st.title))
      if (st.body) art.appendChild(text(st.body, st.key))
      return art
    }
    // Panels get the full width of the page, so an html-node there starts taller.
    var wide = {}
    for (var k in opts) wide[k] = opts[k]
    wide.pageStart = 680
    var panel = function (node) {
      var el = nodeEl(node, graph, ft, wide)
      if (!el) return null
      var sec = mk('section', 'vgf-panel')
      if (node.label) sec.appendChild(mk('p', 'vgf-kicker', node.label))
      sec.appendChild(el)
      return sec
    }

    var root = mk('div', 'vgf')
    var md = (graph && graph.metadata) || {}

    // Masthead
    var head = mk('header', 'vgf-mast')
    if (f.masthead.left || f.masthead.right) {
      var strip = mk('div', 'vgf-strip vgf-kicker')
      strip.appendChild(mk('span', '', f.masthead.left))
      strip.appendChild(mk('span', '', f.masthead.right))
      head.appendChild(strip)
    }
    head.appendChild(mk('h1', 'vgf-title', f.masthead.title || md.title || opts.dialogTitle || ''))
    root.appendChild(head)
    if (httpUrl(f.masthead.image)) {
      var banner = mk('img', 'vgf-banner')
      banner.src = f.masthead.image
      banner.alt = ''
      root.appendChild(banner)
    }

    // Lead + editorial
    if (f.lead || f.editorial) {
      var top = mk('section', 'vgf-row' + (f.lead && f.editorial ? ' vgf-2-1' : ''))
      if (f.lead) {
        var leadEl = mk('article', 'vgf-lead')
        if (f.leadLabel) leadEl.appendChild(mk('p', 'vgf-kicker vgf-accent', f.leadLabel))
        leadEl.appendChild(mk('h2', 'vgf-h vgf-h-lead', f.lead.title))
        if (f.lead.body) leadEl.appendChild(text(f.lead.body, f.lead.key))
        f.follow.forEach(function (st) { leadEl.appendChild(story(st, 'vgf-large')) })
        top.appendChild(leadEl)
      }
      if (f.editorial) {
        var aside = mk('aside', 'vgf-editorial')
        if (f.editorialLabel) aside.appendChild(mk('p', 'vgf-kicker vgf-accent', f.editorialLabel))
        aside.appendChild(text(f.editorial, 'editorial'))
        top.appendChild(aside)
      }
      root.appendChild(top)
    }

    f.bands.forEach(function (node) {
      var el = panel(node)
      if (el) root.appendChild(el)
    })

    // Corner + the stories beside it
    if (f.corner.stories.length || f.beside.length) {
      var mid = mk('section', 'vgf-row' + (f.corner.stories.length && f.beside.length ? ' vgf-2-1' : ''))
      if (f.corner.stories.length) {
        var corner = mk('div', 'vgf-corner')
        corner.style.borderTopColor = f.corner.color
        corner.style.backgroundColor = f.corner.color + '1f'
        if (f.corner.label) {
          var cl = mk('p', 'vgf-kicker', f.corner.label)
          cl.style.color = f.corner.color
          corner.appendChild(cl)
        }
        var inner = mk('div', 'vgf-corner-in')
        if (httpUrl(f.corner.image)) {
          inner.className += ' vgf-corner-pic'
          var fig = mk('figure', 'vgf-fig')
          var pic = mk('img', '')
          pic.src = f.corner.image
          pic.alt = ''
          fig.appendChild(pic)
          if (f.corner.caption) fig.appendChild(mk('figcaption', '', f.corner.caption))
          inner.appendChild(fig)
        }
        var stack = mk('div', 'vgf-stack')
        f.corner.stories.forEach(function (st) {
          var art = story(st, 'vgf-thin')
          art.style.borderTopColor = f.corner.color
          stack.appendChild(art)
        })
        inner.appendChild(stack)
        corner.appendChild(inner)
        mid.appendChild(corner)
      }
      if (f.beside.length) {
        var side = mk('div', 'vgf-stack')
        f.beside.forEach(function (st) { side.appendChild(story(st)) })
        mid.appendChild(side)
      }
      root.appendChild(mid)
    }

    if (f.pull) {
      var quote = mk('blockquote', 'vgf-pull')
      quote.appendChild(mk('p', '', f.pull.text.replace(/\s+/g, ' ')))
      if (f.pull.cited) quote.appendChild(mk('cite', 'vgf-kicker', f.pull.cited))
      root.appendChild(quote)
    }

    if (f.columns.length) {
      var cols = mk('section', 'vgf-row vgf-cols')
      f.columns.forEach(function (groups) {
        var col = mk('div', 'vgf-stack')
        groups.forEach(function (g) {
          if (g.label) col.appendChild(mk('p', 'vgf-kicker vgf-accent vgf-under', g.label))
          if (g.dates.length) {
            var boxEl = mk('div', 'vgf-dates')
            if (g.datesTitle) boxEl.appendChild(mk('p', 'vgf-kicker', g.datesTitle))
            var dl = mk('dl', '')
            g.dates.forEach(function (it) {
              dl.appendChild(mk('dt', '', it[0]))
              dl.appendChild(mk('dd', '', it[1]))
            })
            boxEl.appendChild(dl)
            col.appendChild(boxEl)
          }
          g.stories.forEach(function (st) { col.appendChild(story(st)) })
        })
        cols.appendChild(col)
      })
      root.appendChild(cols)
    }

    if (f.more.length || f.texts.length) {
      if (f.moreLabel && f.more.length) root.appendChild(mk('p', 'vgf-kicker vgf-accent vgf-under', f.moreLabel))
      var more = mk('section', 'vgf-row vgf-cols')
      f.more.forEach(function (st) { more.appendChild(story(st)) })
      f.texts.forEach(function (t) { more.appendChild(text(t.body, t.key)) })
      root.appendChild(more)
    }

    f.panels.forEach(function (node) {
      var el = panel(node)
      if (el) root.appendChild(el)
    })

    if (f.closing) root.appendChild(story(f.closing, 'vgf-closing', 'h2'))

    body.appendChild(root)
    return true
  }

  // A diagram node is DRAWN with mermaid (served from our own origin, loaded only
  // when a graph actually has one). The source stays reachable in a <details>, and
  // it is also what the reader is left with if mermaid fails to load or the
  // diagram does not parse — a broken diagram must never swallow the content.
  function diagramEl (plan, opts) {
    var wrap = document.createElement('figure')
    wrap.className = 'vgp-diagram'
    var cap = document.createElement('figcaption')
    cap.textContent = plan.label ? opts.t.diagram + ' — ' + plan.label : opts.t.diagram
    wrap.appendChild(cap)
    var canvas = document.createElement('div')
    canvas.className = 'vgp-diagram-canvas'
    wrap.appendChild(canvas)
    var det = document.createElement('details')
    var sum = document.createElement('summary')
    sum.textContent = opts.t.diagramNote
    var pre = document.createElement('pre')
    pre.textContent = plan.text
    det.appendChild(sum)
    det.appendChild(pre)
    wrap.appendChild(det)

    diagramSeq += 1
    var id = 'vgp-mmd-' + diagramSeq
    ensureMermaid().then(function (m) {
      return m.render(id, plan.text)
    }).then(function (res) {
      canvas.innerHTML = (res && res.svg) || ''
      scrubInto(canvas, true)
    }).catch(function (err) {
      console.warn('[graph-portfolio] diagram did not render:', err && err.message ? err.message : err)
      wrap.setAttribute('data-fallback', '')
      canvas.parentNode.removeChild(canvas)
      det.setAttribute('open', '')
      // mermaid leaves its failed attempt in the document; clear it so a broken
      // diagram does not leave a stray error block on the host page.
      var orphan = document.getElementById(id)
      if (orphan && orphan.parentNode) orphan.parentNode.removeChild(orphan)
      var stray = document.querySelector('#d' + id)
      if (stray && stray.parentNode) stray.parentNode.removeChild(stray)
    })
    return wrap
  }

  // Built with DOM APIs: the src is set as a property after nodeRenderPlan has
  // already required http(s), so nothing from the graph is parsed as markup except
  // the note, which goes through the same renderer and scrub as page markdown.
  // preload="metadata" matters — a recording is tens of MB (a meeting video over
  // 100MB) and must not download just because the dialog opened. The same figure
  // serves an audio node (tag 'audio') and a realtime-video recording (tag 'video').
  // playsinline keeps an iPhone from forcing the video fullscreen on play.
  function mediaEl (plan, ft, tag) {
    var wrap = document.createElement('figure')
    wrap.className = tag === 'video' ? 'vgp-recording' : 'vgp-audio'
    if (plan.label) {
      var cap = document.createElement('figcaption')
      cap.textContent = plan.label
      wrap.appendChild(cap)
    }
    var player = document.createElement(tag)
    player.controls = true
    player.preload = 'metadata'
    if (tag === 'video') player.setAttribute('playsinline', '')
    player.addEventListener('error', function () {
      console.warn('[graph-portfolio] ' + tag + ' did not load: ' + plan.src)
    })
    player.src = plan.src
    wrap.appendChild(player)
    if (plan.text.trim()) {
      var note = document.createElement('div')
      note.className = 'vgp-media-note'
      try {
        note.innerHTML = ft.render(plan.text)
      } catch (e) {
        note.textContent = plan.text
      }
      scrubInto(note)
      wrap.appendChild(note)
    }
    return wrap
  }

  // The iframe is built here, never parsed from graph content (the scrub removes every
  // iframe in rendered markdown), and its src is assembled by youtubeEmbed from
  // checked ids only. No loading="lazy": the lazy heuristic never started the load
  // for an image this script appended (see thumbFor), and an iframe is the same risk.
  // referrerpolicy is explicit because YouTube refuses to play an embed that sends no
  // referrer, and a host page's own Referrer-Policy could otherwise strip it.
  // The description renders as normal content: unlike an audio node's file note,
  // it is what the author wrote about the video.
  function videoEl (plan, ft) {
    var wrap = document.createElement('figure')
    wrap.className = 'vgp-video'
    if (plan.label) {
      var cap = document.createElement('figcaption')
      cap.textContent = plan.label
      wrap.appendChild(cap)
    }
    var frame = document.createElement('div')
    frame.className = 'vgp-video-frame'
    var iframe = document.createElement('iframe')
    iframe.title = plan.label || 'YouTube'
    iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share')
    iframe.setAttribute('allowfullscreen', '')
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
    iframe.src = plan.src
    frame.appendChild(iframe)
    wrap.appendChild(frame)
    if (plan.text.trim()) {
      var about = document.createElement('div')
      about.className = 'vgp-video-about'
      try {
        about.innerHTML = ft.render(plan.text)
      } catch (e) {
        about.textContent = plan.text
      }
      scrubInto(about)
      wrap.appendChild(about)
    }
    return wrap
  }

  // An html-node in its own frame, the way the viewer shows one — locked down for a page
  // that is not ours, but with its scripts RUNNING (2026-10-30):
  //  - sandbox="allow-scripts" WITHOUT allow-same-origin. The frame gets an opaque origin
  //    of its own: its scripts run (slideshows, tabs, the 7 html-nodes that load marked +
  //    DOMPurify), but they cannot reach this page, its cookies, its localStorage (where
  //    World mode keeps a sign-in token) or its DOM. NEVER add allow-same-origin next to
  //    allow-scripts: together they let the frame lift its own sandbox. This is the same
  //    isolation <vegvisr-node> uses for registered renderers.
  //  - no allow-forms, no top navigation; links open a new tab (<base target=_blank> +
  //    allow-popups-to-escape-sandbox, so the opened site works normally).
  //  - the node's CSS stays inside the frame and cannot restyle the host page, and its
  //    @media queries answer to the dialog's width, as they would in a browser window.
  //  - this page can no longer read the frame, so the frame measures itself and reports
  //    its height by postMessage (heightReporter); the message is trusted only from this
  //    frame's own window, carrying this frame's nonce.
  var PRINT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>'
  var MAXIMIZE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
  var MINIMIZE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'

  function openFullPage (plan, css, t, opener) {
    var old = document.querySelector('.vgp-fullpage')
    if (old && old.parentNode) old.parentNode.removeChild(old)
    var strings = t || TEXT.en
    var title = plan.label || 'HTML'
    var overlay = document.createElement('div')
    overlay.className = 'vgp-fullpage'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', title)
    var bar = document.createElement('div')
    bar.className = 'vgp-fullpage-bar'
    var heading = document.createElement('span')
    heading.className = 'vgp-fullpage-title'
    heading.textContent = title
    bar.appendChild(heading)
    var actions = document.createElement('div')
    actions.className = 'vgp-fullpage-actions'
    var fpNonce = 'vgpfp' + Math.random().toString(36).slice(2) + Date.now().toString(36)
    var printBtn = document.createElement('button')
    printBtn.type = 'button'
    printBtn.className = 'vgp-fullpage-btn vgp-fullpage-print'
    printBtn.title = strings.print || 'Print'
    printBtn.setAttribute('aria-label', strings.print || 'Print')
    printBtn.innerHTML = PRINT_SVG + '<span>' + (strings.print || 'Print') + '</span>'
    var closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'vgp-fullpage-btn vgp-fullpage-close'
    closeBtn.title = strings.exitFullView || 'Exit full view'
    closeBtn.setAttribute('aria-label', strings.exitFullView || 'Exit full view')
    closeBtn.innerHTML = MINIMIZE_SVG + '<span>' + (strings.exitFullView || 'Exit full view') + '</span>'
    actions.appendChild(printBtn)
    actions.appendChild(closeBtn)
    bar.appendChild(actions)
    overlay.appendChild(bar)
    var frame = document.createElement('iframe')
    frame.title = title
    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals')
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
    frame.srcdoc = pageSource(plan.text, css, fpNonce, true)
    overlay.appendChild(frame)
    printBtn.addEventListener('click', function () {
      if (frame.contentWindow) frame.contentWindow.postMessage({ vgpFrame: 'print', nonce: fpNonce }, '*')
    })
    function close () {
      document.removeEventListener('keydown', onKey, true)
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
      if (opener && typeof opener.focus === 'function') opener.focus()
    }
    function onKey (e) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        close()
      }
    }
    closeBtn.addEventListener('click', close)
    document.addEventListener('keydown', onKey, true)
    document.body.appendChild(overlay)
    closeBtn.focus()
  }

  function pageEl (plan, css, startHeight, t) {
    var strings = t || TEXT.en
    var wrap = document.createElement('div')
    wrap.className = 'vgp-page'
    var nonce = 'vgp' + Math.random().toString(36).slice(2) + Date.now().toString(36)
    var bar = document.createElement('div')
    bar.className = 'vgp-page-bar'
    if (plan.label) {
      var titleEl = document.createElement('span')
      titleEl.className = 'vgp-page-title'
      titleEl.textContent = plan.label
      bar.appendChild(titleEl)
    }
    var actions = document.createElement('div')
    actions.className = 'vgp-page-actions'
    var printBtn = document.createElement('button')
    printBtn.type = 'button'
    printBtn.className = 'vgp-page-btn vgp-page-print'
    printBtn.title = strings.print || 'Print'
    printBtn.setAttribute('aria-label', (strings.print || 'Print') + (plan.label ? ' ' + plan.label : ''))
    printBtn.innerHTML = PRINT_SVG
    var fullBtn = document.createElement('button')
    fullBtn.type = 'button'
    fullBtn.className = 'vgp-page-btn vgp-page-fullview'
    fullBtn.title = strings.fullView || 'Full-page view'
    fullBtn.setAttribute('aria-label', (strings.fullView || 'Full-page view') + (plan.label ? ' ' + plan.label : ''))
    fullBtn.innerHTML = MAXIMIZE_SVG
    actions.appendChild(printBtn)
    actions.appendChild(fullBtn)
    bar.appendChild(actions)
    wrap.appendChild(bar)
    var frame = document.createElement('iframe')
    frame.title = plan.label || 'HTML'
    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals')
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
    frame.srcdoc = pageSource(plan.text, css, nonce, false)
    printBtn.addEventListener('click', function () {
      if (frame.contentWindow) frame.contentWindow.postMessage({ vgpFrame: 'print', nonce: nonce }, '*')
    })
    fullBtn.addEventListener('click', function () {
      openFullPage(plan, css, strings, fullBtn)
    })
    // A page laid out to FILL its frame (html,body{height:100%}) reports the frame's own
    // height back, so it never grows past where it starts. The front page gives such a
    // page room with a taller start; a page with a height of its own still shrinks to it.
    var start = startHeight > 0 ? startHeight : 320
    var state = { height: start, lastGrowth: -1, rounds: 0, stopped: false }
    if (start !== 320) frame.style.height = start + 'px'
    var onMessage = function (e) {
      if (!frame.isConnected) { window.removeEventListener('message', onMessage); return }
      if (e.source !== frame.contentWindow) return
      var d = e.data || {}
      if (d.vgpFrame !== 'height' || d.nonce !== nonce) return
      var next = nextFrameHeight(state, d.height)
      if (next === state.height) return
      var scroller = frame.closest('.vgp-dlg-body')
      var keep = scroller ? scroller.scrollTop : 0
      state.height = next
      frame.style.height = next + 'px'
      if (scroller) scroller.scrollTop = keep
    }
    window.addEventListener('message', onMessage)
    // A new width (a phone turned, a window resized) reflows the page, so the settling
    // starts over. Height changes are this code's own doing and are ignored.
    var lastWidth = -1
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function (entries) {
        var w = Math.round(entries[0].contentRect.width)
        if (w !== lastWidth) {
          lastWidth = w
          state.lastGrowth = -1
          state.rounds = 0
          state.stopped = false
        }
      }).observe(frame)
    }
    wrap.appendChild(frame)
    return wrap
  }

  // The frame's next height from one reported content height — pure, so it is tested.
  // vh units are measured against the frame itself, so a page with a 60vh hero grows a
  // little every time the frame does, by a shrinking amount, and settles. A body with
  // min-height:100vh plus a margin never settles: it outgrows the frame by the same
  // margin every round. A repeated growth is recognised as that case and the last height
  // before it is kept (everything real fits, only that empty margin stays cut); a
  // repeated growth of 1-2px is the tail of settling and is taken. After 40 growth rounds
  // without a width change, the frame stops following. A smaller height is always taken:
  // the content got shorter (a slide changed, a wider frame reflowed it).
  function nextFrameHeight (state, reported) {
    var h = Math.ceil(Number(reported))
    if (!isFinite(h)) return state.height
    h = Math.min(Math.max(h, 40), 20000)
    if (h < state.height) {
      state.lastGrowth = -1
      return h
    }
    if (h === state.height || state.stopped || state.rounds >= 40) return state.height
    var growth = h - state.height
    if (growth === state.lastGrowth) {
      state.stopped = true
      return growth > 2 ? state.height : h
    }
    state.lastGrowth = growth
    state.rounds += 1
    return h
  }

  // Runs inside the frame, after the node's own scripts. Measures the content, not the
  // frame: documentElement.scrollHeight is never less than the frame, so it only says
  // something when the content overflows; otherwise the body's bottom edge (plus its
  // margin) is the height. Reports on every size change, on load and when fonts land.
  // Nothing is reported while the frame itself has no height yet (its place in the dialog
  // is not laid out): a page that fills its frame (html,body{height:100%}) measured only
  // its own padding then, and the frame collapsed to the 40px floor for good — seen
  // 2026-11-13 with the World Pulse map on the front page.
  function heightReporter (nonce) {
    return '(function(){var n=' + JSON.stringify(nonce) + ',last=-1;' +
      'function measure(){var de=document.documentElement,b=document.body;if(!b||!window.innerHeight)return 0;' +
      'var r=b.getBoundingClientRect(),mb=parseFloat(getComputedStyle(b).marginBottom)||0;' +
      'var bottom=Math.ceil(r.bottom+(window.scrollY||0)+mb);' +
      'return de.scrollHeight>de.clientHeight+1?Math.max(de.scrollHeight,bottom):bottom}' +
      'function send(){var h=measure();if(h&&h!==last){last=h;parent.postMessage({vgpFrame:"height",nonce:n,height:h},"*")}}' +
      'if(typeof ResizeObserver==="function"){var ro=new ResizeObserver(send);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}' +
      'addEventListener("load",send);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(send);' +
      'setTimeout(send,50);setTimeout(send,600)})();'
  }

  // The node's document, prepared for its frame: plugin elements, meta refresh and <base>
  // removed, javascript:/data:text/html urls stripped, the css-nodes added, links pointed
  // at a new tab, and the height reporter added last. The node's own scripts and event
  // handlers stay: the sandbox above is what keeps them away from this page.
  function printBridge (nonce) {
    return '(function(){var n=' + JSON.stringify(nonce) + ';window.addEventListener("message",function(e){var d=e&&e.data;if(d&&d.vgpFrame==="print"&&d.nonce===n){window.focus();window.print()}})})();'
  }

  function pageSource (html, css, nonce, fullPage) {
    var doc = new DOMParser().parseFromString(String(html), 'text/html')
    ;['object', 'embed', 'base', 'meta[http-equiv]'].forEach(function (sel) {
      Array.prototype.forEach.call(doc.querySelectorAll(sel), function (el) { el.parentNode.removeChild(el) })
    })
    Array.prototype.forEach.call(doc.querySelectorAll('*'), function (el) {
      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase()
        if (['href', 'src', 'xlink:href', 'action', 'formaction'].indexOf(name) !== -1 && isUnsafeUrl(attr.value)) {
          el.removeAttribute(attr.name)
        }
      })
    })
    ;(css || []).forEach(function (text) {
      var style = doc.createElement('style')
      style.textContent = text
      doc.head.appendChild(style)
    })
    var base = doc.createElement('base')
    base.setAttribute('target', '_blank')
    doc.head.insertBefore(base, doc.head.firstChild)
    // In inline mode the frame is sized to its content so its own scrollbar is hidden;
    // in full-page overlay mode the frame fills the viewport and scrolls natively.
    if (!fullPage) {
      var fit = doc.createElement('style')
      fit.textContent = 'html{overflow-y:hidden}'
      doc.head.appendChild(fit)
    }
    if (nonce) {
      var reporter = doc.createElement('script')
      reporter.textContent = (fullPage ? '' : heightReporter(nonce)) + printBridge(nonce)
      doc.body.appendChild(reporter)
    }
    return '<!DOCTYPE html>' + doc.documentElement.outerHTML
  }

  function mount (root) {
    var lang = (root.getAttribute('data-lang') || 'no').trim().toLowerCase() === 'en' ? 'en' : 'no'
    var t = TEXT[lang]
    var world = (root.getAttribute('data-world') || '').trim().toLowerCase()
    if (world) {
      var tw = {}
      for (var tk in t) tw[tk] = t[tk]
      tw.empty = t.emptyWorld
      t = tw
    }
    var headers = world ? tokenHeaders(root.getAttribute('data-token-from')) : {}
    var endpoint = (root.getAttribute('data-endpoint') ||
      (world ? 'https://knowledge.vegvisr.org/getknowgraphs?world=' + encodeURIComponent(world) : ENDPOINT)).trim()
    var viewer = (root.getAttribute('data-viewer') || VIEWER).trim()
    var target = (root.getAttribute('data-target') || '_blank').trim()
    var limit = parseInt(root.getAttribute('data-limit') || '0', 10)
    if (isNaN(limit) || limit < 0) limit = 0
    var sort = (root.getAttribute('data-sort') || 'updated').trim()
    var areas = parseAreas(root.getAttribute('data-vegvisr-portfolio') || root.getAttribute('data-meta-areas') || '')
    var graphId = root.getAttribute('data-portfolio-graph')
    var sections = root.getAttribute('data-display') === 'sections'
    var matchAll = root.getAttribute('data-match') === 'all'
    var filterMode = (root.getAttribute('data-filters') || 'auto').trim().toLowerCase()
    var searchOn = (root.getAttribute('data-search') || 'off').trim().toLowerCase() === 'on'
    var badgesRaw = (root.getAttribute('data-badges') || '3').trim().toLowerCase()
    var badges = badgesRaw === 'all' ? -1 : parseInt(badgesRaw, 10)
    if (isNaN(badges) || badges < 0) badges = badgesRaw === 'all' ? -1 : 3
    var catsRaw = (root.getAttribute('data-categories') || '0').trim().toLowerCase()
    var categories = catsRaw === 'all' ? -1 : parseInt(catsRaw, 10)
    if (isNaN(categories) || categories < 0) categories = catsRaw === 'all' ? -1 : 0
    var include = (root.getAttribute('data-include') || (world ? 'all' : 'published')).trim().toLowerCase()
    var open = (root.getAttribute('data-open') || 'modal').trim().toLowerCase()
    if (open !== 'page' && open !== 'self') open = 'modal'
    var shareUrl = (root.getAttribute('data-share-url') || '').trim()
    var defaultHidden = (root.getAttribute('data-default-hidden') || 'off').trim().toLowerCase() === 'on'
    var hiddenIds = parseHiddenIds(root.getAttribute('data-hidden') || '')
    var shownIds = parseHiddenIds(root.getAttribute('data-shown') || '')
    function isCardHidden (id) {
      return defaultHidden ? shownIds.indexOf(id) === -1 : hiddenIds.indexOf(id) !== -1
    }
    var admin = superadminAuth()
    var adminErrEl = null
    var toggleBusy = false
    function showAdminError (msg) {
      if (!adminErrEl) {
        adminErrEl = document.createElement('div')
        adminErrEl.className = 'vgp-admin-err'
        adminErrEl.setAttribute('role', 'alert')
        root.insertBefore(adminErrEl, root.firstChild)
      }
      adminErrEl.textContent = t.toggleError + ' ' + msg
    }
    function clearAdminError () {
      if (adminErrEl && adminErrEl.parentNode) adminErrEl.parentNode.removeChild(adminErrEl)
      adminErrEl = null
    }
    function applyEyeUi (ui, nowHidden) {
      if (nowHidden) {
        ui.wrap.classList.add('vgp-is-hidden')
        ui.pill.removeAttribute('hidden')
      } else {
        ui.wrap.classList.remove('vgp-is-hidden')
        ui.pill.setAttribute('hidden', '')
      }
      var lbl = nowHidden ? t.showCard : t.hideCard
      ui.btn.setAttribute('aria-pressed', nowHidden ? 'true' : 'false')
      ui.btn.setAttribute('aria-label', lbl)
      ui.btn.title = lbl
      ui.btn.textContent = ''
      ui.btn.appendChild(eyeSvg(nowHidden))
    }
    var onToggleHidden = admin ? function (cardId, ui) {
      if (toggleBusy) return
      var currentAdmin = superadminAuth()
      if (!currentAdmin) return
      toggleBusy = true
      ui.btn.disabled = true
      clearAdminError()
      var optName = defaultHidden ? 'shown' : 'hidden'
      var nextIds = toggleHiddenId(defaultHidden ? shownIds : hiddenIds, cardId)
      var nextValue = nextIds.join(',')
      var allGrids = document.querySelectorAll('[data-vegvisr-portfolio]')
      var idx = Array.prototype.indexOf.call(allGrids, root) + 1
      var payload = {
        host: window.location.hostname,
        component: 'graph-portfolio',
        option: optName,
        value: nextValue,
      }
      if (allGrids.length > 1 && idx > 0) payload.instance = idx
      fetch(OPTION_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Token': currentAdmin.token,
        },
        body: JSON.stringify(payload),
      }).then(function (r) {
        return r.json().catch(function () { return {} }).then(function (data) {
          if (!r.ok || data.success === false) {
            throw new Error(data.error || ('HTTP ' + r.status))
          }
          return data
        })
      }).then(function () {
        if (defaultHidden) {
          shownIds = nextIds
          root.setAttribute('data-shown', nextValue)
        } else {
          hiddenIds = nextIds
          root.setAttribute('data-hidden', nextValue)
        }
        applyEyeUi(ui, isCardHidden(cardId))
        log(optName + ' updated on ' + payload.host + ': ' + (nextValue || '(none)'))
      }).catch(function (err) {
        console.error('[graph-portfolio] toggle hidden failed:', err)
        showAdminError(err && err.message ? err.message : String(err))
      }).then(function () {
        toggleBusy = false
        ui.btn.disabled = false
      })
    } : null
    var opts = {
      lang: lang, t: t, viewer: viewer, target: target, limit: limit, descMax: DESC_MAX,
      open: open, shareUrl: shareUrl, headers: headers, world: world, badges: badges, categories: categories,
      isHidden: admin ? isCardHidden : null,
      onToggleHidden: onToggleHidden,
    }

    injectStyle()
    root.classList.add('vgp')
    root.textContent = ''

    var heading = (root.getAttribute('data-title') || '').trim()
    if (heading) {
      var h = document.createElement('h2')
      h.className = 'vgp-title'
      h.textContent = heading
      root.appendChild(h)
    }

    var host = document.createElement('div')
    var loading = document.createElement('div')
    loading.className = 'vgp-msg'
    loading.textContent = t.loading
    host.appendChild(loading)

    if (sections && graphId) {
      root.appendChild(host)
      fetch(GRAPH_ENDPOINT + encodeURIComponent(graphId), { headers: { accept: 'application/json' }, cache: 'no-store' })
        .then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status)
          return response.json()
        }).then(function (graph) {
          var tags = graphAreas(graph).map(function (area) { return area.toUpperCase() })
          if (!visibleRows([graph], include).length || !areas.every(function (area) { return tags.indexOf(area.toUpperCase()) !== -1 })) {
            host.textContent = ''
            message(host, t.empty)
            return
          }
          return ensureFulltext().then(function (ft) {
            host.textContent = ''
            host.className = 'vgp-sections'
            visibleNodes(graph).forEach(function (node) {
              if (node.type !== 'fulltext') return
              var section = document.createElement('section')
              section.setAttribute('data-node-id', node.id)
              var label = String(node.label || '').replace(/^#+\s*/, '')
              section.setAttribute('aria-label', label)
              // Node info usually opens with its own heading; adding the label as one prints
              // the title twice (the rule in this file's header). Only a heading-less node gets one.
              if (!/^\s*#{1,6}\s/.test(String(node.info || ''))) {
                var heading = document.createElement('h2')
                heading.textContent = label
                section.appendChild(heading)
              }
              var content = document.createElement('div')
              renderGraphInto(content, { nodes: [node], edges: [] }, ft, Object.assign({}, opts, { dialogTitle: label }))
              section.appendChild(content)
              host.appendChild(section)
            })
            if (!host.children.length) message(host, t.emptyGraph)
          })
        }).catch(function (error) {
          console.error('[graph-portfolio] section load failed:', error)
          host.textContent = ''
          message(host, t.error, true)
        })
      return
    }

    // One request per area (server-side filter), or a single unfiltered sweep.
    // World mode: one listing, narrowed by area in the browser.
    var jobs = world ? [fetchArea(endpoint, '', function (r) { return r.filter(function (row) { return inAreas(row, areas) }) }, headers)] : graphId ? [fetch(GRAPH_ENDPOINT + encodeURIComponent(graphId), { headers: { accept: 'application/json' } }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return response.json()
    }).then(function (graph) {
      return [{ id: graphId, metadata: graph.metadata, nodeCount: (graph.nodes || []).length }]
    })] : areas.length
      ? areas.map(function (a) { return fetchArea(endpoint, a) })
      : [fetchArea(endpoint, '')]

    Promise.all(jobs).then(function (lists) {
      var fetched = mergeById(lists)
      if (matchAll) fetched = fetched.filter(function (row) {
        var tags = graphAreas(row).map(function (area) { return area.toUpperCase() })
        return areas.every(function (area) { return tags.indexOf(area.toUpperCase()) !== -1 })
      })
      var rows = sortRows(visibleRows(fetched, include), sort)
      if (!admin) {
        if (defaultHidden) rows = filterAllowedRows(rows, shownIds)
        else if (hiddenIds.length) rows = excludeHiddenRows(rows, hiddenIds)
      }
      // Concatenated, not a %s format string: the message is read back through
      // consoles that print the arguments after the template instead of into it.
      log('showing ' + rows.length + ' of ' + fetched.length + ' fetched row(s) (include=' +
        include + ') from ' + (areas.length ? areas.join(' + ') : 'every area'))
      if (!rows.length && fetched.length) {
        console.warn('[graph-portfolio] the API returned ' + fetched.length +
          ' row(s) but none are published, so the grid is empty. Publish the graphs, or set data-include="public" to show drafts too.')
      }
      var showChips = filterMode === 'on' || (filterMode !== 'off' && areas.length > 1)
      // What the grid shows is the picked chip's rows narrowed by the search words.
      var picked = rows
      var query = ''
      var draw = function () {
        renderGrid(host, limitRows(searchRows(picked, query), limit), opts, root, query.trim() ? t.noMatch : '')
      }
      if (showChips) root.appendChild(buildChips(root, host, rows, areas, opts, function (chipRows) { picked = chipRows; draw() }))
      if (searchOn && rows.length) {
        var field = document.createElement('input')
        field.type = 'search'
        field.className = 'vgp-search'
        field.placeholder = t.search
        field.setAttribute('aria-label', t.search)
        field.setAttribute('autocomplete', 'off')
        field.addEventListener('input', function () { query = field.value; draw() })
        root.appendChild(field)
      }
      root.appendChild(host)
      draw()
      openDeepLink(rows, opts, root)
    }).catch(function (err) {
      console.error('[graph-portfolio] load failed:', err)
      root.appendChild(host)
      host.textContent = ''
      message(host, t.error, true)
    })
  }

  var deepLinkDone = false // several grids on one page open a shared article once

  // A page opened from a shared link (?vgp=<id>) opens that article. Only a row this
  // grid already holds qualifies — published and in its areas — so editing the id in a
  // link cannot open a draft or someone else's graph. rows is the full set, not the
  // data-limit slice: a card cut off the visible grid is still a real article here.
  function openDeepLink (rows, opts, root) {
    if (deepLinkDone || opts.open !== 'modal') return
    var want = deepLinkId(window.location.href)
    if (!want) return
    var row = null
    for (var i = 0; i < rows.length; i++) if (rows[i].id === want) { row = rows[i]; break }
    if (!row) {
      log('shared link names ' + want + ', which is not a published graph in this grid')
      return
    }
    deepLinkDone = true
    // Drop the parameter from the address first, so closing the article (or reloading
    // after closing it) shows the grid instead of reopening the article.
    try {
      window.history.replaceState(window.history.state, '', withoutDeepLink(window.location.href))
    } catch (e) { /* a sandboxed frame may refuse; the dialog still opens */ }
    log('opening shared article ' + want)
    openDialog(cardData(row, opts), opts)
    // Focus returns to the article's card on close, as if it had been clicked.
    var cards = root.querySelectorAll('[data-graph-id]')
    for (var j = 0; j < cards.length; j++) {
      if (cards[j].getAttribute('data-graph-id') === want) { dialog.opener = cards[j]; break }
    }
  }

  function mountAll () {
    var nodes = document.querySelectorAll('[data-vegvisr-portfolio]')
    if (!nodes.length) {
      console.warn('[graph-portfolio] loaded but found no [data-vegvisr-portfolio] element to mount on.')
      return
    }
    log('mounting', nodes.length, 'portfolio grid(s)')
    Array.prototype.forEach.call(nodes, function (n) {
      n.__vgpToken = worldToken(n)
      n.__vgpAdmin = !!(superadminAuth())
      mount(n)
    })
  }

  // The token a World-mode grid would send right now ('' when none, or not World mode).
  function worldToken (n) {
    if (!(n.getAttribute('data-world') || '').trim()) return ''
    return tokenHeaders(n.getAttribute('data-token-from'))['X-API-Token'] || ''
  }

  // A World-mode grid reads its token once, when it mounts, and any grid checks Superadmin
  // once when it mounts. <vegvisr-auth> signs the visitor in AFTER that (magic link, or its
  // own session check) and announces it with 'vegvisr-auth-changed'; remount any grid whose
  // World token OR Superadmin status actually changed so eye toggles appear immediately.
  function remountOnAuthChange () {
    var nodes = document.querySelectorAll('[data-vegvisr-portfolio]')
    var isAdmin = !!(superadminAuth())
    Array.prototype.forEach.call(nodes, function (n) {
      var tok = worldToken(n)
      // Not mounted yet (the event can fire before DOMContentLoaded): mountAll reads it.
      if (n.__vgpToken === undefined) return
      if (tok === n.__vgpToken && isAdmin === n.__vgpAdmin) return
      n.__vgpToken = tok
      n.__vgpAdmin = isAdmin
      log('sign-in changed, reloading the portfolio grid')
      mount(n)
    })
  }
  window.addEventListener('vegvisr-auth-changed', remountOnAuthChange)
  // Another tab signing in or out writes the same localStorage key.
  window.addEventListener('storage', remountOnAuthChange)

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountAll)
  } else {
    mountAll()
  }
})();
