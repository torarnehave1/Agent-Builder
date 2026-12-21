/**
 * Tool definitions for the Vegvisr Agent
 *
 * Pure data — tool schemas that tell Claude what tools are available
 * and how to call them. No runtime logic here.
 */

const TOOL_DEFINITIONS = [
  {
    name: 'create_graph',
    description: 'Create a new knowledge graph with metadata. The SERVER assigns the graph ID and returns it as `graphId` (also stated in the result message) — you do not choose it, and any ID you pass is ignored. Use exactly the returned graphId for every create_node / add_edge / create_html_node on the new graph, which means waiting for this result: do not issue those calls in the same turn as create_graph.',
    input_schema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Human-readable title for the graph'
        },
        description: {
          type: 'string',
          description: 'Detailed description of what this graph contains'
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags for categorization and discovery'
        },
        category: {
          type: 'string',
          description: 'Hashtag categories for the graph, e.g. "#Health #Neuroscience #Biology". Use 3-5 relevant hashtags separated by spaces.'
        },
        world: {
          type: 'string',
          description: "Store the graph in a World's OWN storage instead of the platform's, e.g. \"sodesign.no\" for Stine Oksvold Design. Only that World's founder or a Superadmin may; the server checks. Omit to store on the platform as usual. Pass it only when the user asks for the graph to live in their World/domain.",
        },
        metaArea: {
          type: 'string',
          description: 'A single community-relevant meta area tag in ALL CAPS, e.g. "NEUROSCIENCE", "AI TECHNOLOGY", "NORSE MYTHOLOGY". Should be a proper noun or well-known field of study.'
        }
      },
      required: ['title']
    }
  },
  {
    name: 'create_node',
    description: 'Add any type of node to a knowledge graph. Use this for fulltext (markdown), markdown-image, link, video, audio, or css-node types. For html-node pages, use create_html_from_template instead. The graph must already exist (use create_graph first). For image nodes, use nodeType "markdown-image", put the alt text in content, and set path to the HTTPS image URL. Call get_node_types_reference first if creating non-fulltext node types.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The ID of the graph to add this node to'
        },
        nodeId: {
          type: 'string',
          description: 'Unique node ID (lowercase-kebab-case, e.g., "node-intro")'
        },
        label: {
          type: 'string',
          description: 'Display title for this node'
        },
        nodeType: {
          type: 'string',
          description: 'Node type — the exact string selects the renderer. Common: fulltext, markdown-image (prefer for normal images), html-node (not "html"), css-node, mermaid-diagram, youtube-video, cloudflare-video, chart, worknote, map, data-node, agent-contract. Data types registered in graph_system_registry (e.g. work-context) are accepted too; an unknown type is refused with the full list. Call get_node_types_reference for data format details.'
        },
        content: {
          type: 'string',
          description: 'Node content (stored in info field). Format depends on nodeType. For markdown-image this is the alt text/description. For fulltext this is markdown.'
        },
        path: {
          type: 'string',
          description: 'File/media URL. Required for markdown-image, link, video, and audio node types. For markdown-image use a full HTTPS image URL.'
        },
        color: {
          type: 'string',
          description: 'Node color as hex (e.g., "#7c3aed"). Optional.'
        },
        metadata: {
          type: 'object',
          description: 'Optional metadata object. For css-node: use { "appliesTo": ["html-node-id"], "priority": 10 } to link CSS to an HTML node.',
          properties: {
            appliesTo: {
              type: 'array',
              items: { type: 'string' },
              description: 'Array of node IDs this css-node applies to'
            },
            priority: {
              type: 'number',
              description: 'CSS priority (lower = higher priority). Default: 999'
            }
          }
        },
        references: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional bibliography/source URLs'
        }
      },
      required: ['graphId', 'nodeId', 'label', 'nodeType', 'content']
    }
  },
  {
    name: 'create_html_node',
    description: 'Create a custom HTML app/page as a node in a knowledge graph. Use this when the user wants a custom app that does NOT fit the 4 predefined templates (landing-page, editable-page, theme-builder, agent-chat). Generate a complete, standalone HTML document with inline CSS and JavaScript. The HTML is stored as an html-node and viewable at vegvisr.org/gnew-viewer?graphId=GRAPH_ID. Examples: portfolio gallery, dashboard, interactive tool, quiz, calculator, custom form.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'Graph ID (UUID). Create the graph first with create_graph.'
        },
        nodeId: {
          type: 'string',
          description: 'Unique node ID (kebab-case, e.g. "node-portfolio-app")'
        },
        label: {
          type: 'string',
          description: 'Display title for this app/page'
        },
        htmlContent: {
          type: 'string',
          description: 'Complete HTML document. Must be standalone — include all CSS inline in <style> and all JS inline in <script>. Use the KG API (knowledge.vegvisr.org) to fetch data at runtime if needed (e.g. album images, graph nodes).'
        },
        references: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional source URLs'
        }
      },
      required: ['graphId', 'nodeId', 'label', 'htmlContent']
    }
  },
  {
    name: 'add_edge',
    description: 'Connect two nodes in a knowledge graph with a directed edge. Both nodes must already exist in the graph. If the edge already exists and you pass a different label, the label is updated — this is also how you fix an edge that was saved without one.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The ID of the graph containing both nodes'
        },
        sourceId: {
          type: 'string',
          description: 'The ID of the source node (edge starts here)'
        },
        targetId: {
          type: 'string',
          description: 'The ID of the target node (edge points here)'
        },
        label: {
          type: 'string',
          description: 'Optional label for the edge relationship'
        }
      },
      required: ['graphId', 'sourceId', 'targetId']
    }
  },
  {
    name: 'remove_edge',
    description: 'Delete an edge from a knowledge graph. Address it EITHER by edgeId OR by sourceId+targetId. Removing by edgeId deletes every edge carrying that id — that is how you clear edges corrupted by an older bug, which all share the id "undefined_undefined" within a graph and have no endpoints left to name them by. Use this to clean up dead or wrong connections; the nodes themselves are untouched.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The ID of the graph containing the edge'
        },
        edgeId: {
          type: 'string',
          description: 'The edge id to remove (removes ALL edges with this id). Use this OR sourceId+targetId.'
        },
        sourceId: {
          type: 'string',
          description: 'Source node ID of the edge to remove (use together with targetId)'
        },
        targetId: {
          type: 'string',
          description: 'Target node ID of the edge to remove (use together with sourceId)'
        }
      },
      required: ['graphId']
    }
  },
  {
    name: 'get_contract',
    description: 'Retrieve a contract that specifies how to generate content. The contract contains node type descriptions, templates, CSS design tokens, feature flags, validation rules, and guidelines. Always fetch the contract BEFORE generating content.',
    input_schema: {
      type: 'object',
      properties: {
        contractId: {
          type: 'string',
          description: 'Contract ID to fetch (e.g., "contract_dark_glass", "contract_open")'
        },
        templateName: {
          type: 'string',
          description: 'Or fetch by name (e.g., "Dark Glass Design System", "Open Knowledge Graph")'
        }
      }
    }
  },
  {
    name: 'create_html_from_template',
    description: 'Create an HTML app from a template. Available templates: "landing-page" (single-page landing with sticky nav, renders all graph nodes as scrollable sections — best for marketing/showcase pages), "editable-page" (full page with navigation, markdown rendering, edit mode — best for content/docs), "theme-builder" (CSS variable editor for design tokens), "agent-chat" (conversational AI chat interface). The worker creates the html-node and content nodes. For editable-page, nodes whose label starts with # are discovered by the page. For landing-page, all nodes render as sections automatically.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'MUST be a UUID (e.g. "550e8400-e29b-41d4-a716-446655440000"). Generate a random UUID — NEVER use human-readable names.'
        },
        templateId: {
          type: 'string',
          enum: ['landing-page', 'editable-page', 'theme-builder', 'agent-chat'],
          description: 'Which HTML app template to use. "landing-page" for marketing/showcase pages, "editable-page" for content/docs (default), "theme-builder" for CSS editing, "agent-chat" for AI chat.'
        },
        title: {
          type: 'string',
          description: 'Page title'
        },
        description: {
          type: 'string',
          description: 'Page description/subtitle'
        },
        headerImage: {
          type: 'string',
          description: 'URL for the header image. Creates a markdown-image node in the graph that the template discovers dynamically. Use Unsplash URLs like https://images.unsplash.com/photo-ID?w=1200&h=400&fit=crop'
        },
        footerText: {
          type: 'string',
          description: 'Footer text'
        },
        defaultTheme: {
          type: 'string',
          description: 'Default theme ID or label to auto-apply (e.g. "warm-cream", "Dark Glass"). When set, the theme picker is hidden for non-Superadmin users and this theme loads automatically.'
        },
        sections: {
          type: 'array',
          description: 'Content sections to create as fulltext nodes. Each section becomes a navigable node in the page. Use 3-6 sections.',
          items: {
            type: 'object',
            properties: {
              title: {
                type: 'string',
                description: 'Section title (will be prefixed with # automatically)'
              },
              content: {
                type: 'string',
                description: 'Section content in Markdown format. Include headings, paragraphs, lists, etc.'
              }
            },
            required: ['title', 'content']
          }
        }
      },
      required: ['graphId', 'title', 'sections']
    }
  },
  {
    name: 'read_graph',
    description: 'Read graph STRUCTURE: metadata, node list (id, label, type, truncated info preview), and edges. Use this to see what a graph contains. Content nodes (fulltext, info) show up to 2000 chars; HTML/CSS nodes show 200 chars. If info_truncated=true, use read_node or read_graph_content to get the full text.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID to read'
        }
      },
      required: ['graphId']
    }
  },
  {
    name: 'read_graph_content',
    description: 'Read FULL CONTENT of all nodes in a graph — no truncation. Use this when you need to analyze, compare, or work with the actual text content. Optionally filter by node type. WARNING: can return large results for graphs with many nodes.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID to read'
        },
        nodeTypes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional: only return nodes of these types (e.g. ["fulltext", "info"]). Omit to get all nodes.'
        }
      },
      required: ['graphId']
    }
  },
  {
    name: 'read_node',
    description: 'Read a single node with FULL content (not truncated). Use after read_graph to get the complete info field of a specific node.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID containing the node'
        },
        nodeId: {
          type: 'string',
          description: 'The node ID to read in full'
        }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'patch_node',
    description: 'Update specific fields on an existing node. Only the provided fields are changed; others are preserved. Use read_graph or read_node first to see current values. Use this to modify an existing fulltext node, including inserting inline Header, Leftside, or Rightside image markdown into the info field.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID containing the node'
        },
        nodeId: {
          type: 'string',
          description: 'The node ID to update'
        },
        fields: {
          type: 'object',
          description: 'Fields to update. Valid keys: info (content), label, path, color, type, metadata, bibl, visible, position, imageWidth, imageHeight.',
          properties: {
            info: { type: 'string', description: 'Node content (markdown, HTML, CSS, etc.)' },
            label: { type: 'string', description: 'Display title' },
            path: { type: 'string', description: 'File/media URL' },
            color: { type: 'string', description: 'Node color hex' },
            type: { type: 'string', description: 'Node type' },
            visible: { type: 'boolean', description: 'Show/hide node' }
          }
        }
      },
      required: ['graphId', 'nodeId', 'fields']
    }
  },
  {
    name: 'create_subdomain',
    description: "Create a new subdomain (CNAME + worker route -> brand-worker) so an html-node page can be published to it, e.g. fonemer.vegvisr.org. Wraps api-worker's /create-custom-domain. Zone is auto-resolved for norsegong.com, xyzvibe.com, vegvisr.org and slowyou.training. For a registered World domain (e.g. nibi.no) the tool attaches the subdomain to that World's own brand proxy (the worker already serving me.<domain> — no new proxy is created) with the World's stored Cloudflare token — NO zone_id is needed, never ask the user for one. If the stored World token is refused (401/403), the tool retries with the platform token inside the same account and reports credential_source; a refusal is never a missing proxy, so do not run deploy_world_proxy on a refusal. A central World whose zone is not in the platform account is refused with the reason. Pass zone_id only for a root domain that is neither in that list nor a registered World. Protected subdomains (api, www, admin, knowledge, auth, brand, ...) are rejected by the endpoint. After creation, publish content with the viewer's Publish button on an html-node (or the publish flow) — the new host serves html:<hostname> from brand-worker's HTML_PAGES KV. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        subdomain: { type: 'string', description: "The subdomain label only, e.g. 'fonemer' for fonemer.vegvisr.org" },
        root_domain: { type: 'string', description: "The root domain, e.g. 'vegvisr.org'" },
        zone_id: { type: 'string', description: 'Cloudflare Zone ID — only for a root domain that is neither in the built-in mapping (norsegong.com, xyzvibe.com, vegvisr.org, slowyou.training) nor a registered World. Never needed for a World domain such as nibi.no.' }
      },
      required: ['subdomain', 'root_domain']
    }
  },
  {
    name: 'find_published_page',
    description: "Which graph and html-node a live site serves, OR whether a static SEO page on seo.<domain>/graph/<slug> is live. Give a host or full URL (e.g. sodesign.vegr.ai, https://minside.nibi.no/, https://seo.torarnehave.no/graph/uha). For html-node sites, asks the page store and returns graphId, nodeId, publishedAt and title. For seo.<domain> hosts/URLs, checks ?format=json and /sitemap.xml (because regular browsers intentionally 302-redirect to the editor). USE THIS — not search_graphs or fetch_url — to check whether a site or SEO page is live. Read-only.",
    input_schema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: 'Hostname or full URL of the published site.' },
      },
      required: ['host'],
    },
  },
  {
    name: 'publish_html_node',
    description: "Publish an html-node (or css-node) to a LIVE host so it actually serves on the web, e.g. fonemer.vegvisr.org or charlie.iamazing.page. This is the step AFTER editing: editing changes the node in the graph; publishing pushes that HTML to the live site. Reads the node's current HTML and writes html:<host> into the HTML_PAGES KV of the proxy that actually serves that host — the SAME key the viewer's Publish button writes. Works for BOTH kinds of host and picks the right path automatically: a vegvisr.org-family host (vegvisr.org, norsegong.com, xyzvibe.com, slowyou.training) goes to the shared Vegvisr brand-worker, and ANY other domain is treated as a World-Founder domain and published to that World's own brand-proxy in the founder's own Cloudflare account. You do NOT need to be the World Founder — Superadmin publishes to any host. After publishing it READS THE KEY BACK from the host and reports `verified`: only verified:true means the page is actually live; verified:false with the host reachable means the bytes landed in a store that does not serve this host, so report it as NOT live and follow the message. Use this whenever the user says 'publish', 'push it live', 'make it live', or 'update the live site' for a page whose html-node you edited. The host must already route to a brand proxy — for a vegvisr.org-family host run create_subdomain first; for a World domain the subdomain must be attached to that World's brand proxy (deploy_world_proxy). To refresh a live page after edits, just call this again (overwrite defaults true). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID containing the html-node' },
        nodeId: { type: 'string', description: 'The html-node (or css-node) ID to publish' },
        host: { type: 'string', description: "The live target host, e.g. 'fonemer.vegvisr.org' or 'charlie.iamazing.page'. Do NOT invent or guess this — use the host the node is already associated with (from its references, or a host you created/published earlier in the conversation). If unsure, ask the user rather than typing a host. Must already route to a brand proxy (create_subdomain for a vegvisr.org-family host; deploy_world_proxy for a World domain)." },
        path: { type: 'string', description: "Optional readable subpath for multiple landing pages on one host, e.g. '/lp2' or '/smaastrikk'. Omit for root page, or use pathMode:'uuid' for an unguessable unlisted URL." },
        pathMode: { type: 'string', enum: ['slug', 'uuid'], description: "Choose 'slug' (default, uses `path`) or 'uuid' to generate an unguessable unlisted URL (/p/<uuid>) with noindex,nofollow and Referrer-Policy: no-referrer." },
        proxy_url: { type: 'string', description: "Override the publish endpoint (default: the brand-worker service binding for a vegvisr.org-family host, otherwise https://<host>/__html/publish). Use a World brand-proxy's https://<name>.workers.dev/__html/publish when the custom domain is not attached yet." },
        overwrite: { type: 'boolean', description: 'Overwrite an existing published page at this host. Default true — republish in place after edits.' },
        force: { type: 'boolean', description: "Override the wrong-host guard. By default publishing is REJECTED if the host does not match the node's associated host(s) (its references) — this catches typos like 'ponemer' for 'fonemer'. Only set force:true when you deliberately intend a new/different host." },
        gate: { type: 'boolean', description: "Publish the page login-GATED: a full-screen <vegvisr-auth require-auth> login card blocks the whole page until the visitor signs in (magic-link), then reveals it. Injected into the SERVED copy only — the node's stored HTML stays clean. The gate settings are REMEMBERED per host on the node: gate:true stores them, gate:false removes the gate (page goes public), and OMITTING gate republishes with whatever gate was stored last. So a plain republish keeps an existing gate — only pass gate:false when the user explicitly wants the page public." },
        gateRole: { type: 'string', description: "With gate:true, restrict access to these roles (comma-separated, e.g. 'Admin,Superadmin'); signed-in users with another role see 'Ingen tilgang'. Omit to allow any signed-in user." },
        gateAppName: { type: 'string', description: "With gate:true, the title shown on the login card (e.g. the app/world name)." },
        gateLogo: { type: 'string', description: "With gate:true, an optional logo image URL for the login card." },
        gateLang: { type: 'string', enum: ['nb', 'en'], description: "With gate:true, the language of the login card and signed-in bar. 'nb' (default) is Norwegian; use 'en' for a page whose audience reads English." },
        gateRegisterMode: { type: 'string', enum: ['invite', 'open'], description: "With gate:true, 'open' shows a Register button on the login card (email → creates a ViewOnly account → magic link) for self-signup; 'invite' (default) is login-only (new accounts provisioned elsewhere)." },
        version_pill: { type: 'boolean', description: "Show a small VERSION PILL in the bottom-left corner of the served page: host · graph version · publish time (Oslo); tapping it shows the node id, graph id and a content fingerprint. Use it to tell two published pages apart (e.g. a test host and the production host). Injected into the SERVED copy only — the node's HTML is not changed. Remembered per host like gate: true turns it on, false removes it, omitting it keeps the previous setting." },
      },
      required: ['graphId', 'nodeId', 'host']
    }
  },
  {
    name: 'replace_html_section',
    description: "OVERWRITES a whole anchored section of an html-node — the tool deletes EVERYTHING between <!-- edit:<anchorId>:start --> and <!-- edit:<anchorId>:end --> and puts your `html` there instead. Anything you do not retype is GONE (this is how a theme-toggle script+style once got silently deleted while 'adding a card'). THEREFORE: to ADD to a section, do NOT use this — use insert_html_at (additive). To CHANGE a section, FIRST call read_html_section(anchorId) to get the exact current bytes, keep everything you want to preserve, then send the full new region. The tool matches on the named marker so it cannot miss the target. It REFUSES the write if your new content drops a <script>/<style>/<video>/<iframe> block or shrinks the section hard — read the section and include what you dropped, or pass force:true to confirm an intentional removal. Run list_html_anchors first. Returns changed + charDelta (verified). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        anchorId: { type: 'string', description: "The anchor slug between the markers, e.g. 'om-prosjektet' for <!-- edit:om-prosjektet:start -->" },
        html: { type: 'string', description: 'The FULL new inner HTML for the whole region between the markers (it replaces everything currently there — include content you want to keep). Read it first with read_html_section.' },
        force: { type: 'boolean', description: 'Set true ONLY to confirm a deliberate removal — bypasses the content-loss guard that blocks dropping a script/style/video/iframe block or a hard shrink. Default false.' }
      },
      required: ['graphId', 'nodeId', 'anchorId', 'html']
    }
  },
  {
    name: 'append_to_section',
    description: "ADD content INSIDE an edit-anchored section WITHOUT rewriting it — the loss-proof way to 'add a card / row / list item / episode to this section'. It splices your `html` in just before the anchor's :end marker (position:'end', default) or right after :start (position:'start'), so EVERYTHING already in the section — sibling cards, <style>, <script> — is preserved by construction. PREFER THIS over replace_html_section whenever you are ADDING to a section rather than rewriting it: no need to read or retype the existing content, so nothing can be dropped. Run list_html_anchors to find the anchorId. Returns version + charDelta + blocksPreserved (verified). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        anchorId: { type: 'string', description: "The anchor slug to add into, e.g. 'video-section' (run list_html_anchors to see anchors)." },
        html: { type: 'string', description: 'The new HTML to add inside the section (e.g. one more card). It is inserted without removing anything already there.' },
        position: { type: 'string', enum: ['end', 'start'], description: "'end' (default) appends after the last existing item; 'start' prepends before the first." }
      },
      required: ['graphId', 'nodeId', 'anchorId', 'html']
    }
  },
  {
    name: 'insert_in_element',
    description: "ADD content INSIDE a specific element chosen by a small CSS-style selector — the placement-aware, loss-proof way to put a button in the <nav>, an item in a <ul>, a widget in '#header'. `target` accepts a tag ('nav'), a class ('.card'), a tag+class ('div.card'), an id ('#hero'), or a combo ('section.hero'). If several elements match, pass `nth` (1-based) to pick which one; otherwise the FIRST is used and the result reports matchCount so you can retry with nth. position 'end' (default) splices before the element's closing tag; 'start' just after its open tag. Nesting-aware (finds the MATCHING close), purely additive — nothing removed, no read needed first. Full theme toggle with NO read_node: read_html_head (CSS vars) → insert_in_element('nav', button) → insert_html_at('append_to_style', css) → insert_html_at('before_body_end', script). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        target: { type: 'string', description: "Selector for the element to insert into: tag ('nav'), class ('.card'), tag+class ('div.card'), id ('#hero'), or combo ('section.hero#main')." },
        html: { type: 'string', description: 'The HTML to insert inside that element (e.g. a <button>).' },
        position: { type: 'string', enum: ['end', 'start'], description: "'end' (default) inserts before the element's closing tag; 'start' just after its opening tag." },
        nth: { type: 'integer', description: 'When the selector matches several elements, which one (1-based) to insert into. Omit for the first; the result reports matchCount if there were more.' },
        force: { type: 'boolean', description: 'Override the duplicate guard. The tool REFUSES an insert that would add a second copy of something the page already has — the same <script src>, a function/window.X/custom element already defined, a data-vegvisr-* mount marker already present, or an id already in use — because inserting is additive and the old copy stays. Read the node and remove or replace the existing one instead; use force only when a second copy is genuinely intended.' }
      },
      required: ['graphId', 'nodeId', 'target', 'html']
    }
  },
  {
    name: 'apply_layout',
    description: "Convert an EXISTING html-node to a verified page LAYOUT (holy-grail, app-shell, two-column, left/right-sidebar, single-column) in ONE deterministic call — the reliable way to 'make this node use layout X'. Restructuring a whole page (moving all existing markup into a layout's slots while keeping scripts wired) otherwise overruns the builder's turn budget and silently fails. This tool: (1) fetches the verified skeleton from the layout registry (same source as get_layout — its own <style> + a `<div class=\"lay\">` with `<div data-slot=\"NAME\">` containers), (2) splices it into the <body>, (3) clears the skeleton's placeholder text, (4) MOVES each existing section you map into its slot (nesting-aware, no retyping, scripts/styles untouched). Provide `slots`: an array mapping each slot name to a CSS selector of existing content to move into it — e.g. holy-grail: [{slot:'header', target:'h1'}, {slot:'nav', target:'.sidebar'}, {slot:'main', target:'.grid-builder'}]. Unmapped slots stay empty. Optionally pass `removeEmpty` (a selector or list) to delete leftover now-empty wrapper divs (e.g. ['.main-layout','.container']) — guarded, it never removes an element still holding a script/style/child/text. Call list_layouts first for names+slots. Returns version + which sections moved + warnings. ALWAYS verify the result in a rendered preview. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID to convert' },
        layout: { type: 'string', description: "Layout name from list_layouts, e.g. 'holy-grail', 'app-shell', 'two-column', 'left-sidebar', 'right-sidebar', 'single-column'." },
        slots: {
          type: 'array',
          description: "Mapping of existing content into the layout's slots. Each item: { slot: '<slot name>', target: '<CSS selector of existing element to move into it>', nth?: <1-based if the selector matches several> }. Unmapped slots are left empty. Selectors: tag / .class / #id / [attr=\"val\"] / combos.",
          items: {
            type: 'object',
            properties: {
              slot: { type: 'string', description: "Slot name from the layout (e.g. 'header', 'nav', 'main', 'aside', 'footer')." },
              target: { type: 'string', description: "CSS selector of the existing element to move into this slot (e.g. '.sidebar', '#gridWrapper', 'h1')." },
              nth: { type: 'integer', description: 'If the selector matches several elements, which one (1-based).' }
            },
            required: ['slot', 'target']
          }
        },
        removeEmpty: { type: 'array', items: { type: 'string' }, description: "Optional: selectors of now-empty wrapper elements to delete after the moves (e.g. ['.main-layout','.container']). List inner wrappers before outer. Guarded — an element still holding a script/style/child/text is kept, not removed." }
      },
      required: ['graphId', 'nodeId', 'layout']
    }
  },
  {
    name: 'apply_tabs',
    description: "Build a MULTI-TAB set on an existing page in ONE deterministic call. **For \"put this ONE thing in its own tab\" on a page that has no tabs, use add_tab instead** — it wraps everything already on the page as the first tab and adds yours beside it, changing nothing else. Use apply_tabs when the user wants several tabs, or to rebuild a set. Tabs are a RESTRUCTURE (each section WRAPPED in a panel, every button id matched to its panel id) and no additive tool can wrap anything, which is why hand-written tabs ship as CSS + a controller on a page with no tab markup — all reporting success. **A tab can hold SEVERAL elements**: `targets:[{target:'section',nth:2},{target:'section',nth:3}]`, or `rest:true` to sweep in every top-level element of the container no other tab claimed. Two tabs with one label are REFUSED (three tabs called \"Innhold\" each showing a third of the page, 2026-09-12), and `html` that is already on the page is REFUSED — retyping page content is how a live contact component got replaced by an invented <form>; MOVE it with targets instead. Every target resolves before anything is written; content is moved by byte range, never retyped; a per-tag census runs before the save; the result reports what is STILL OUTSIDE the tab set. Bar, panels, CSS and ONE controller live in a single managed <!-- v-tabs --> block, so re-running replaces instead of stacking. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        tabs: {
          type: 'array',
          description: "The tabs, IN DISPLAY ORDER — at least 2 (one tab beside the existing page is add_tab's job). Each entry: { label, target?/targets?/rest?/html?, nth?, id? }. Labels must be unique.",
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: "The caption on the tab button, in the page's language, e.g. 'Portefølje'." },
              target: { type: 'string', description: "Selector of ONE existing element to move into this tab: tag ('section'), .class, #id, [data-vegvisr-portfolio], tag.class. Moved whole, byte-for-byte." },
              targets: { type: 'array', items: { type: 'object' }, description: "SEVERAL existing elements in THIS ONE tab, in document order: [{target:'section',nth:2},{target:'section',nth:3}] (plain selector strings work too). This is how \"the rest of the page is one tab\" is expressed when rest:true is too broad." },
              rest: { type: 'boolean', description: "This tab takes EVERY top-level element of `container` that no other tab claimed — 'everything else, as one tab'. Page-level tags (script/style/header/footer/nav) are never swept in. At most one tab should set it." },
              nth: { type: 'integer', description: 'With `target`: which match (1-based) when the selector matches several.' },
              html: { type: 'string', description: 'Content for a tab that is NOT on the page yet. Rejected if the text is already on the page — move it with target/targets instead of retyping it.' },
              id: { type: 'string', description: 'Optional explicit panel id (also the #hash that deep-links this tab). Default: slugified from the label.' }
            },
            required: ['label']
          }
        },
        container: { type: 'string', description: "The element whose children `rest:true` sweeps, and where the set is placed when no tab maps an existing element. Auto-detected (.container → main → #content → .content → .wrapper → body) when omitted." },
        active: { type: 'string', description: 'Tab id or label that opens first. Default: the first tab. (A #hash in the URL still wins at runtime.)' },
        ariaLabel: { type: 'string', description: "Accessible name for the tab bar, e.g. 'Seksjoner'." },
        rebuild: { type: 'boolean', description: 'Required to re-run on a page that ALREADY has a managed tab set: the existing panels are unwrapped back into the page (nothing deleted) and the set is rebuilt from your new mapping.' },
        removeLegacy: { type: 'boolean', description: 'Remove a hand-rolled tab controller script even when the page still has .tab-button/.tab-content markup it drives. A DEAD controller is always removed without this.' }
      },
      required: ['graphId', 'nodeId', 'tabs']
    }
  },
  {
    name: 'add_tab',
    description: "Put ONE thing in its own tab — the answer to \"legg X i en egen tab\", \"put this in its own tab\", \"one extra tab beside what is already there\". Works BOTH ways: on a page that already has a managed tab set it adds one tab beside the others; on a page with NO tabs it creates the set by wrapping everything already on the page as the first tab (label it with `baseLabel`, default 'Innhold') and putting your content in a second tab — **the rest of the page keeps its order, styling and components exactly as they are, nothing is re-laid-out**. Pass `target` to MOVE an existing element into the new tab (byte-for-byte, never retyped — this is the case where a component is on the page but not in a tab), or `html` for content that does not exist yet. `html` that is already on the page is REFUSED: retyping page content replaces real markup with an invented copy. Use apply_tabs only when the user wants SEVERAL tabs at once. Returns version + the new tab id. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        label: { type: 'string', description: "The caption on the new tab button, e.g. 'Portefølje'." },
        target: { type: 'string', description: "Selector of an EXISTING element to MOVE into the new tab (e.g. '[data-vegvisr-portfolio]', '#gallery', '.portfolio'). Moved whole, nothing retyped." },
        nth: { type: 'integer', description: 'When the selector matches several elements, which one (1-based).' },
        html: { type: 'string', description: "Content for the new tab when it is not on the page yet. Omit when you pass `target`. Rejected if the text is already on the page." },
        baseLabel: { type: 'string', description: "Only used when the page has NO tabs yet: the caption for the tab that holds everything already on the page. Default 'Innhold'. Ask the user what to call it when the page's own wording suggests something better ('Hjem', 'Om oss')." },
        container: { type: 'string', description: "Only used when the page has NO tabs yet: which element holds the page content that becomes the first tab. Auto-detected (.container → main → #content → .content → .wrapper → body)." },
        id: { type: 'string', description: 'Optional explicit panel id (also the #hash). Default: slugified from the label.' },
        position: { type: 'string', enum: ['end', 'start'], description: "'end' (default) adds the tab last; 'start' first." },
        active: { type: 'string', description: 'Which tab opens first once the set exists. Default: the first one.' }
      },
      required: ['graphId', 'nodeId', 'label']
    }
  },
  {
    name: 'list_tabs',
    description: "Report a page's TAB STRUCTURE before you change it: every managed tab (id, label, how many chars of content its panel holds, which one opens first), which container holds the page content and how many top-level elements it has, plus whether the page carries hand-rolled tab markup or a hand-rolled tab controller, plus any script on the page that queries a class/id NO element has (dead wiring). When it reports hasTabs:false, ONE extra tab is add_tab's job, not apply_tabs'. Call this FIRST for any tab request instead of guessing — 'hasTabs: false' is the fact the 2026-09-12 run never established: it guessed an edit anchor, got \"this page has no edit anchors yet\", and then bolted tab CSS and a tab controller onto a page with no tabs. Read-only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'move_html_element',
    description: "RELIABLE way to REPOSITION an existing element on an html-node — the deterministic 'move' primitive. Use this instead of edit_html_node whenever an element is in the WRONG PLACE (e.g. a drop-zone that landed inside a two-column grid and now sits under the sidebar). It extracts the whole `target` element intact and splices it back at `to`, in ONE call — no retyping, no exact-string matching, no content-loss risk. `target` selects the element to move; `to` selects the destination element. position: 'start'/'end' place it as the FIRST/LAST CHILD of `to`; 'before'/'after' place it as a SIBLING of `to`. Selectors use the same grammar as insert_in_element: tag ('nav'), class ('.drop-zone'), id ('#dropZone'), tag+class ('div.card'), combo. If several match, pass `nth` (source) / `toNth` (destination), 1-based; otherwise the FIRST is used and the result reports matchCount. Nesting-aware. Example — move a drop-zone out of the grid so it renders full-width below it: move_html_element(target:'#dropZone', to:'.main-layout', position:'after'). Returns version + charDelta (verified). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        target: { type: 'string', description: "Selector for the element to MOVE: tag ('section'), class ('.drop-zone'), id ('#dropZone'), tag+class ('div.card'), or combo." },
        to: { type: 'string', description: "Selector for the DESTINATION element the moved element is placed relative to, e.g. '.container' or '.main-layout'. Must be a different element than `target`." },
        position: { type: 'string', enum: ['start', 'end', 'before', 'after'], description: "'start'/'end' = place as the first/last CHILD of `to`; 'before'/'after' = place as a SIBLING just before/after `to`. Default 'end'." },
        nth: { type: 'integer', description: 'When `target` matches several elements, which one (1-based) to move. Omit for the first; matchCount is reported.' },
        toNth: { type: 'integer', description: 'When `to` matches several elements, which one (1-based) to place relative to. Omit for the first.' }
      },
      required: ['graphId', 'nodeId', 'target', 'to']
    }
  },
  {
    name: 'remove_html_element',
    description: "DELETE one whole element from an html-node, chosen by selector. TWO REFUSALS protect the page and both mean STOP AND LOOK, not retry-with-force: (1) a selector the engine cannot honour — descendant combinators, :pseudo-classes, [attr*=], comma lists — is REFUSED instead of approximated (approximating turned `div[style*=\"grid\"] div:nth-child(2)` into a bare `div`, matched the page's outermost wrapper and deleted 8 680 chars); (2) a removal of 25%+ of the page or 4 000+ chars is REFUSED and tells you what is inside it, because asking for one card and getting the page is data loss, not an edit. RELIABLE way to DELETE a whole element from an html-node, chosen by selector — nesting-aware and purely subtractive (removes exactly one matched element, nothing else). Use this instead of edit_html_node to remove a misplaced or duplicate block: edit_html_node's content-loss guard fights deletions (needs force:true PLUS an exact old_string match), which thrashes on large pages. Selectors use the insert_in_element grammar: tag ('aside'), class ('.drop-zone'), id ('#dropZone'), tag+class ('div.card'), combo. If several match, pass `nth` (1-based) to choose; otherwise the FIRST is removed and matchCount is reported so you can retry. To REPOSITION rather than delete, use move_html_element (do NOT remove-then-recreate). Returns version + charDelta (verified). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        target: { type: 'string', description: "Selector for the element to REMOVE: tag, class ('.drop-zone'), id ('#dropZone'), tag+class, or combo." },
        nth: { type: 'integer', description: 'When the selector matches several elements, which one (1-based) to remove. Omit for the first; matchCount is reported.' },
        force: { type: 'boolean', description: 'Required to remove an inline <script> that DEFINES functions. Without it the tool refuses and lists the functions that would disappear, because deleting a script and rewriting it afterwards means writing it from memory — the way invented behaviour gets into a page. To change something inside a script, use read_html_source then edit_html_node instead.' }
      },
      required: ['graphId', 'nodeId', 'target']
    }
  },
  {
    name: 'save_page_plan',
    description: "Record WHAT EACH SECTION of an html-node is supposed to be. Stored on the node (metadata.plan). Without a plan a page is its own only specification: when its code drifts there is no fact to compare against, which is how a rewritten script came to point two different tabs at the same graph node while nothing anywhere disagreed. Save a plan when you BUILD a page, and whenever you learn what an existing page's sections are for. Each section: id (the element id it renders into), kind ('static' | 'graph-content' | 'component'), and for graph-content the graphId + nodeId that supply its text, for component the component name. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId', 'sections'],
      properties: {
        graphId: { type: 'string' },
        nodeId: { type: 'string', description: 'The html-node the plan describes.' },
        title: { type: 'string' },
        sections: {
          type: 'array',
          description: "One entry per section/tab. graph-content REQUIRES graphId+nodeId — that pair is what stops two sections silently sharing one source.",
          items: {
            type: 'object',
            required: ['id', 'kind'],
            properties: {
              id: { type: 'string', description: 'The element id this section renders into, e.g. "principles".' },
              kind: { type: 'string', enum: ['static', 'graph-content', 'component'] },
              label: { type: 'string', description: 'Human name, e.g. the tab caption.' },
              graphId: { type: 'string', description: 'graph-content: which graph supplies the text.' },
              nodeId: { type: 'string', description: 'graph-content: which node in that graph.' },
              component: { type: 'string', description: 'component: a name from list_components.' },
              note: { type: 'string' }
            }
          }
        }
      }
    }
  },
  {
    name: 'get_page_plan',
    description: "Read an html-node's stored plan — what each of its sections is supposed to be. Call this BEFORE changing a page, so you change it against its stated intent rather than your impression of it. Returns hasPlan:false when none is stored, which itself is worth telling the user: that page has no specification but its own code. Read-only. Code-hardcoded (not in registry).",
    input_schema: { type: 'object', required: ['graphId', 'nodeId'], properties: { graphId: { type: 'string' }, nodeId: { type: 'string' } } }
  },
  {
    name: 'check_page_plan',
    description: "Compare an html-node against its stored plan and report where the page has DRIFTED: a planned section whose element is gone, a section wired to a different graph node than planned, a component the page no longer references, or two sections sharing one source (which renders as tabs showing identical text, with no error anywhere). Run this after editing a page, and before telling the user it is done. Read-only. Code-hardcoded (not in registry).",
    input_schema: { type: 'object', required: ['graphId', 'nodeId'], properties: { graphId: { type: 'string' }, nodeId: { type: 'string' } } }
  },
  {
    name: 'read_html_source',
    description: "Read an html-node's SOURCE in windows that always fit inside the agent's result limit. USE THIS, NOT read_node, before editing or deleting anything inside a <script>. read_node returns the whole page, and a page over ~12 000 chars is CUT OFF before its scripts ever reach you — which is how an edit gets attempted against text that was never seen, fails to match, and ends in the script being deleted and rewritten from memory with invented behaviour. part:'scripts' lists every script block with its index, size and the names it declares. part:'script' + index returns ONE script in full, chunked with nextOffset — keep calling until nextOffset is null, and do not edit on a partial read. part:'window' + offset returns a raw slice of the whole page. Read-only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId'],
      properties: {
        graphId: { type: 'string' },
        nodeId: { type: 'string' },
        part: { type: 'string', enum: ['scripts', 'script', 'window'], description: "'scripts' = list them (start here), 'script' = one in full, 'window' = raw slice of the page." },
        index: { type: 'integer', description: "1-based script number, required for part:'script'. Get it from part:'scripts'." },
        offset: { type: 'integer', description: 'Continue a chunked read from the nextOffset the previous call returned.' }
      }
    }
  },
  {
    name: 'insert_html_at',
    description: "RELIABLE way to ADD new HTML/CSS/JS to an existing page — use this instead of edit_html_node whenever you are INSERTING (not replacing) something: a new button, a <script>, extra CSS, a nav bar, a widget. It inserts at a named structural position keyed to the page's own <head>/<body>/<style> tags, so it CANNOT mismatch the way edit_html_node does on large pages. No anchor comments needed and it works on any existing page. Positions: 'before_body_end' (just before </body> — for scripts and body-level widgets/buttons), 'after_body_start' (right after <body> — for top-of-page bars), 'before_head_end' (just before </head> — for <link>/<meta>/<style> blocks), 'append_to_style' (just before the last </style> — to add CSS rules/variables to the existing stylesheet), 'after_head_start' (right after <head>). A multi-region change like a theme toggle is three calls: append_to_style for the CSS, before_body_end for the button, before_body_end for the script — no exact-string matching, no thrash. Returns version + charDelta (verified). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        position: {
          type: 'string',
          enum: ['before_body_end', 'after_body_start', 'before_head_end', 'append_to_style', 'after_head_start'],
          description: "Where to insert. 'before_body_end' for scripts & body widgets; 'append_to_style' to add CSS to the existing <style>; 'before_head_end' for <link>/<meta>/<style>."
        },
        html: { type: 'string', description: 'The HTML/CSS/JS to insert at that position (for append_to_style, give raw CSS rules — no <style> wrapper).' },
        force: { type: 'boolean', description: 'Override the duplicate guard. The tool REFUSES an insert that would add a second copy of something the page already has — the same <script src>, a function/window.X/custom element already defined, a data-vegvisr-* mount marker already present, or an id already in use — because inserting is additive and the old copy stays. Read the node and remove or replace the existing one instead; use force only when a second copy is genuinely intended.' }
      },
      required: ['graphId', 'nodeId', 'position', 'html']
    }
  },
  {
    name: 'read_html_section',
    description: "Return the EXACT current inner HTML (verbatim bytes) between an anchor's <!-- edit:<id>:start --> / :end markers, plus a count of the script/style/video/iframe blocks it contains. ALWAYS call this before replace_html_section on a section you did not just write — replace_html_section overwrites the whole region, so you must see what is there to avoid deleting it. Read-only. Superadmin not required. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        anchorId: { type: 'string', description: "The anchor slug to read, e.g. 'video-section' (run list_html_anchors to see available anchors)." }
      },
      required: ['graphId', 'nodeId', 'anchorId']
    }
  },
  {
    name: 'read_html_head',
    description: "Return ONLY an html-node's styling context — the <head> markup, every <style> block, the declared CSS custom properties (as a {name:value} map), and the existing <link> tags — WITHOUT the whole node. Call this (NOT read_node) before a theme-toggle / Google-font / icon / CSS edit: it gives you the existing variables, font-family, selectors and links you need to write MATCHING styles, in a few hundred bytes instead of dumping the entire page (cheap on large nodes). After it, insert_html_at your CSS/links/scripts. Read-only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'list_html_text',
    description: "READ every translatable string that is ACTUALLY on an html-node — the markup text AND the string literals the page's own scripts render at runtime — each with a stable id. This is the MANDATORY first step for ANY translation, language-switch or bulk-copy-rewrite task. NEVER write a translation dictionary from read_node or from memory: doing that produced a page where 3 of 49 dictionary keys matched real text and clicking ENG changed only the heading (2026-08-13, ravner.vegvisr.org). Returns { id, text, source ('markup' | 'script'), count } plus `languageToggle` — the data-lang values the page's own buttons carry, which are the EXACT codes translate_html_node's `lang` must use. Paged: pass offset/limit (default 250, max 500) and the result reports hasMore + how many are unseen — it never silently truncates. Read-only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        source: { type: 'string', enum: ['all', 'markup', 'script'], description: "Filter by where the string lives: 'markup' (in the HTML), 'script' (a literal the page renders at runtime, e.g. a data array), 'all' (default)." },
        offset: { type: 'integer', description: 'Start index for paging (default 0).' },
        limit: { type: 'integer', description: 'How many strings to return (default 250, max 500).' },
        includeScripts: { type: 'boolean', description: 'Set false to skip script string literals. Default true — leave it on, or text the page builds at runtime stays untranslated.' }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'translate_html_node',
    description: "Install or extend a page's translation dictionary so its language buttons actually switch the content. You supply ONLY { id, text } per string — the id from list_html_text and your translation; the tool resolves the source text itself, so you never retype a source string and a fabricated key is impossible. An entry whose text does not occur in the node is REJECTED and reported, not written. Writes ONE managed <!-- v-i18n --> block (dictionary as JSON + a switcher that also handles DOM the page's own scripts build later, and restores the original language without a page reload); re-running REPLACES that block and merges dictionaries, so it can never produce the duplicate-declaration SyntaxError a hand-written second <script> does. Also removes a pre-existing hand-rolled translations/translatePage script that would fight it (pass removeLegacy:false to keep it). `lang` must be the code the page's buttons carry (list_html_text reports them); `base` is the language the page is written in (default 'no'). Call it repeatedly to translate in batches — mode defaults to 'merge'. The result reports coveragePercent and exactly which strings are still untranslated: tell the user that number rather than claiming the page is translated. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' },
        lang: { type: 'string', description: 'Language code you are ADDING, e.g. "en". Must match the data-lang value on the page\'s button (list_html_text reports the values).' },
        base: { type: 'string', description: "The language the page is WRITTEN in, e.g. 'no' (default). Clicking this value restores the original text." },
        entries: {
          type: 'array',
          description: 'The translations. Each item: { id: "t12", text: "<translation>" } — id comes from list_html_text. (An explicit { source, text } is accepted too, but only if that exact text occurs in the node.)',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'String id from list_html_text, e.g. "t12".' },
              text: { type: 'string', description: 'The translated text.' },
              source: { type: 'string', description: 'Optional: the exact source string instead of an id. Rejected if it does not occur in the node.' }
            },
            required: ['text']
          }
        },
        mode: { type: 'string', enum: ['merge', 'replace'], description: "'merge' (default) adds to this language's existing dictionary; 'replace' discards it and keeps only these entries." },
        buttonSelector: { type: 'string', description: "CSS selector for the language buttons. Default '[data-lang]' (what the page usually already has)." },
        removeLegacy: { type: 'boolean', description: 'Default true — removes a hand-written translations/translatePage <script> that would fight the managed one. Set false to keep it.' }
      },
      required: ['graphId', 'nodeId', 'lang', 'entries']
    }
  },
  {
    name: 'list_html_anchors',
    description: "List the edit-anchor ids present in an html-node (the <!-- edit:<id>:start --> markers). Use this BEFORE replace_html_section to see which sections are anchor-editable, then read_html_section to see a section's content. Read-only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID' }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'list_graph_versions',
    description: 'List the saved version history of a knowledge graph (up to the 20 most recent versions, newest first). Each entry has version and timestamp. Use this before get_graph_version / restore_graph_version / restore_html_node_version to pick a version. Code-hardcoded (not in registry).',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID to list versions for' }
      },
      required: ['graphId']
    }
  },
  {
    name: 'get_graph_version',
    description: 'Fetch a SPECIFIC historical version of a knowledge graph (full graphData: metadata, nodes, edges as they were at that version). Use list_graph_versions first to see which versions exist. Read-only — does not change anything. Code-hardcoded (not in registry).',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        version: { type: 'number', description: 'The version number to fetch (from list_graph_versions)' }
      },
      required: ['graphId', 'version']
    }
  },
  {
    name: 'restore_graph_version',
    description: 'Restore an ENTIRE knowledge graph to a prior version. Fetches the historical version and saves it back via saveGraphWithHistory, so the restore itself becomes a NEW version (no history is destroyed — you can restore forward again). metadata.restoredFrom records the source version. Superadmin only. For rolling back a single html-node without touching the rest of the graph, use restore_html_node_version instead. Code-hardcoded (not in registry).',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID to restore' },
        version: { type: 'number', description: 'The version number to restore the graph to' }
      },
      required: ['graphId', 'version']
    }
  },
  {
    name: 'restore_html_node_version',
    description: "Roll back a SINGLE html-node (or css-node) to its content from a prior graph version, without touching any other node. Fetches the historical version, extracts the node's info, and patches it into the current graph (becomes a new version; nothing destroyed). Records restoredFromVersion + updatedBy on the node. Superadmin only. To make a LIVE published page show the restored content, publish the node afterwards (viewer Publish button or the publish flow). Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID containing the node' },
        nodeId: { type: 'string', description: 'The html-node (or css-node) ID to roll back' },
        version: { type: 'number', description: 'The graph version to take the node content FROM' }
      },
      required: ['graphId', 'nodeId', 'version']
    }
  },
  {
    name: 'patch_node_metadata',
    description: "Set or update specific keys in a node's metadata WITHOUT clobbering the rest (merge-safe). Use this instead of patch_node when changing metadata: patch_node replaces the whole metadata object, this merges. Provide only the keys to change, e.g. metadata: { capabilities_summary: '...', highlights: ['...'] }. Reads current metadata, shallow-merges your keys, writes back.",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph ID containing the node' },
        nodeId: { type: 'string', description: 'The node ID to update' },
        metadata: { type: 'object', description: 'Metadata keys to merge into the node (only the keys you want to change).' },
      },
      required: ['graphId', 'nodeId', 'metadata'],
    },
  },
  {
    name: 'edit_html_node',
    description: 'Surgically edit an html-node by finding and replacing an exact string in its HTML content. Unlike patch_node (which replaces the entire info field), this tool only changes the specific part you target — all other code stays untouched. Use this instead of patch_node when modifying existing HTML apps to avoid accidentally breaking working code. You can make multiple edits by calling this tool multiple times. GUARDED: a content-loss check REJECTS an edit whose new_string drops a <script>/<style>/<video>/<iframe>, drops an HTML element (a card/div/section/list item), or hard-shrinks the node — i.e. when new_string deletes content that was inside old_string. A normal in-place text change keeps all blocks and elements and is never blocked. If the deletion is intentional (you really mean to remove that element), pass force:true. To ADD content, prefer append_to_section/insert_html_at over a big edit.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID containing the html-node'
        },
        nodeId: {
          type: 'string',
          description: 'The html-node ID to edit'
        },
        old_string: {
          type: 'string',
          description: 'The exact string to find in the HTML. Must be unique in the document. Include enough surrounding context to make it unique.'
        },
        new_string: {
          type: 'string',
          description: 'The replacement string. Can be larger than old_string (for adding code) or empty string (for removing code).'
        },
        replace_all: {
          type: 'boolean',
          description: 'If true, replace ALL occurrences of old_string. Default false (replaces only the first match).'
        },
        force: {
          type: 'boolean',
          description: 'Set true ONLY to confirm a deliberate removal — bypasses the content-loss guard that blocks dropping a script/style/video/iframe, an HTML element, or a hard shrink. Default false.'
        }
      },
      required: ['graphId', 'nodeId', 'old_string', 'new_string']
    }
  },
  {
    name: 'patch_graph_metadata',
    description: 'Update graph-level metadata fields (title, description, category, metaArea, etc.) without re-sending all nodes and edges. Only the provided fields are changed; others are preserved.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph ID to update'
        },
        fields: {
          type: 'object',
          description: 'Metadata fields to update. Valid keys: title, description, category, metaArea, createdBy, graphType, seoSlug, publicationState.',
          properties: {
            title: { type: 'string', description: 'Graph title' },
            description: { type: 'string', description: 'Graph description' },
            category: { type: 'string', description: 'Category tags (e.g. "#AI #Research")' },
            metaArea: { type: 'string', description: 'Meta area tag in ALL CAPS (e.g. "#NINE", "#SANSKRIT")' }
          }
        }
      },
      required: ['graphId', 'fields']
    }
  },
  {
    name: 'list_graphs',
    description: 'List available knowledge graphs with summaries. Returns graph IDs, titles, categories, meta areas, and node counts. Use metaArea to filter by a specific meta area (e.g. "NEUROSCIENCE", "AI TECHNOLOGY").',
    input_schema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Max number of graphs to return (default 20)'
        },
        offset: {
          type: 'number',
          description: 'Offset for pagination (default 0)'
        },
        metaArea: {
          type: 'string',
          description: 'Filter by meta area (e.g. "NEUROSCIENCE", "AI TECHNOLOGY"). Case-insensitive partial match.'
        }
      }
    }
  },
  {
    name: 'list_meta_areas',
    description: 'List all unique meta areas and categories across knowledge graphs. Returns sorted lists with graph counts for each. Use this when the user asks "what topics exist?", "what meta areas are available?", or wants to browse/discover content by topic.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'search_graphs',
    description: 'Search graph content by text (searches across ALL nodes in ALL graphs) OR filter by node type/category. Fast direct search without using LLM tokens. Use when user asks "find where X is mentioned", "search for X in my graphs", "what graph contains X?", or "find graphs with node type Y". For meta area filtering, use list_graphs with metaArea instead. Returns matching graph IDs, titles, and which nodes matched.',
    input_schema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Search text to find. Supports * wildcard for unknown middle words (e.g., "Per * Stilling" matches "Per Egenæss Stilling"). Examples: "Areopagos", "revenue", "Per * Stilling".'
        },
        nodeType: {
          type: 'string',
          description: 'Optional: filter by node type (e.g., "fulltext", "html-node", "mermaid-diagram")'
        },
        category: {
          type: 'string',
          description: 'Optional: filter by category tag (e.g., "#PROFF")'
        },
        limit: {
          type: 'number',
          description: 'Max number of results (default 20, max 100)'
        },
        offset: {
          type: 'number',
          description: 'Offset for pagination (default 0)'
        }
      }
    }
  },
  {
    name: 'perplexity_search',
    description: 'Search the web using Perplexity AI sonar-pro with real-time results and citations. Returns detailed answers WITH source URLs and titles. Use this for in-depth research, recent news, or when you need cited sources. The tier is fixed to sonar-pro (deep search with citations) — you cannot downgrade it.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query'
        },
        search_recency_filter: {
          type: 'string',
          enum: ['day', 'week', 'month', 'year'],
          description: 'Filter results by recency (optional)'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'fetch_url',
    description: 'Fetch a public URL directly and return cleaned text plus metadata. Use this when the user provides a specific URL and asks for analysis or extraction. Prefer this over search tools when the exact page URL is known.',
    input_schema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public HTTPS URL to fetch'
        },
        maxChars: {
          type: 'number',
          description: 'Optional max number of text characters to return (default 12000, max 40000).'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'search_pexels',
    description: 'Search Pexels for free stock photos. Returns image URLs, photographer credits, and dimensions. Use the returned URLs in image nodes or as header images in templates.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query for images (e.g. "mountain landscape", "team collaboration")'
        },
        count: {
          type: 'number',
          description: 'Number of images to return (default 5, max 20)'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'setup_realtime_kit',
    description: "Configure and audit a World Founder's RealtimeKit recordings setup. Stores supplied RealtimeKit app ID, RealtimeKit API token, R2 bucket, and public recordings domain, then returns a checklist of configured and missing fields. Tokens are never returned.",
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "The World Founder's email, e.g. post@nibi.no." },
        app_id: { type: 'string', description: 'RealtimeKit app ID from the RealtimeKit dashboard.' },
        rtk_token: { type: 'string', description: 'RealtimeKit API token. Stored securely and never returned.' },
        bucket: { type: 'string', description: 'Exact existing R2 bucket name for recordings.' },
        recordings_domain: { type: 'string', description: 'Public HTTPS origin for recordings, e.g. https://recordings.nibi.no.' },
      },
      required: ['founder_email'],
    },
  },
  {
    name: 'search_unsplash',
    description: 'Search Unsplash for free stock photos. Returns image URLs, photographer credits, and dimensions. Use the returned URLs in image nodes or as header images in templates.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query for images (e.g. "nature sunset", "office workspace")'
        },
        count: {
          type: 'number',
          description: 'Number of images to return (default 5, max 20)'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'get_album_images',
    description: 'Get images from a user photo album stored in Vegvisr. Returns image URLs served via imgix CDN. Use these images in graphs, templates, or content nodes.',
    input_schema: {
      type: 'object',
      properties: {
        albumName: {
          type: 'string',
          description: 'Name of the photo album to retrieve'
        }
      },
      required: ['albumName']
    }
  },
  // -------------------------------------------------------------------------
  // Album & Photo subagent tools (delegate_to_albums calls these via the
  // album-subagent). Each wraps an endpoint on albums-worker (albums.vegvisr.org)
  // or photos-worker (photos-api.vegvisr.org). Auth: X-API-Token = the user's
  // emailVerificationToken, plumbed via authContext.authToken.
  // -------------------------------------------------------------------------
  {
    name: 'album_list',
    description: "List all photo albums. Returns just names by default; pass includeMeta:true to get {name, createdBy, createdAt, updatedAt, isShared, shareId, imageCount, hiddenCount} per album PLUS a sharedAlbums array of the published ones. Use includeMeta:true whenever the task involves putting an album on a page — a gallery needs a published album's shareId, and this is the one call that reveals which albums have one. NOT owner-filtered server-side — every authenticated user sees every album. Filter client-side by createdBy if you only want the current user's albums.",
    input_schema: {
      type: 'object',
      properties: {
        includeMeta: { type: 'boolean', description: 'If true, return metadata per album instead of just names.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      }
    }
  },
  {
    name: 'album_get',
    description: 'Get one photo album by name. Returns the full album record: images (R2 keys), createdBy, createdAt, updatedAt, isShared, shareId, seoTitle, seoDescription, seoImageKey, auditLog.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_create_or_update',
    description: 'Create a new photo album or fully upsert an existing one. The images array, if provided, REPLACES the existing list — use album_add_images for incremental adds. Setting isShared:true mints a shareId UUID if none exists.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name (required).' },
        images: { type: 'array', items: { type: 'string' }, description: 'R2 image keys to set as the album\'s image list. REPLACES existing array if provided.' },
        seoTitle: { type: 'string', description: 'Optional SEO title (nullable).' },
        seoDescription: { type: 'string', description: 'Optional SEO description (nullable).' },
        seoImageKey: { type: 'string', description: 'Optional R2 key of the cover image (nullable).' },
        isShared: { type: 'boolean', description: 'If true, publishes the album and mints a shareId UUID if none exists.' },
        regenerateShareId: { type: 'boolean', description: 'If true, rotates the shareId to a new UUID (invalidates old share URLs).' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_delete',
    description: 'Delete a photo album entirely. Writes one final audit entry before removal. Does NOT delete the underlying R2 images — those remain in the bucket and may be referenced by other albums.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name to delete.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_add_images',
    description: 'Add one or more R2 image keys to an existing album. Deduped (re-adding the same key is a no-op, not an error).',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name.' },
        images: { type: 'array', items: { type: 'string' }, description: 'R2 image keys to add. Use this for multiple.' },
        image: { type: 'string', description: 'Single R2 image key to add. Use this for a single image instead of the images array.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_remove_images',
    description: 'Remove one or more R2 image keys from an album. If a removed image was the seoImageKey (cover), the worker auto-rewrites seoImageKey to the first remaining image (or null if none).',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name.' },
        images: { type: 'array', items: { type: 'string' }, description: 'R2 image keys to remove. Use this for multiple.' },
        image: { type: 'string', description: 'Single R2 image key to remove. Use this for a single image.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_publish',
    description: "Publish an album for public sharing. Sets isShared:true and mints a shareId UUID if none exists, WITHOUT touching the album's photos. THIS IS THE STEP BEFORE PUTTING AN ALBUM ON A PAGE: the returned shareId is what the image-gallery component reads. After publishing, call get_component('image-gallery') for the one-line <script src>, insert it plus <div data-vegvisr-gallery=\"{shareId}\"> where the gallery should appear, then publish_html_node. A published album is readable with no auth via photos_list with the shareId, and in a browser at https://photos.vegvisr.org/share/{shareId}. Every photo in the album is shared unless held back with album_hide_images. Superadmin/owner only.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name to publish.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_unpublish',
    description: 'Stop sharing an album. Clears isShared AND deletes the shareId, so the distributed link is dead for good — publishing again mints a different one. Any page carrying an image-gallery for the old shareId will render "This album is no longer shared." Use when a public album should become private again.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name to unpublish.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name']
    }
  },
  {
    name: 'album_hide_images',
    description: "Choose which photos a shared album holds back from the public view. An album shares EVERYTHING it holds by default — this is the per-photo opt-out. Hidden photos stay in the album and stay visible to the owner; only the public share link and the image-gallery component drop them. Pass the complete list of keys to hide (it replaces the previous list), or [] to share every photo again. Get the keys from album_get or get_album_images. Does not change whether the album is shared.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Album name.' },
        hiddenImages: { type: 'array', items: { type: 'string' }, description: 'Complete list of image keys to hold back from the public view. Replaces the previous list. Pass [] to share every photo. Keys not in the album are ignored.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['name', 'hiddenImages']
    }
  },
  {
    name: 'photos_list',
    description: 'List images from the photos R2 bucket. No params → all images in the bucket (auth not required for that mode). With ?album=<name> → images in that album (auth required unless album.isShared). With ?share=<shareId> → public read of a shared album (no auth). Returns image keys + imgix CDN URLs + optional metadata.',
    input_schema: {
      type: 'object',
      properties: {
        album: { type: 'string', description: 'Optional: list only images in this album.' },
        share: { type: 'string', description: 'Optional: public read of a shared album by shareId (no auth needed).' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      }
    }
  },
  {
    name: 'photos_upload_from_url',
    description: 'Upload an image (PNG, JPG, WebP, SVG) or PDF file to the photos R2 bucket / World CDN by fetching it from a public or temporary HTTPS URL (e.g. Canva export). Optionally attaches it to an album in the same call (creating the album automatically if new) and returns its permanent key and CDN URL. Useful for "save this image or PDF URL into my album" flows.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Publicly fetchable HTTPS URL of the image or PDF file to upload.' },
        album: { type: 'string', description: 'Optional: album name to attach the resulting key to (created automatically if new, deduped).' },
        filename: { type: 'string', description: 'Optional base filename. If omitted, a timestamp-based key is generated.' },
        displayName: { type: 'string', description: 'Optional human-friendly name stored under image-meta.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags stored under image-meta.' }
      },
      required: ['url']
    }
  },
  {
    name: 'photos_delete',
    description: 'Soft-delete an image. Moves the object to trash/{timestamp}-{key} (recoverable) AND CASCADES: walks every album in KV and removes this key from each album.images array. Returns counts so you can confirm the cascade. Use carefully — confirm with the user before calling on a key referenced by multiple albums.',
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'R2 image key to soft-delete.' }
      },
      required: ['key']
    }
  },
  {
    name: 'analyze_image',
    description: 'Analyze an image by URL. Useful for describing photos, extracting text (OCR), identifying objects, or answering questions about visual content. Works with imgix CDN URLs (vegvisr.imgix.net) and any public image URL.',
    input_schema: {
      type: 'object',
      properties: {
        imageUrl: {
          type: 'string',
          description: 'URL of the image to analyze (must be publicly accessible, e.g. https://vegvisr.imgix.net/<key>)'
        },
        question: {
          type: 'string',
          description: 'What to analyze or ask about the image. Default: "Describe this image in detail."'
        }
      },
      required: ['imageUrl']
    }
  },
  {
    name: 'get_formatting_reference',
    description: 'Get the fulltext formatting syntax reference (SECTION, FANCY, QUOTE, IMAGEQUOTE, positioned images, FLEXBOX layouts). Call this BEFORE creating styled/formatted content in fulltext nodes.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_node_types_reference',
    description: 'Get data format reference for node types (mermaid-diagram, youtube-video, cloudflare-video, cloudflare-live, chart, linechart, bubblechart, notes, worknote, map). Call this when creating nodes other than fulltext, image, or link.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_html_builder_reference',
    description: 'Get the complete HTML app builder reference — editing rules (edit_html_node scoping, matching tips), Drizzle API (all endpoints with request/response formats), CSS design system variables, error handling and logging conventions, preview error debugging process, and proactive coding rules. Call this BEFORE creating, editing, or debugging any HTML app.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_vemotion_reference',
    description: 'Get the full Vemotion composition cookbook — every layer type (text/shape/math-shape/image/kg-shape/card) with properties, **the shape-vs-math-shape decision rule (shape for filled and/or outlined rects, rounded rects, circles and ellipses via strokeColor + strokeWidth + filled:false; math-shape for mandalas, rosettes, stars, scalloped borders and any line art that must trace in)**, the animation discriminated union (kind: layer / char-stagger / mask-wipe) with worked examples, text image-fill modes (letters as a window onto an image), the math-shape x0/y0 footgun rule with context-variable table, **position semantics (position = bounding-box top-left, NOT circle centre)**, **radial-layout worked examples for mandalas / rings / orbits including Venn-style overlap formulas**, **a parametric curve library organised by EIGHT META-PATTERNS (parametric circle / polar / Fourier sum / Fourier product / rolling-circle / exponential / rational / implicit algebraic) with 25+ named curves you reach for BY NAME instead of inventing — roses, hypocycloid, epicycloid, astroid, deltoid, nephroid, cardioid, limacon, lemniscate, heart, egg, Witch of Agnesi, Cassini oval, scalloped rings, Lissajous, spirals**, **the FORMULA EVALUATOR VOCABULARY (only sin/cos/tan/abs/min/max/pow/sqrt/pi — NO exp/log/cosh/atan2, with identity workarounds for hyperbolic functions)**, **when-to-leave-math-shape boundary (switch to type:path for explicit anchors / corners, type:image for non-mathematical outlines)**, and common compositions (title-card-with-photo, type-on title, iris reveal). Call this BEFORE composing a custom Vemotion composition (i.e. before passing `composition` to vemotion_save_composition) — especially for any decorative / symmetric / pattern-based layout where you might be tempted to hand-pick coordinates or guess at formulas. Not needed for the album-slideshow shortcut (passing `albumName` to vemotion_save_composition).',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_vemotion_catalog',
    description: 'What VEmotion can draw, as structured data: every layer type (text, shape, math-shape, image, video, audio, kg-shape, card, path, knitting-chart, telemetry-track, dot-field) with each property\'s type, unit, default, range and whether it can be animated; the layer and composition fields; animation kinds and their fields; easings; the formula vocabulary for math-shapes, motion scenes and dot-fields; canvas presets; fonts; and which part libraries exist. Generated from the same rules vemotion_save_composition enforces. Use it to know WHAT exists (e.g. "which properties does a card layer read?"); get_vemotion_reference teaches technique.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_vemotion_library',
    description: 'List ready-made VEmotion parts by kind: curves (math-shape presets — roses, stars, spirals, hearts, Lissajous…), shapes (SVG icons for kg-shape layers), cards (card styles), animations (the editor\'s animation previews), elements (animated element groups: water drop, pulse, orbit, word scramble) or recipes (worked examples with a full composition). The same graphs the VEmotion app\'s pickers read. Returns id, name and a one-line summary per item. Omit kind to list the kinds. Get one with get_vemotion_library_item.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['curves', 'shapes', 'cards', 'animations', 'elements', 'recipes'], description: 'Which library. Omit to list the kinds.' }
      }
    }
  },
  {
    name: 'get_vemotion_library_item',
    description: 'Return one VEmotion library part as a ready layer to put in a composition as is — the same layer the app\'s picker builds (a curve as a math-shape with its formulas, a shape as a kg-shape with its svgPath, a card with its style) — or, for a recipe, its steps and full example composition. Set position/size, then save with vemotion_save_composition.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['curves', 'shapes', 'cards', 'animations', 'elements', 'recipes'], description: 'The library, as in list_vemotion_library.' },
        id: { type: 'string', description: 'The item id from list_vemotion_library, e.g. "curve-rose-8".' }
      },
      required: ['kind', 'id']
    }
  },
  {
    name: 'get_vemotion_media_info',
    description: 'Read the facts a VEmotion layer needs about a media file from its own header, without downloading it: width and height of a PNG/JPEG/GIF/WebP image, duration (seconds) and frame size of an MP4/MOV video (phone rotation applied). Use it to size an image layer to its picture, or to set a video layer\'s layerDuration to the clip length.',
    input_schema: { type: 'object', properties: { url: { type: 'string', description: 'https URL of the image or video.' } }, required: ['url'] }
  },
  {
    name: 'vemotion_list_videos',
    description: 'List the user\'s own VEmotion video clips (uploaded in the app\'s Video tab or imported): url (use it as a video layer\'s src), name, size, uploaded, and duration/width/height when known. Newest first. `query` filters by name.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Part of the clip name.' } } }
  },
  {
    name: 'vemotion_import_video',
    description: 'Copy a video from a public https URL (MP4/MOV/WebM, up to 100 MB) into the user\'s VEmotion clips, measuring its length and size first. Returns the clip url to use as a video layer\'s src. The source must be a direct video file URL, not a web page.',
    input_schema: { type: 'object', properties: { url: { type: 'string', description: 'Direct https URL of the video file.' }, name: { type: 'string', description: 'Name for the clip.' } }, required: ['url'] }
  },
  {
    name: 'vemotion_list_audio',
    description: 'List the user\'s own audio recordings from their audio portfolio, for a VEmotion audio layer: name, r2Url (the audio layer\'s r2Url), duration (use as layerDuration), format, tags. Newest first. `vemotionOnly` keeps those tagged "vemotion" (the app\'s Audio tab pick list). Does not include contact-log conversations.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Part of the name or a tag.' }, vemotionOnly: { type: 'boolean', description: 'Only recordings tagged "vemotion".' }, limit: { type: 'number', description: 'Max listed (default 50).' } } }
  },
  {
    name: 'search_album_images',
    description: 'Search the user\'s photos by what they show: words matched against each image\'s name and tags, across one album or all of the user\'s albums. Returns url (usable as an image layer src), album, name, tags, best matches first. Untagged images cannot match — the result says how many there are; tag_album_images describes them.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What the photo shows, e.g. "autumn forest" or "purple circle".' }, album: { type: 'string', description: 'Search only this album.' }, limit: { type: 'number', description: 'Max results (default 20).' } }, required: ['query'] }
  },
  {
    name: 'tag_album_images',
    description: 'Make photos searchable: for images in one of the user\'s own albums that have no tags, an AI vision model (GPT-4o) looks at each and saves a short label and up to 6 tags. One model call per image, `limit` images per call (default 10, max 25); call again until remaining is 0. Only run when the user asks to tag/describe an album.',
    input_schema: { type: 'object', properties: { album: { type: 'string', description: 'Album name from album_list.' }, limit: { type: 'number', description: 'Images this call (default 10, max 25).' }, retag: { type: 'boolean', description: 'Also re-describe images that already have tags.' } }, required: ['album'] }
  },
  {
    name: 'vemotion_set_drawing_pace',
    description: 'Change how fast a pixel grid (knitting-chart) draws itself stitch by stitch, and keep the composition in step — USE THIS instead of editing keyframes yourself. The server counts the stitches in drawOrder, sets the drawing time, keeps the grid on screen to the end, moves the layers that followed the drawing (e.g. a title) so they start at the last stitch, keeps the hold at the end (or sets holdSeconds), sets the video length, and saves in place. Give ONE of speedFactor (2 = twice as fast, 0.5 = half speed), secondsPerStitch (e.g. 0.05) or totalSeconds.',
    input_schema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string', description: 'The composition, from vemotion_list_compositions.' },
        layerId: { type: 'string', description: 'The grid layer — only needed when several grids draw themselves.' },
        speedFactor: { type: 'number', description: '2 = twice as fast, 0.5 = half as fast.' },
        secondsPerStitch: { type: 'number', description: 'e.g. 0.1 (the app\'s fastest) or 0.05.' },
        totalSeconds: { type: 'number', description: 'How long the whole drawing should take.' },
        holdSeconds: { type: 'number', description: 'Seconds after the last stitch before the video ends. Default: keep the current hold.' }
      },
      required: ['compositionId']
    }
  },
  {
    name: 'check_vemotion_composition',
    description: 'Run the exact gate vemotion_save_composition runs — wrong property names, keyframes on the video clock, text off the canvas, letterSpacing in pixels, formulas the renderer cannot evaluate — and return { ok, problems } WITHOUT saving anything. Pass `composition`, or `compositionId` to check a stored one. Use it to iterate on a draft before saving.',
    input_schema: {
      type: 'object',
      properties: {
        composition: { type: 'object', description: 'The CompositionData to check: { duration, fps, width, height, layers: [...] }.' },
        compositionId: { type: 'string', description: 'Check this saved composition instead.' }
      }
    }
  },
  {
    name: 'list_recordings',
    description: 'List audio recordings from the current user\'s audio portfolio AND their Contact-app recordings. The Contact-app entries here are ONLY the logged interactions that carry an audio file — for a contact\'s full interaction history use search_contacts then get_contact_logs, never this tool. Automatically uses the logged-in user\'s email. Returns recording metadata including titles, durations, tags, transcription status, `recordingId`, and `audioUrl`. Use this to find recordings before transcribing them. IMPORTANT: to transcribe or otherwise act on a recording returned here, pass its `audioUrl` field to transcribe_audio EXACTLY as returned — this always works. Use the returned `recordingId` verbatim if you use it at all; NEVER construct, guess, or derive a recordingId from a filename or timestamp. ALWAYS show the user the returned list (name, date, length, transcription status, recordingId) rather than only reporting how many were found — they need it to pick one. To transcribe several, make ONE transcribe_audio call per recording in the same turn, each with that recording\'s `audioUrl` and its `displayName` as `title`; they are transcribed one after another in the browser.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max recordings to return (default 20)' },
        query: { type: 'string', description: 'Optional search query to filter recordings by name, tags, or transcription text' }
      }
    }
  },
  {
    name: 'list_realtime_videos',
    description: 'List the current user\'s video recordings from their R2 bucket. Returns TWO kinds, distinguished by the `type` field on each result: (1) `type:"realtime"` — MP4s from RealtimeKit video/meeting sessions (stored under recordings/); (2) `type:"stream"` — Cloudflare Stream LIVE BROADCAST recordings synced into the SAME bucket under stream-recordings/, each carrying `title` (the meeting title), `duration` (seconds), `streamVideoId`, and `liveInputId`. Use this tool when the user asks about their "realtime recording", "realtime video", "video recording", "stream recording", "live stream recording", or "broadcast recording" — it covers all of them. DIFFERENT from list_recordings (which is for audio voice memos). Each user\'s videos live in their own R2 bucket; this tool automatically resolves the correct bucket/path from the logged-in user\'s config row — do not ask the user for a path. Each returned video has a permanent public `playUrl` — use it EXACTLY as returned; never construct, guess, or modify a recording URL/key, and never combine a session id with a timestamp from another entry. To embed a recording in a graph, create a `video` node with `path` = that exact `playUrl`. Do NOT route these recordings to delegate_to_video / Cloudflare Stream (they already have a permanent URL), and never hand the user terminal/wrangler/curl commands. TO TRANSCRIBE one of these: call transcribe_audio with `recordingKey` set to this result\'s `key` field (NOT its playUrl — the R2 public host sends no CORS header, so a browser fetch of playUrl is blocked). Combine with saveToGraph:true to turn a meeting or podcast recording straight into a knowledge graph.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max videos to return (default 20, sorted newest first)' }
      }
    }
  },
  {
    name: 'vemotion_save_composition',
    description: 'Save a Vemotion video composition to the user\'s cloud library. Vemotion is the layer-based video composer at vemotion.vegvisr.org. TWO USAGE MODES: (1) Pass `composition` — the full CompositionData object you assembled yourself (text / shape / math-shape / image / kg-shape / card layers with animations). Use this when you need custom styling. (2) Pass `albumName` — server-side shortcut that resolves the album to its real image keys and builds a default cross-fade slideshow (one image per slide). Use this when the user just wants a simple slideshow of an existing album. CREATE vs UPDATE: omit `compositionId` to create a NEW composition; pass `compositionId` to UPDATE that existing composition in place (versioned, keeps the same id). **To edit a composition the user already has, you MUST first call `vemotion_get_composition` to load its current layers, modify them in-context, then save back with the same `compositionId`.** Never rebuild a composition from memory and save without an id — that forks a new composition and silently drops the layers you forgot. Returns the compositionId and a URL to open/edit in the Vemotion app. Does NOT render to MP4 — the user renders from the editor.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short title shown in the user\'s Vemotion composition list (e.g. "Hello World intro", "Summer 2026 slideshow").' },
        compositionId: { type: 'string', description: 'UPDATE mode: id of an existing composition to overwrite in place (e.g. "comp_abc123"). Omit to create a new composition. Always pass this when editing a composition the user already has — load it first with vemotion_get_composition, then save back with this same id.' },
        composition: {
          type: 'object',
          description: 'Full Vemotion CompositionData. Required if albumName is NOT provided. Must include a non-empty layers array. duration / fps / width / height fall back to 5s / 30fps / 1280x720 if omitted.',
          properties: {
            duration: { type: 'number', description: 'Total duration in seconds. If omitted, derived from the maximum layer.startTime + layer.layerDuration, or 5.' },
            fps: { type: 'number', description: 'Frames per second. Default 30.' },
            width: { type: 'number', description: 'Canvas width in pixels. Default 1280.' },
            height: { type: 'number', description: 'Canvas height in pixels. Default 720.' },
            fontFamily: { type: 'string', description: 'Composition-level default font (e.g. "Inter", "Poppins", "Caveat"). Optional.' },
            meta: { type: 'object', description: 'Composition metadata: carousel slide markers (meta.carousel — what "Export slides" and Instagram carousel posting capture), audioTrack, description / tags / category / metaArea, editor guides, mm scale, projectGraphId. When editing, copy it unchanged from vemotion_get_composition. On an update (compositionId) keys you leave out are kept from the stored version; set a key to null to remove it.' },
            groups: { type: 'array', description: 'Layer groups. When editing, copy them unchanged from vemotion_get_composition.', items: { type: 'object' } },
            layers: {
              type: 'array',
              description: 'Ordered list of layers, back-to-front. Each layer needs id (string), type ("text"|"shape"|"math-shape"|"image"|"kg-shape"|"card"), position {x, y} = the TOP-LEFT of the layer box (not its centre), size {width, height}, properties (type-specific, using the renderer\'s names — text: text, fontSize, fontFamily, fontWeight, color, align, letterSpacing (em — a fraction of fontSize, e.g. 0.05, never pixels); shape: shape "rect"|"circle", color, borderRadius, strokeColor, strokeWidth; math-shape: xFormula, yFormula, stroke, strokeWidth, fill). Optional: startTime (s), layerDuration (s), animation { property: "opacity"|"offsetX"|"offsetY"|"scale"|"drawProgress"|"letterSpacing" (text), keyframes: [{time, value}] } with keyframe times measured from the layer\'s own startTime. A composition with other property names, keyframe times on the video clock, or text placed off the canvas is refused with a numbered list of what to fix.',
              items: { type: 'object' }
            }
          },
          required: ['layers']
        },
        albumName: { type: 'string', description: 'SHORTCUT mode: name of an existing Vemotion album. When set (and `composition` is omitted), the executor fetches the real image keys from the album server-side and builds a default 1280x720 cross-fade slideshow — one image per slide. No LLM is involved in the fetch. Use for simple "slideshow of my X album" requests. Skip this and use `composition` for custom styling.' },
        secondsPerImage: { type: 'number', description: 'Seconds each image is fully visible in albumName-shortcut mode (default 3). Ignored when `composition` is provided.' },
        transitionSeconds: { type: 'number', description: 'Cross-fade duration in albumName-shortcut mode (default 0.5). Ignored when `composition` is provided.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Usually auto-forwarded by the chat client; omit unless calling manually.' }
      },
      required: ['name']
    }
  },
  {
    name: 'vemotion_get_composition',
    description: 'Load a saved Vemotion composition by id and return its FULL current CompositionData (all layers, exactly as stored). This is the read half of non-destructive editing. ALWAYS call this before editing a composition the user already has ("add an animation to that video", "make the slides longer", "remove the text", "tweak the composition you just made"). Workflow: vemotion_get_composition(compositionId) → modify the returned layers in-context → vemotion_save_composition with the SAME compositionId to update in place. Do NOT reconstruct a composition from memory — read it first so no layers are lost.',
    input_schema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string', description: 'Id of the composition to load (e.g. "comp_abc123"). This is the id returned by a prior vemotion_save_composition or shown in the editor URL.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client; omit unless calling manually.' }
      },
      required: ['compositionId']
    }
  },
  {
    name: 'vemotion_refit_composition',
    description: 'Reformat a Vemotion composition for a new canvas aspect ratio (e.g. 1280x720 landscape → 1080x1080 Instagram Square → 1080x1920 Reels). Server-side transformation — the Vemotion worker runs the canonical refit algorithm (src/lib/refit.ts); zero LLM in the math. Use whenever the user asks to "make this for Instagram", "version this for Reels", "square version", "vertical version", etc. Provide EXACTLY ONE of `compositionId` (refit a saved composition; owner check applies) or `composition` (refit an inline body). Mode `fill` is the default for most reformats. If `name` is provided, the result is saved as a NEW composition and `compositionId` is returned; if `name` is omitted, the refit composition body is returned inline (use for chaining downstream without persisting).',
    input_schema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string', description: 'Refit a saved composition by id. Provide this OR composition, not both.' },
        composition: { type: 'object', description: 'Refit an inline CompositionData body. Provide this OR compositionId, not both. Must include width, height, layers[].' },
        targetWidth: { type: 'number', description: 'New canvas width in pixels (e.g. 1080 for Square/Reels, 1920 for FHD landscape).' },
        targetHeight: { type: 'number', description: 'New canvas height in pixels (e.g. 1080 for Square, 1920 for Reels, 1080 for FHD landscape).' },
        mode: { type: 'string', enum: ['fit', 'fill', 'stretch'], description: 'fit = uniform scale + letterbox bars (nothing clipped). fill = uniform scale + centred offset, edges may clip (DEFAULT for most reformats). stretch = non-uniform scale, no clip but distorts circles/text.' },
        name: { type: 'string', description: 'Optional. If provided, saves the refit result as a new composition under this name and returns its id. If omitted, returns the refit composition body inline without saving (useful when chaining).' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      },
      required: ['targetWidth', 'targetHeight', 'mode']
    }
  },
  {
    name: 'vemotion_list_compositions',
    description: 'List the logged-in user\'s saved Vemotion compositions (their personal cloud library — NOT a knowledge graph). Use this whenever the user wants to FIND, search, browse, or pick one of their existing compositions ("find a composition about X", "what compositions do I have", "open my vegvisr video", "list my videos"). Vemotion compositions are NOT stored in knowledge graphs — do NOT use search_graphs/read_graph for them; this is the correct tool. Each item returns compositionId, name, updatedAt, duration, dimensions, layerCount and an editorUrl. Optionally pass `query` to filter by name (case-insensitive substring) when the user is looking for a specific topic. After finding the one they mean, load its full content with vemotion_get_composition.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional case-insensitive substring to filter compositions by name (e.g. "vegvisr"). Omit to list all.' },
        limit: { type: 'number', description: 'Max compositions to return (1-200). Default 50.' },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      }
    }
  },
  {
    name: 'vemotion_generate_structure',
    description: 'Generate a Vemotion composition from REAL, computed geometry — for parametric technical structures that a language model cannot draw accurately by hand. The Vemotion worker runs the deterministic math server-side and returns a fully rendered composition. Use this INSTEAD of assembling math-shape formulas yourself whenever the user asks for one of the supported structures — hand-written parametric formulas produce noise, not real geometry. Supported structureType: "geodesic-dome" (animated icosahedron wireframe dome that builds triangle-by-triangle, split-view strut-dimensions panel, true mm lengths) and "vastu-mandala" (Hindu-temple Vastu Purusha Mandala floor plan — the N×N pada grid with the central Brahmasthana/Garbhagriha, concentric zones, diagonals, cardinal directions, and a pada-dimensions panel in mm). The result is saved to the user\'s cloud library; returns the compositionId, an editorUrl to open it, and a summary. Pass `compositionId` to overwrite an existing composition in place. Does NOT render to MP4 — the user renders from the editor.',
    input_schema: {
      type: 'object',
      properties: {
        structureType: { type: 'string', enum: ['geodesic-dome', 'vastu-mandala'], description: 'Which parametric structure to generate. "geodesic-dome" = geodesic dome wireframe; "vastu-mandala" = Hindu temple Vastu Purusha Mandala floor plan. Default "geodesic-dome".' },
        name: { type: 'string', description: 'Title shown in the user\'s Vemotion list. If omitted, a default name is generated from the parameters.' },
        compositionId: { type: 'string', description: 'UPDATE mode: id of an existing composition to overwrite in place (e.g. "comp_abc123"). Omit to create a new one.' },
        params: {
          type: 'object',
          description: 'Structure parameters. Only the params for the chosen structureType are used; the rest are ignored.',
          properties: {
            frequency: { type: 'number', description: '[geodesic-dome] Geodesic frequency (icosahedron subdivision, 1-8). Higher = more triangles / smoother. Default 4. A request for a very high frequency like "24V" should still use 4-6 here — the geometry stays visually equivalent at screen scale while remaining legible.' },
            diameterMeters: { type: 'number', description: '[geodesic-dome] Dome diameter in metres (default 8, i.e. ~50 m² footprint).' },
            animationStyle: { type: 'string', enum: ['triangle-by-triangle', 'band', 'all-at-once'], description: '[geodesic-dome] How the dome builds on screen. "triangle-by-triangle" (default) reveals one triangle at a time; "band" reveals a whole latitude ring at once; "all-at-once" fades the full mesh in. Ignored when spin is true.' },
            spin: { type: 'boolean', description: '[geodesic-dome] When true, renders a rotating 3D wireframe dome (a lat/long globe orbiting about its vertical axis) instead of the static icosahedron mesh. Use when the user wants to "see it in 3D", "rotate", "spin", or "orbit" the dome. The rotating mode has no strut-dimension tables. Default false.' },
            orbitSeconds: { type: 'number', description: '[geodesic-dome, spin only] Seconds for one full revolution (2-60). Default 8. Sets the composition duration.' },
            gridN: { type: 'number', description: '[vastu-mandala] Grid size N (4-9). 8 = Manduka (64 padas, most common for temples), 9 = Paramasayika (81 padas). Default 8.' },
            sideMeters: { type: 'number', description: '[vastu-mandala] Temple side length in metres (default 9). Sets the pada size (side ÷ N) shown in mm.' },
            showEnclosures: { type: 'boolean', description: '[vastu-mandala] When true (default), draws the concentric zone belts (Paiśācika / Mānuṣa / Daivika / Brahma).' },
            showDiagonals: { type: 'boolean', description: '[vastu-mandala] When true (default), draws the mandala\'s corner-to-corner diagonals.' },
            splitView: { type: 'boolean', description: 'When true (default), the structure sits on the left and a dimensions panel on the right.' },
            showDimensions: { type: 'boolean', description: 'When true (default), draws the dimension panel, mm labels and annotations. Requires splitView.' },
            width: { type: 'number', description: 'Canvas width px (default 1280).' },
            height: { type: 'number', description: 'Canvas height px (default 720).' },
            fps: { type: 'number', description: 'Frames per second (default 30).' }
          }
        },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client; omit unless calling manually.' }
      }
    }
  },
  {
    name: 'get_carousel_reference',
    description: 'Get the Instagram-carousel cookbook — the slide templates supported by vemotion_create_carousel (cover / statement / word-parts / pronunciation / ritual / outro) with the content fields each template uses, the default "ponemer" brand profile (colors, fonts, @tor.arne.have handle, ponemer.vegvisr.org site), and authoring guidance (slide order, text lengths, Devanagari support). Call this BEFORE calling vemotion_create_carousel.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'vemotion_create_carousel',
    description: 'Create an Instagram carousel as a Vemotion composition — a set of branded 1080×1350 (4:5) slides the user exports as a PNG set and posts as a carousel. The Vemotion worker lays every slide out DETERMINISTICALLY from templates server-side; you supply CONTENT only (headings, body text, word-part items, Devanagari strings) — never coordinates or layer JSON. Each slide becomes one second of the composition with meta.carousel capture markers; the user opens the editorUrl, reviews, and clicks "Export slides (PNG set)" to download one PNG per slide. Default brand profile is "ponemer" (Tor Arne\'s phoneme series: cream/sand/burnt-orange palette, Playfair Display + Poppins + Noto Sans Devanagari, byline "Tor Arne Håve", handle "@tor.arne.have", site "ponemer.vegvisr.org") — pass `brand` only to override parts of it. Call get_carousel_reference first for the template catalogue. Max 10 slides (Instagram limit). Pass `compositionId` to regenerate an existing carousel in place.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Composition title shown in the user\'s Vemotion list, also used (slugified) as the exported PNG filename base (e.g. "avahana-ha-lydreisen" → avahana-ha-lydreisen-01.png).' },
        compositionId: { type: 'string', description: 'UPDATE mode: id of an existing carousel composition to overwrite in place. Omit to create a new one.' },
        slides: {
          type: 'array',
          description: 'The carousel slides in order (1-10). Each slide picks a template and fills only that template\'s content fields — see get_carousel_reference. Fields: template ("cover"|"statement"|"word-parts"|"pronunciation"|"ritual"|"outro"), kicker (small uppercase label), heading, body, devanagari (Devanagari-script string), latin (transliteration, pronunciation template), phonetic (e.g. "aa-VAA-ha-na"), note (accent-colored aside), items (word-parts template: up to 4 of {term, gloss}).',
          items: { type: 'object' }
        },
        description: { type: 'string', description: 'Optional composition meta.description (what the carousel is about, for future agents).' },
        brand: {
          type: 'object',
          description: 'Optional partial override of the ponemer brand profile. Any field omitted keeps the default. colors: {bg, bgAlt, card, ink, body, accent, dark, light, lightBody, muted} hex strings. fonts: {serif, sans, devanagari} font family names. byline / handle / site: strings.',
          properties: {
            colors: { type: 'object' },
            fonts: { type: 'object' },
            byline: { type: 'string' },
            handle: { type: 'string' },
            site: { type: 'string' }
          }
        },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client; omit unless calling manually.' }
      },
      required: ['name', 'slides']
    }
  },
  {
    name: 'upload_audio',
    description: 'Upload a sound/audio file to the user\'s voice storage (R2 hallo-vegvisr-voice via voice-worker) and get back a permanent audioUrl. Accepts base64 audio bytes OR a sourceUrl to fetch the bytes from. Supported: WAV, MP3, M4A, FLAC, OGG, WebM. Returns { objectKey, audioUrl, size, contentType }. Use the returned audioUrl to embed the sound (an `audio` node), transcribe it (transcribe_audio), or send it as a voice chat message. NOT for images (use /upload-image) or realtime/meeting recordings (those already have permanent playUrls).',
    input_schema: {
      type: 'object',
      properties: {
        base64: { type: 'string', description: 'Base64-encoded audio bytes. Provide this OR sourceUrl.' },
        sourceUrl: { type: 'string', description: 'HTTPS URL to fetch the audio bytes from. Provide this OR base64.' },
        mediaType: { type: 'string', description: "Audio MIME type, e.g. 'audio/mpeg', 'audio/mp4', 'audio/wav'. Default: audio/mpeg." },
        filename: { type: 'string', description: 'Original file name, e.g. note.m4a.' },
        chatId: { type: 'string', description: 'Optional grouping id (becomes the object-key prefix). Default: "agent".' },
        messageId: { type: 'string', description: 'Optional id. Default: a random uuid.' }
      }
    }
  },
  {
    name: 'upload_portfolio_recording',
    description: 'Upload a sound recording to the user\'s Audio Portfolio (the one shown in the vegvisr-frontend AudioPortfolio view). Does the same 2-step the frontend does: (1) uploads the bytes to audio.vegvisr.org (R2), (2) registers the metadata via audio-portfolio-worker /save-recording. After this, the recording appears in the Audio Portfolio and via list_recordings. Accepts base64 audio bytes OR a sourceUrl. Supported: WAV, MP3, M4A, FLAC. This is DIFFERENT from upload_audio (which is chat-voice / voice-worker) — use THIS one for the audio portfolio.',
    input_schema: {
      type: 'object',
      properties: {
        base64: { type: 'string', description: 'Base64-encoded audio bytes. Provide this OR sourceUrl.' },
        sourceUrl: { type: 'string', description: 'HTTPS URL to fetch the audio bytes from. Provide this OR base64.' },
        filename: { type: 'string', description: 'File name incl. extension, e.g. interview.m4a. Determines the audio format.' },
        displayName: { type: 'string', description: 'Optional display name (defaults to filename without extension).' },
        category: { type: 'string', description: "Optional category, e.g. 'Norwegian Transcription', 'Interview'. Default 'other'." },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional extra tags.' },
        duration: { type: 'number', description: 'Optional duration in seconds.' }
      }
    }
  },
  {
    name: 'transcribe_audio',
    description: 'Transcribe an audio file. THREE input routes, pick by where the recording came from: (1) AUDIO PORTFOLIO / CONTACT-APP recordings — pass the `audioUrl` copied EXACTLY from a list_recordings result; this always works. (2) REALTIME / MEETING / PODCAST recordings from list_realtime_videos — pass that result\'s `key` as `recordingKey` (NOT its playUrl; the R2 public host sends no CORS header, so a browser fetch of playUrl is blocked and transcription fails before it starts — passing recordingKey routes it through the realtime worker instead). Passing the realtime playUrl as audioUrl also works, it is rewritten automatically, but recordingKey is the reliable form. (3) A `recordingId`, but ONLY the exact string returned by list_recordings (an audio-portfolio id or `contactlog:<id>`) — NEVER construct, guess, or derive a recordingId from a filename or timestamp. Automatically uses the logged-in user\'s email for portfolio lookups. Returns the transcription text. Use saveToGraph to create a graph with the transcription as a fulltext node directly — this saves directly without sending the full text through the LLM, so it is much faster for large transcriptions. ALWAYS use saveToGraph:true when the user asks to transcribe and save/create a graph.',
    input_schema: {
      type: 'object',
      properties: {
        recordingId: { type: 'string', description: 'The EXACT recordingId string from a list_recordings result (audio-portfolio id or `contactlog:<id>`). Do NOT invent or derive one from a filename/timestamp. Prefer passing audioUrl instead.' },
        audioUrl: { type: 'string', description: 'Direct URL to the audio file — copy the `audioUrl` field from a list_recordings result verbatim. This is the preferred, most reliable input for audio-portfolio and Contact-app recordings.' },
        recordingKey: { type: 'string', description: 'For REALTIME / MEETING / PODCAST recordings: the exact `key` field from a list_realtime_videos result (e.g. "recordings/podcast-2026-08-11-2130.webm"). Use this instead of that result\'s playUrl — the R2 public host does not send CORS headers, so the browser cannot fetch playUrl to decode it. Copy the key verbatim; never construct one.' },
        asUser: { type: 'string', description: 'Superadmin only: the email whose R2 bucket holds the recording, when transcribing another user\'s realtime recording.' },
        service: { type: 'string', enum: ['openai', 'cloudflare'], description: 'Transcription service. Default: openai (higher quality)' },
        language: { type: 'string', description: 'Language code hint (e.g. "en", "no"). Improves accuracy.' },
        saveToPortfolio: { type: 'boolean', description: 'If true and recordingId provided, save transcription text back to portfolio metadata. Default: false' },
        saveToGraph: { type: 'boolean', description: 'If true, after transcription the frontend creates a new graph with the transcription as a fulltext node directly (no LLM round-trip). Default: false' },
        graphTitle: { type: 'string', description: 'Title for the new graph when saveToGraph is true. Auto-generated from recording name if not provided.' },
        title: { type: 'string', description: 'Human-readable name of THIS recording (copy `displayName` from the list_recordings result). Used to label the transcription message and its node. Always pass it when transcribing several recordings, otherwise every node is titled from an opaque filename.' }
      }
    }
  },
  {
    name: 'save_transcript_to_graph',
    description: 'Save LONG TEXT that is held in the USER\'S BROWSER into a fulltext node — either a transcript produced on their device OR a wall of text they pasted into the chat. In both cases the body is deliberately NOT sent to you: you only ever see a stand-in carrying a handle like `[transcript:tx_1]` ("**Audio Transcription**" for a recording, "**Long pasted text**" for a paste). Use this tool to place it; it instructs the browser to write its stored copy straight to the knowledge graph, so the text never passes through you and cannot time the turn out. NEVER ask the user to paste the text again, never try to retype it from the preview, and never route it through delegate_to_kg or create_node — those carry the body through you, which is exactly what fails on a long transcript. Pass `graphId` to append to an existing graph (use the graph the conversation is working in), or omit it to create a new one.',
    input_schema: {
      type: 'object',
      properties: {
        transcriptId: { type: 'string', description: 'The handle shown in the transcription message, e.g. "tx_1". Omit to use the most recent transcript.' },
        graphId: { type: 'string', description: 'Existing graph to append the node to. Omit to create a new graph.' },
        graphTitle: { type: 'string', description: 'Title for the new graph (only used when graphId is omitted).' },
        nodeLabel: { type: 'string', description: 'Label for the fulltext node, e.g. "# Samtale med Arild Hafstad". Defaults to the recording name.' }
      }
    }
  },
  {
    name: 'analyze_node',
    description: 'Analyze semantic content of a single knowledge graph node using Claude. Returns sentiment, importance weight (0-1), keywords, and a brief summary. Optionally stores results in node metadata.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph containing the node' },
        nodeId: { type: 'string', description: 'The node to analyze' },
        analysisType: {
          type: 'string',
          enum: ['sentiment', 'keywords', 'weight', 'summary', 'all'],
          description: 'What to analyze. Default: "all"'
        },
        store: {
          type: 'boolean',
          description: 'If true, store results in node.metadata.analysis. Default: false'
        }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'analyze_graph',
    description: 'Analyze all nodes in a knowledge graph using Claude. Returns graph-level sentiment, topic clusters, node importance rankings, and an overall summary. Best for understanding the full meaning of a graph.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph to analyze' },
        store: {
          type: 'boolean',
          description: 'If true, store per-node weights in each node metadata. Default: false'
        }
      },
      required: ['graphId']
    }
  },
  {
    name: 'who_am_i',
    description: 'Get the current logged-in user\'s profile information including email, role, bio, branding, profile image, and configured API keys. No parameters needed — automatically uses the current user context. The bio field contains the user\'s full biography — always output it verbatim when asked.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'admin_set_user_role',
    description: "Change the role of a user who is ALREADY registered. admin_register_user does NOT change the role of an existing account — it completes the profile and leaves the ranking alone — so this is the only way to re-rank someone. Superadmin cannot be granted here, and a user who already IS Superadmin cannot be changed. Superadmin caller only. Use for \"make X an Admin\", \"change X's role\". This is the PLATFORM role only: for a role inside a World (secretary, treasurer, board member of nibi.no …) use set_world_member_roles instead.",
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'The registered user to change.' },
        role: {
          type: 'string',
          enum: ['Admin', 'ViewOnly', 'Subscriber', 'user', 'Realtime'],
          description: 'The new role. Superadmin is deliberately absent.'
        }
      },
      required: ['email', 'role']
    }
  },
  {
    name: 'admin_register_user',
    description: 'Register a new user in the Vegvisr platform. Superadmin only. Creates a user record with email, name, phone, role, and optional postal address fields. The new user can then log in via magic link at login.vegvisr.org using their email. Returns the generated user_id (never the login token). Use for "add/create/register a new user". To change contact fields (phone, address, etc.) on a member who ALREADY HAS an account without touching their role, use update_member_info instead — it reads more clearly for that case and refuses if the account does not exist yet.',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'Email address for the new user (required)'
        },
        name: {
          type: 'string',
          description: 'Full name of the new user (optional)'
        },
        phone: {
          type: 'string',
          description: 'Phone number for the new user (optional). Marked verified immediately — a phone you set here can sign in by SMS right away and lets this person be added to a chat group without delay.'
        },
        address: { type: 'string', description: 'Address line (optional)' },
        street: { type: 'string', description: 'Street or road name (optional)' },
        postal_code: { type: 'string', description: 'Postal code (optional)' },
        place: { type: 'string', description: 'Postal place/locality (optional)' },
        city: { type: 'string', description: 'City/municipality (optional)' },
        country: { type: 'string', description: 'Country (optional)' },
        role: {
          type: 'string',
          enum: ['Admin', 'user', 'Subscriber', 'Superadmin'],
          description: 'Role to assign. Default: "Admin"'
        },
        group_tags: {
          type: 'string',
          description: 'Which group(s) this person belongs to, as space-separated #TAGS — the same convention metaArea uses on a graph, e.g. "#IIBA #DEMO". Supplying it on an existing user replaces their tags; omitting it leaves them alone.'
        }
      },
      required: ['email']
    }
  },
  {
    name: 'update_member_info',
    description: 'Update contact info — phone, address, street, postal code, place, city, country, name — for a member who is ALREADY REGISTERED. Only touches the fields you supply; leaves everything else, including role and group tags, untouched. Fails with a clear error if the email is not registered (use admin_register_user to create the account first — that tool also accepts these same fields). Does NOT change role — use admin_set_user_role for that. Superadmin only. Use for "add/update/change the phone number/address/country/etc. for an existing member".',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'Email address of the already-registered member to update (required)'
        },
        name: { type: 'string', description: "The member's full name (optional)" },
        phone: { type: 'string', description: 'Phone number (optional). Marked verified immediately if it is new or different from what was on file — a phone you set here can sign in by SMS right away and lets this member be added to a chat group without delay.' },
        address: { type: 'string', description: 'Address line (optional)' },
        street: { type: 'string', description: 'Street or road name (optional)' },
        postal_code: { type: 'string', description: 'Postal code (optional)' },
        place: { type: 'string', description: 'Postal place/locality (optional)' },
        city: { type: 'string', description: 'City/municipality (optional)' },
        country: { type: 'string', description: 'Country (optional)' }
      },
      required: ['email']
    }
  },
  {
    name: 'store_user_api_key',
    description: 'Store (or replace) an encrypted provider API key for a user. The key is encrypted server-side (AES-256-GCM) by the user-keys-worker and never stored in plaintext. By default the key is stored for the CURRENT logged-in user (self-service). To store a key on behalf of ANOTHER user, pass that user\'s email as `targetEmail` — this requires the caller to be Superadmin and will be rejected otherwise. Re-storing the same provider overwrites the previous key. Use this when the user asks to add, set, save, or update their (or another user\'s) OpenAI / Anthropic / Google / Grok / Perplexity / Proff API key. Never echoes the key value back.',
    input_schema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          enum: ['openai', 'anthropic', 'google', 'grok', 'perplexity', 'proff'],
          description: 'Which provider the key belongs to (required).'
        },
        apiKey: {
          type: 'string',
          description: 'The API key value to store (required). E.g. "sk-..." for OpenAI, "sk-ant-..." for Anthropic. Encrypted at rest; never returned to clients.'
        },
        targetEmail: {
          type: 'string',
          description: 'Optional. Email of the user to store the key FOR. Omit to store for the current user. If set to a different user than the caller, the caller must be Superadmin.'
        },
        keyName: {
          type: 'string',
          description: 'Optional friendly name for the key, e.g. "Production OpenAI Key".'
        }
      },
      required: ['provider', 'apiKey']
    }
  },
  {
    name: 'remove_user_api_key',
    description: 'Delete a stored provider API key. By default removes the key for the CURRENT logged-in user. To remove a key for ANOTHER user, pass that user\'s email as `targetEmail` — this requires the caller to be Superadmin. Idempotent: succeeds even if no such key existed. Use this when the user asks to remove, delete, revoke, or clear a stored provider API key. To see which keys are configured, use who_am_i.',
    input_schema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          enum: ['openai', 'anthropic', 'google', 'grok', 'perplexity', 'proff'],
          description: 'Which provider key to delete (required).'
        },
        targetEmail: {
          type: 'string',
          description: 'Optional. Email of the user whose key to remove. Omit for the current user. If different from the caller, the caller must be Superadmin.'
        }
      },
      required: ['provider']
    }
  },
  {
    name: 'add_email_destination',
    description: 'OUTBOUND ONLY — permission to SEND to an address. Adds the address to the account-wide verified-destination list so env.EMAIL.send() is allowed to deliver to it; Cloudflare mails it a verification link, and sends fail until a human clicks that link. THIS TOOL CREATES NO FORWARDING AND NO ROUTING RULE. Mail sent TO the address is completely unaffected by this call. Use it ONLY for: "allow sending to X", "add a destination", "register a recipient", or after a send fails with "destination not verified". DO NOT use it for "forward X to Y", "set up privacy@<domain>", "make an inbox", or any request about mail ARRIVING — inbound forwarding is provision_world_email, which is the ONLY tool that creates a routing rule. Registering an address on a domain you are trying to receive mail on is a wasted call: the verification mail goes to a mailbox that does not exist yet, so it can never be verified. Also different from add_email_account, which registers a SENDER (From: address) in the user\'s profile.',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'The recipient email address to register as a verified destination (required). E.g., "post@universi.no". Cloudflare will send a verification email to this address.'
        }
      },
      required: ['email']
    }
  },
  {
    name: 'list_email_accounts',
    description: 'List the user\'s configured SENDER email accounts (the addresses they can use as From: when calling send_email). Optionally filter to a single address with the `email` parameter — useful for "is this address already configured?" checks before calling add_email_account. THIS IS THE CANONICAL SOURCE for "does sender email X exist?" questions. DO NOT use db_query against the `config` table to answer this — sender accounts live inside the `data` JSON blob at `data.settings.emailAccounts[]`, and direct SQL on `config.email` returns the user\'s LOGIN email, not their sender list. The returned list contains the bare metadata (no passwords).',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'Optional. If provided, returns only the matching account (or empty list if not configured). If omitted, returns all sender accounts for the user.'
        }
      },
      required: []
    }
  },
  {
    name: 'add_email_account',
    description: 'Add a new sender email account to the user\'s profile so it can be used by send_email. For @vegvisr.org addresses, no password is needed — the email is sent via Cloudflare Email Service automatically. For Gmail addresses, an app password is required (the user generates one at https://myaccount.google.com/apppasswords). For a domain that lives in a DIFFERENT Cloudflare account (e.g. a customer domain onboarded for Cloudflare Email Sending in their own account), use accountType "cf-email-service". The Cloudflare token and account id stored for that domain by set_world_credentials are reused automatically, so do NOT ask the user for a token or an account id — pass only email, accountType and (for an operator) forUserEmail. Use this when the user asks to add, register, or configure a new From address. Dedupes by email — fails clearly if the address is already configured (use set_email_password to change an existing one).',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'The email address to register as a sender (required). E.g., "noreply@vegvisr.org", "torarnehave@vegr.ai", or "you@gmail.com".'
        },
        name: {
          type: 'string',
          description: 'Optional human-readable display name for the account, e.g. "Vegvisr no-reply".'
        },
        isDefault: {
          type: 'boolean',
          description: 'Make this the default sender account when send_email is called without an explicit fromEmail. Default: false.'
        },
        accountType: {
          type: 'string',
          enum: ['smtp', 'gmail', 'cf-email-service'],
          description: 'Sender backend. "smtp" routes through the Cloudflare Email Service binding (vegvisr.org and other domains in THIS Cloudflare account — no password needed). "gmail" routes through Gmail SMTP (requires appPassword). "cf-email-service" routes through the Cloudflare Email Service REST API for a domain onboarded in a DIFFERENT Cloudflare account (requires cfAccountId + an Email Sending API token in appPassword). If omitted, defaults to "gmail" for @gmail.com addresses and "smtp" otherwise.'
        },
        cfAccountId: {
          type: 'string',
          description: 'REQUIRED for accountType "cf-email-service": the Cloudflare account id that owns the sending domain (e.g. the customer account where the domain is onboarded for Email Sending). Ignored for other account types.'
        },
        appPassword: {
          type: 'string',
          description: 'The account secret, stored server-side and never returned. For "gmail": a Gmail app password (required). For "cf-email-service": OMIT IT — the Cloudflare token already stored for the sender\'s domain by set_world_credentials is reused automatically, and cfAccountId is filled in from the same place. Only pass it to override that stored token. Never needed for "smtp". Do not ask the user to paste a secret into the chat.'
        },
        forUserEmail: {
          type: 'string',
          description: 'OPERATOR USE (Superadmin only). Configure this sender in ANOTHER user\'s profile instead of your own — pass the target user\'s login email (e.g. "iamazing.page@gmail.com"). Omit to add to your own profile. A non-Superadmin caller passing this gets an error.'
        }
      },
      required: ['email']
    }
  },
  {
    name: 'set_email_password',
    description: 'Set or update the secret (and optionally the backend) on an EXISTING sender email account in the user\'s profile. Use this when the user pastes a secret for an address that is ALREADY configured (add_email_account refuses to touch an existing account; this updates it in place). Finds the account by email and stores the new secret server-side (never returned). Can also CONVERT the sender to another backend in the same call — e.g. upgrade an "smtp" sender to "cf-email-service" by passing accountType="cf-email-service" + cfAccountId + the Cloudflare Email Sending API token as appPassword. After this, send_email from that address works.',
    input_schema: {
      type: 'object',
      properties: {
        email: {
          type: 'string',
          description: 'The existing sender email address to set the secret on (required). E.g. "post@universi.no".'
        },
        appPassword: {
          type: 'string',
          description: 'The secret to store (required). For gmail: a Gmail app password (https://myaccount.google.com/apppasswords). For cf-email-service: a Cloudflare API token with "Email Sending: Edit". Stored server-side, never returned.'
        },
        accountType: {
          type: 'string',
          enum: ['smtp', 'gmail', 'cf-email-service'],
          description: 'Optional. Change the sender backend at the same time. Omit to keep the current type. Set to "cf-email-service" to route the sender through the Cloudflare Email Service REST API (requires cfAccountId).'
        },
        cfAccountId: {
          type: 'string',
          description: 'Required when setting accountType to "cf-email-service": the Cloudflare account id that owns the sending domain.'
        },
        forUserEmail: {
          type: 'string',
          description: 'OPERATOR USE (Superadmin only). Set the password on ANOTHER user\'s existing sender instead of your own — pass the target user\'s login email. Omit to target your own profile. A non-Superadmin caller passing this gets an error.'
        }
      },
      required: ['email', 'appPassword']
    }
  },
  {
    name: 'set_world_email_template',
    description: 'Create or update a World\'s branded email template (and optional brand) for a purpose + language. Stores it in the World\'s Knowledge Graph — the SSOT — in the graph tagged metaArea "#EMAIL-<domain>" (created on first use, found by that tag afterwards; universi.no and vegr.ai already have one), which email-worker reads at send time to brand transactional emails (e.g. the magic-link login) as the World instead of Vegvisr. Use when a World Founder wants their login/meeting emails to look like their own World. The body is HTML with {placeholders}: system vars {magicLink}, {expiryMinutes}, {meetingId}; brand vars {brandName}, {brandLogo}, {brandAccent}, {brandFromName}, {brandFooter}. Keep templates variables-only — no conditionals. For purpose "login" the subject and body are OPTIONAL: omit both to use the built-in login template (Norwegian or English, logo row only when the brand has a logo) — prefer this over writing HTML. Run the World Email Template wizard (system prompt) to collect the brand first. Pass `signature` to store an email signature — several per World, selected by name at send time; a signature-only call needs no purpose. Superadmin, or the World Founder of that domain.',
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "universi.no". Determines both the sender World and the template graph (tagged #EMAIL-<domain>).' },
        purpose: { type: 'string', description: 'Which email this template is for, e.g. "login" (magic-link sign-in) or "meeting" (meeting invite).' },
        language: { type: 'string', description: 'ISO language code, e.g. "no" or "en". Defaults to "no".' },
        subject: { type: 'string', description: 'Email subject line. May contain {placeholders}. Optional for purpose "login" (built-in default).' },
        body: { type: 'string', description: 'Email body as HTML with {placeholders}. Reference the link via {magicLink} and brand via {brandName}/{brandLogo}/{brandAccent}. Omit for purpose "login" to use the built-in template.' },
        brand: {
          type: 'object',
          description: 'Optional. The World\'s email brand — upserts an email-brand node that templates pull from.',
          properties: {
            name: { type: 'string', description: 'Brand/World display name, e.g. "Universi".' },
            logo: { type: 'string', description: 'Logo image URL.' },
            accent: { type: 'string', description: 'Accent color, hex e.g. "#0f2a43" — or "auto" to pick a colour from the logo (imgix palette) that white button text is readable on (WCAG 4.5:1). The chosen colour is returned in accent_pick.' },
            fromName: { type: 'string', description: 'Display From name.' },
            fromEmail: { type: 'string', description: "The address this World's mail is SENT from, e.g. \"post@universi.no\". Must be an email account configured (with a credential) on the World founder's profile — or, for a platform domain, on the System Owner's. When omitted, email-worker infers a sender from the account list, which often picks the wrong address." },
            footer: { type: 'string', description: 'Footer line, e.g. "Universi AS · universi.no".' }
          }
        },
        signature: {
          type: 'object',
          description: 'Optional. Upserts an email-signature node — the block appended at the bottom of a sent email. A World can hold several (a person, a role, a short one) and a send picks one by name; the brand\'s `footer` is a different thing, one line per World. Pass this ALONE, with no purpose, to add a signature without touching any template.',
          properties: {
            name: { type: 'string', description: 'The selector a send uses, lowercase letters/digits/hyphens, e.g. "tor-arne". Unique within this World. Matching is exact — "none" is reserved and means "append no signature".' },
            html: { type: 'string', description: 'The signature block as HTML. May use {placeholders} and the brand vars {brandName}/{brandAccent}/{brandLogo}.' },
            language: { type: 'string', description: 'ISO code, e.g. "no". Optional — a send prefers a signature whose language matches.' },
            isDefault: { type: 'boolean', description: 'Use this when a send names no signature. At most one per language; setting it clears the flag on the others.' },
            senderEmail: { type: 'string', description: 'Optional. Restricts this signature to one sending address, e.g. "post@nibi.no", so a World with two senders does not sign both the same way.' },
            personName: { type: 'string', description: 'Who it is, e.g. "Tor Arne Håve". Only used to make the node readable in the editor.' },
            title: { type: 'string', description: 'Their role, e.g. "Systemeier".' },
            phone: { type: 'string', description: 'Contact number, if the signature shows one.' }
          },
          required: ['name', 'html']
        }
      },
      required: ['domain']
    }
  },
  {
    name: 'get_world_email_templates',
    description: 'Show a World\'s e-mail setup as it is NOW: every template (purpose, language, subject, HTML), the brand, the signatures, and whether the login e-mail actually uses the World\'s template — it only does when the World Founder has a sender account with a stored credential; otherwise members get the built-in Vegvisr login e-mail. Read this before changing a World\'s templates. Reads the graph tagged #EMAIL-<domain>, the same one email-worker reads. Superadmin, or the World Founder of that domain.',
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "sodesign.no".' }
      },
      required: ['domain']
    }
  },
  {
    name: 'preview_world_email_template',
    description: 'Render one of a World\'s e-mail templates exactly as email-worker would deliver it — brand values filled in, an example link in place of {magicLink} — and send NOTHING. Defaults to the login e-mail. Use after set_world_email_template, or before removing one, so the user sees the real text. Reports unfilled placeholders and whether the login e-mail is in use. Superadmin, or the World Founder of that domain.',
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "sodesign.no".' },
        purpose: { type: 'string', description: 'Template purpose. Default "login".' },
        language: { type: 'string', description: 'ISO code. Default "no"; falls back the way the login e-mail does.' }
      },
      required: ['domain']
    }
  },
  {
    name: 'compose_world_mcp_setup_email',
    description: 'Compose the e-mail that tells a World founder or member how to connect Claude to the VEGR.AI MCP server (https://knowledge.vegvisr.org/mcp). ALWAYS use this instead of writing that e-mail yourself. It addresses the e-mail to the account that is actually founder/member of the World, names that account in the text ("you sign in with your mobile number; that puts you in account <email>"), and refuses when the account is not founder/member (the MCP server would refuse them) or cannot be signed in to by SMS. Sends NOTHING: it returns to, subject and html. Show them to the user and, on their yes, call send_email with exactly that to, subject and html. Template: built-in (Norwegian/English), or the sender World\'s own "mcp-setup" template (set_world_email_template purpose "mcp-setup"; it must contain {signinEmail}; placeholders {name} {signinEmail} {phoneMasked} {worldDomain} {worldName} {mcpUrl} {roleText}). Superadmin only. Code-hardcoded (not in registry).',
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World the person will work in, e.g. "vitalinnsikt.no".' },
        email: { type: 'string', description: "The person's account. Default: the World's founder. Must be a founder or carry the World's member tag." },
        language: { type: 'string', description: '"no" (default) or "en".' },
        sender_domain: { type: 'string', description: 'Optional: the World whose own "mcp-setup" template to use (e.g. the sending World "vegr.ai"). Omit for the built-in text.' }
      },
      required: ['domain']
    }
  },
  {
    name: 'remove_world_email_template',
    description: 'Remove one of a World\'s e-mail templates (purpose, optionally one language), so that e-mail falls back to the built-in Vegvisr version. The graph history keeps the old version. Confirm with the user first — removing "login" changes what every member of that World receives when signing in. Superadmin, or the World Founder of that domain.',
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "sodesign.no".' },
        purpose: { type: 'string', description: 'Template purpose, e.g. "login".' },
        language: { type: 'string', description: 'ISO code. Omit to remove every language of that purpose.' }
      },
      required: ['domain', 'purpose']
    }
  },
  {
    name: 'list_world_member_roles',
    description: "List the members of a World (everyone carrying the World's tag, e.g. #NIBI) and the World roles each holds — tags named <World tag>-<ROLE>, e.g. #NIBI-LEDER, #NIBI-SEKRETAER, #NIBI-OKONOMI. These are board/office roles inside ONE World, NOT the platform role (Admin, Superadmin…). Returns only this World's role tags, never other groups or contact details beyond name and e-mail. Read this before set_world_member_roles. Superadmin, or the World Founder of that domain.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "nibi.no".' }
      },
      required: ['domain']
    }
  },
  {
    name: 'set_world_member_roles',
    description: "Give, take away or set the World roles of ONE member of a World — e.g. make Giulia secretary of nibi.no (#NIBI-SEKRETAER). A role is a group tag named <World tag>-<ROLE>; pass just the role name (\"SEKRETAER\") or the full tag. The person must already be a member (carry the World tag). Only this World's own role tags are touched: mode 'add' (default) adds, 'remove' takes away, 'replace' sets exactly these roles and keeps every other tag. Use this for 'make X secretary / treasurer / board member of <World>', NOT admin_set_user_role, which changes the PLATFORM role (Admin, Superadmin) and is Superadmin only. Reads the row back and reports verified. Superadmin, or the World Founder of that domain. A role gives no right to send mail from the World's address; that is grant_email_sender.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. "nibi.no".' },
        email: { type: 'string', description: 'The member to change. Must already carry the World tag.' },
        roles: { type: 'array', items: { type: 'string' }, description: 'Role names, e.g. ["SEKRETAER"] or ["#NIBI-OKONOMI"]. Letters and digits, words joined by "-"; Æ/Ø/Å become AE/O/AA. Empty with mode replace clears all of this World\'s roles.' },
        mode: { type: 'string', enum: ['add', 'remove', 'replace'], description: "'add' (default), 'remove' or 'replace'." }
      },
      required: ['domain', 'email', 'roles']
    }
  },
  {
    name: 'grant_email_sender',
    description: "Let ONE other registered person send e-mail FROM an address you hold — e.g. let Giulia send as post@nibi.no. Writes a sender grant; it does not copy any password or credential, and the address stays on the holder's profile. Only the holder of the address may grant it: a Superadmin or World Founder who does not hold it is refused (a System Owner first uses \"Login as <address>\" in the Builder). The grantee must already be registered. Granting twice is harmless (alreadyGranted). Use this for 'let X send from <address>', 'give X sender access to <address>'. NOT grant_world_access (product access for customers), NOT set_email_password / set_mailbox_password (credentials), NOT set_world_member_roles (a role tag gives no sending rights).",
    input_schema: {
      type: 'object',
      properties: {
        senderEmail: { type: 'string', description: 'The address to delegate, e.g. "post@nibi.no". Must be a sending address on YOUR profile.' },
        granteeEmail: { type: 'string', description: 'The registered person who may send from it.' },
        expiresInDays: { type: 'number', description: 'Optional. Days until the grant lapses. Omit for no expiry.' },
        note: { type: 'string', description: 'Optional short reason, e.g. "Sekretær, sender protokoller".' }
      },
      required: ['senderEmail', 'granteeEmail']
    }
  },
  {
    name: 'list_email_sender_grants',
    description: "List the e-mail sender grants you are part of — ones you gave as holder of an address, and ones given to you — with grantId, sender, grantee, who granted, when, expiry. Read this before revoke_email_sender_grant to get the grantId. Changes nothing.",
    input_schema: {
      type: 'object',
      properties: {
        includeRevoked: { type: 'boolean', description: 'Also show withdrawn grants. Default false.' }
      }
    }
  },
  {
    name: 'revoke_email_sender_grant',
    description: "Withdraw one e-mail sender grant by its grantId (from list_email_sender_grants). The holder, the grantee or a Superadmin may withdraw. The row is kept with revoked_at set, so history survives. Withdrawing twice is harmless (alreadyRevoked).",
    input_schema: {
      type: 'object',
      properties: {
        grantId: { type: 'string', description: 'The grant to withdraw, from list_email_sender_grants.' }
      },
      required: ['grantId']
    }
  },
  {
    name: 'set_mailbox_password',
    description: "Store the IMAP password for a mailbox, so that mail sent from that address can also be filed in its own Sent folder. Cloudflare Email Sending delivers straight to the recipient and never touches the sender's mailbox, which is why a sent copy does not appear there on its own. The password is encrypted (AES-256-GCM) in the same store the AI provider keys use, is never returned by any tool, and is read only by the send path. It is a far more powerful credential than an API key — it grants read and write access to every message in the mailbox — so confirm with the user before calling this, and never guess a value. By default it is stored for the caller's own account; a Superadmin may pass targetEmail to store it for somebody else. Find the host in the mail client under incoming mail server.",
    input_schema: {
      type: 'object',
      properties: {
        mailboxAddress: { type: 'string', description: 'The full address of the mailbox, e.g. "post@nibi.no". This is the mailbox whose Sent folder the copies go into.' },
        password: { type: 'string', description: 'The mailbox password. Pass exactly what the user supplied — never invent, truncate or paraphrase it, and if you do not have it, ask rather than calling this.' },
        imapHost: { type: 'string', description: 'The IMAP server, e.g. "mail.uniweb.no".' },
        imapPort: { type: 'number', description: 'IMAP port. Defaults to 993 (implicit TLS).' },
        targetEmail: { type: 'string', description: "Superadmin only: store it for this user instead of yourself." }
      },
      required: ['mailboxAddress', 'password', 'imapHost']
    }
  },
  {
    name: 'send_email',
    description: 'Send an email on behalf of the user. Uses the user\'s configured email account (Gmail or SMTP/vegvisr.org). Requires the user to have at least one email account set up in their profile settings. It can also send from an address another person holds when that holder gave the user a sender grant (grant_email_sender) — pass that address as fromEmail. Use this when the user asks to send, write, or compose an email. A Superadmin can pass forUserEmail to send from a DIFFERENT user account (e.g. to trigger a verified send for a founder, which stamps last_verified_at on that founder).',
    input_schema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Recipient email address (required)'
        },
        subject: {
          type: 'string',
          description: 'Email subject line (required)'
        },
        html: {
          type: 'string',
          description: 'Email body as HTML (required). Wrap plain text in <p> tags.'
        },
        fromEmail: {
          type: 'string',
          description: 'Sender email address (optional). If omitted, uses the user\'s default email account.'
        },
        forUserEmail: {
          type: 'string',
          description: 'Superadmin only. Send from ANOTHER user account (their configured sender) instead of your own. Use to trigger a verified send on a founder behalf without them logging in; the email-worker stamps last_verified_at on that founder. The sender must already be configured on that user with an app password. Optional when fromEmail is given: for a Superadmin, a fromEmail stored in another profile (e.g. a World sender such as post@nibi.no) is found automatically. A "No configured account matches" error does NOT mean the sender must be added again — never ask for its token before checking.'
        }
      },
      required: ['to', 'subject', 'html']
    }
  },
  {
    name: 'analyze_transcription',
    description: 'Analyze a conversation transcription from the Enkel Endring program. Two modes via analysisType. "report" (default): structured Norwegian report with key themes, success indicators, powerful quotes, action points and mentor feedback — use for "vurdering", "analyse", "rapport". "sentiment": a real sentiment analysis — overall mood with a valence score, an emotional arc across the transcript timestamps, turning points, per-speaker tone, emotional vocabulary and unresolved tensions — use whenever the user asks for "sentiment", "sentimentanalyse", "stemning", "følelser" or an emotional read of a conversation. Do NOT substitute the report for a sentiment request.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The graph containing the transcription node' },
        nodeId: { type: 'string', description: 'The node with the transcription text. If not provided, picks the fulltext node whose label looks like a transcription, else the longest fulltext node.' },
        conversationType: {
          type: 'string',
          enum: ['1-1', 'group'],
          description: 'Type of conversation. "1-1" for individual sessions, "group" for group sessions. Affects analysis focus. Default: "1-1"'
        },
        analysisType: {
          type: 'string',
          enum: ['report', 'sentiment'],
          description: 'Which analysis to produce. "report" (default) = the structured mentor report. "sentiment" = emotional/sentiment analysis with valence scoring and an arc over time. Saved node is labelled "# Sentimentanalyse – ..." in sentiment mode.'
        },
        saveToGraph: {
          type: 'boolean',
          description: 'If true, save the analysis as a new fulltext node in the same graph. Default: true'
        }
      },
      required: ['graphId']
    }
  },
  {
    name: 'save_form_data',
    description: 'Append a data record to a data-node in a knowledge graph. Creates the data-node if it does not exist. Data is encrypted at rest automatically by the KG worker. The node ID is always a UUID.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'Graph ID containing (or to contain) the data-node' },
        nodeId: { type: 'string', description: 'data-node UUID. If omitted, a new UUID is auto-generated.' },
        record: { type: 'object', description: 'Key-value record to append (e.g., {"name":"John","email":"john@example.com","message":"Hello"})' },
        schema: {
          type: 'object',
          description: 'Column schema (required when creating a new data-node). Example: { "columns": [{"key":"name","label":"Name","type":"text"},{"key":"email","label":"Email","type":"email"}] }'
        },
        label: { type: 'string', description: 'Node label (required when creating). Start with # for landing page visibility (e.g., "#Contact Submissions").' },
        formTitle: { type: 'string', description: 'Title shown above the submission form in the landing page (e.g., "Contact Us").' }
      },
      required: ['graphId', 'record']
    }
  },
  {
    name: 'query_data_nodes',
    description: 'Read records from a data-node. Returns the decrypted data as a JSON array with schema information.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'Graph ID' },
        nodeId: { type: 'string', description: 'data-node UUID' },
        limit: { type: 'number', description: 'Max records to return (default 50, max 200)' },
        offset: { type: 'number', description: 'Skip first N records (default 0)' },
        filterKey: { type: 'string', description: 'Optional: filter by this field key' },
        filterValue: { type: 'string', description: 'Optional: match this value (case-insensitive contains)' }
      },
      required: ['graphId', 'nodeId']
    }
  },
  {
    name: 'create_app_table',
    description: 'Create a new relational database table (D1) for structured app data. Use this instead of data-node when you need proper relational storage with SQL queries. Tables are linked to a graphId.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'Graph ID that owns this table' },
        displayName: { type: 'string', description: 'Human-readable table name (e.g., "Contact Submissions")' },
        columns: {
          type: 'array',
          description: 'Column definitions. Each column has name (lowercase, e.g. "email"), label (display name), type (text|integer|real|boolean|datetime), and optional required (boolean).',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Column name (lowercase alphanumeric + underscores, e.g., "first_name")' },
              label: { type: 'string', description: 'Display label (e.g., "First Name")' },
              type: { type: 'string', enum: ['text', 'integer', 'real', 'boolean', 'datetime'], description: 'Column data type' },
              required: { type: 'boolean', description: 'Whether this column is required' }
            },
            required: ['name', 'type']
          }
        }
      },
      required: ['graphId', 'displayName', 'columns']
    }
  },
  {
    name: 'insert_app_record',
    description: 'Insert a record into an app data table. The table must have been created with create_app_table first.',
    input_schema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Table UUID, table name, or display name' },
        record: { type: 'object', description: 'Key-value pairs matching the table columns (e.g., {"name":"John","email":"john@test.com"})' }
      },
      required: ['tableId', 'record']
    }
  },
  {
    name: 'query_app_table',
    description: 'Query records from an app data table with optional filtering, ordering, and pagination.',
    input_schema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Table UUID, table name, or display name' },
        where: { type: 'object', description: 'Optional filter conditions as key-value pairs (e.g., {"email":"john@test.com"})' },
        orderBy: { type: 'string', description: 'Column to order by (default: _created_at)' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction (default: desc)' },
        limit: { type: 'number', description: 'Max records to return (default 50, max 1000)' },
        offset: { type: 'number', description: 'Skip first N records (default 0)' }
      },
      required: ['tableId']
    }
  },
  {
    name: 'add_app_table_column',
    description: 'Add a new column to an existing app data table. Alters the D1 table and registers the column in metadata. Use when the user wants a new field (e.g. "add a birthday field").',
    input_schema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Table UUID, table name, or display name' },
        name: { type: 'string', description: 'Column name (lowercase, alphanumeric with underscores, e.g. "birthday")' },
        type: { type: 'string', enum: ['text', 'integer', 'real', 'boolean', 'datetime'], description: 'Column data type' },
        label: { type: 'string', description: 'Display label (e.g. "Bursdag")' },
        required: { type: 'boolean', description: 'Whether the column is required (default false)' }
      },
      required: ['tableId', 'name', 'type']
    }
  },
  {
    name: 'get_app_table_schema',
    description: 'Get the schema of an app data table — returns column names, types, labels, and constraints. Use to understand what data a table stores before querying, inserting, or building UI for it.',
    input_schema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Table UUID, table name, or display name' }
      },
      required: ['tableId']
    }
  },
  {
    name: 'delete_app_records',
    description: 'Delete records from an app data table. Can delete all records (clear table), delete by specific IDs, or delete by filter conditions.',
    input_schema: {
      type: 'object',
      properties: {
        tableId: { type: 'string', description: 'Table UUID, table name, or display name' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Optional: array of _id values to delete specific records' },
        where: { type: 'object', description: 'Optional: filter conditions as key-value pairs (e.g., {"worker":"kg-worker"}). Omit both ids and where to delete ALL records.' }
      },
      required: ['tableId']
    }
  },
  {
    name: 'generate_with_ai',
    description: 'Generate text content using a specific AI provider. Use this when the user asks to generate content with a particular AI (Claude, OpenAI/GPT, Grok, Gemini). Returns the generated text. For bulk operations (e.g., filling a table), call this once per item and insert the result with insert_app_record.',
    input_schema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['claude', 'openai', 'grok', 'gemini'], description: 'Which AI provider to use' },
        prompt: { type: 'string', description: 'The prompt/instruction for content generation' },
        model: { type: 'string', description: 'Optional: specific model name (e.g., "claude-sonnet-4-6", "gpt-4o", "grok-4-latest", "gemini-2.5-flash"). If omitted, uses the provider default.' },
        maxTokens: { type: 'number', description: 'Max tokens to generate (default: 2048)' }
      },
      required: ['provider', 'prompt']
    }
  },
  {
    name: 'save_learning',
    description: 'Save a learned behavior or self-knowledge to graph_system_prompt so it persists across conversations. Use this when: (1) the user corrects your behavior, (2) the user teaches you something about how your own system works (architecture, tools, databases, workers, data sources), (3) you discover something about yourself that should be remembered. The learning becomes a permanent rule loaded at every conversation start.',
    input_schema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Short name for the learning (e.g., "Don\'t use Perplexity for data generation", "get_node_types_reference reads from system-prompt.js")' },
        rule: { type: 'string', description: 'The full description of what was learned — behavior rule, architecture fact, tool data source, or system insight' },
        category: { type: 'string', enum: ['routing', 'behavior', 'error', 'formatting', 'architecture', 'self-knowledge'], description: 'Category of the learning. Use architecture/self-knowledge for facts about your own system.' }
      },
      required: ['label', 'rule']
    }
  },
  {
    name: 'db_list_tables',
    description: 'List all tables in the main vegvisr_org database with their columns. Use this to explore the database schema (config, user_api_keys, graphs, etc.).',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'db_query',
    description: 'Run a read-only SQL SELECT query against the main vegvisr_org database. Use this to inspect config, user_api_keys, graphs, and other tables. Only SELECT queries are allowed. NOTE: for any "onboarding status / client status / is X ready / how is X doing" question, use the onboarding_status tool instead — a raw config row does NOT contain the registrar, DNS-move state, chat engagement, knowledge-graph count, or engagement verdict.',
    input_schema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'SQL SELECT query to execute (e.g., "SELECT email, Role FROM config LIMIT 10")' },
        params: {
          type: 'array',
          description: 'Optional bind parameters for the query (e.g., ["torarnehave@gmail.com"])',
          items: { type: 'string' }
        }
      },
      required: ['sql']
    }
  },
  {
    name: 'onboarding_status',
    description: 'Get the COMPLETE onboarding status for a client by email (and optional domain). Returns role, registrar, dns_move state (not_started/propagating/active), RealtimeKit (app + meeting rooms), R2 recording, telemetry KV, knowledge graphs, chat engagement, routine graph, and an engagement verdict on a 5-level ladder (lowest→highest: PARK < ON WAIT < NUDGE < DEVELOPING < GO — PARK=dormant, ON WAIT=engaged but blocked on DNS propagation, NUDGE=some signal but stalled, DEVELOPING=actively building but not yet live, GO=shipped a live published page; with a reason). ALWAYS use this for any "onboarding status / is X ready / how is client X doing / what is the status for X" question. DO NOT use db_query against the config table for onboarding status — this tool aggregates many sources (config, chat DB, RDAP registrar, live DNS) that a single config row does not have. Pass the domain when the email is on a custom domain (e.g. kristoffer@vitalinnsikt.no -> vitalinnsikt.no); the domain also auto-derives from the email when omitted. The response ALSO includes a `world` block — the collective World activity across identities: its chat group, KGs tagged with the World (#<DOMAIN-STEM>), contributors, and a World-level verdict. ALWAYS present the `world` block when it is non-null (chat group name + message count, KG count, contributors, World verdict) — it captures work done under a different identity than the account-holder email (e.g. a project owner who created the group and graphs under their personal email). Report BOTH the personal capabilities AND the World aggregate. The response also includes `published_pages` (in both capabilities and world) — a live HTTP probe of the brand-proxy for the apex, www, and any assigned subdomain; each entry is {host, live, published_at}. A live published page is the FINAL step of the onboarding journey, so it pushes BOTH verdicts to GO (engagement.published / world.published are true). ALWAYS mention which hosts are live when any published_pages entry has live=true. published_pages AUTO-DISCOVERS every published page including arbitrary subdomains (e.g. claude.iamazing.page, ua.iamazing.page) — not just apex/www. The World may be resolved via the World Founder registry: when result.domain_source=\'world-founder-registry\' the founder\'s email did not reveal the domain (e.g. msneeggen@gmail.com founds iamazing.page), and result.founder_of lists the Worlds they found ({world_name, domain, cf_account_id, meta_area_tag, account_holder_email}) — state the founder→World relationship in your answer. result.ownership is the ORGANIZATIONAL stack for this person: {system_owner:{org_name,scope}|null, orgs:[{name,function,percent}], worlds:[{world_name,domain,org_name,hosting_model}], domains_operated:[{domain,kind,org_name}]}. When present, OPEN your answer with it — e.g. "Tor Arne Håve represents Universi AS (System Owner, 80% owner) and co-owns AlivenessLAB AS (20%)". A role (System Owner / World Founder) is held by an ORG and represented by the person; orgs[].percent is their ownership share. Always frame Worlds as founded by the ORG (org_name), not the person. The OVERALL verdict is engagement.verdict — it is the HIGHER of the personal and World ladders: when the World is further along than the account-holder identity (whose activity often lives under other identities, e.g. iamazing.page work is Maiken\'s), engagement.verdict is lifted to the World level and engagement.personal_verdict holds the raw account-only signal. So ALWAYS present engagement.verdict as the overall status; if it differs from personal_verdict, briefly note the World is being actively worked on under other identities. Never report the lower personal_verdict as the overall. capabilities.email_sending reports whether the account can SEND mail — {ok, verified, accounts, with_password, senders[], verified_senders[], last_verified_at}. TWO distinct levels: ok=true = CONFIGURED (≥1 sender has a stored Gmail app password — the "machine password"); verified=true = PROVEN (a real test send actually succeeded, stamped at last_verified_at). Present it as a provisioning step like RealtimeKit/R2, and STATE THE LEVEL: "verified sender (proven by a real send on <last_verified_at>)" when verified=true, "configured but not yet verified — no successful send on record" when ok=true but verified=false, or "email sending not set up" when ok=false. capabilities.email_routing reports whether the domain RECEIVES mail via Cloudflare Email Routing — {enabled, mx[]}; enabled=true means MX points to route*.mx.cloudflare.net, enabled=false with a non-empty mx means the domain uses other mail (e.g. Google smtp.google.com — say which), enabled=null means no domain/lookup failed. Note email_sending (can SEND as the account) and email_routing (can RECEIVE on the domain via Cloudflare) are independent steps; report both. capabilities also has 4 media-storage checks resolved LIVE against the founder\'s own Cloudflare account (not from a stale D1 flag) — ALWAYS include all 4 when present: capabilities.video_domain {ok, domain} = has a custom domain for video storage (config.cf_r2_public_base, e.g. recordings.<domain>); capabilities.videos_stored {ok, count} = how many recordings are actually stored (r2_sync_jobs rows); capabilities.audio_r2 {ok, bucket, object_count, kv_namespace, note} = audio setup, true if EITHER the R2 bucket has objects under an `audio/` prefix OR an AUDIO_PORTFOLIO KV namespace exists; capabilities.transcripts_kv {ok, namespace, key_count, note} = true if `audio-recording:` keys exist inside that AUDIO_PORTFOLIO namespace (transcripts are stored as the VALUE of those keys, not a separate namespace). Report ok=false with its `note` verbatim rather than omitting the check.',
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Client email (the config-row email), e.g. kristoffer@vitalinnsikt.no' },
        domain: { type: 'string', description: 'Optional domain for the registrar/DNS/zone/routine-graph checks, e.g. vitalinnsikt.no' }
      },
      required: ['email']
    }
  },
  {
    name: 'cloudflare_api',
    description: 'READ-ONLY live introspection of a Cloudflare account — call this for ANY "what R2 buckets/KV namespaces/Workers/DNS records does X actually have" question that onboarding_status does not already cover (onboarding_status.capabilities already hardcodes video_domain/videos_stored/audio_r2/transcripts_kv checks — use THOSE for that specific question instead of calling this tool redundantly). TWO credential modes: (1) founder_email OMITTED (the DEFAULT and most common case) — uses this worker\'s own CF_ACCOUNT_ID/CF_API_TOKEN, the platform admin\'s (torarnehave@gmail.com) own Cloudflare account. Use this whenever the user asks about "my account" / their own Cloudflare setup, or when no specific founder is named. (2) founder_email given — resolves THAT founder\'s cf_account_id/cf_api_token from their own config row instead (same credentials set_world_credentials writes), to inspect a specific founder\'s own account (e.g. Stine\'s R2/KV). CAUTION on mode 2: config rows are not always correct — torarnehave@gmail.com\'s own config row was found cross-wired to a DIFFERENT founder\'s Cloudflare account (verified 2026-07-28). If a founder_email lookup returns data that looks wrong for who was asked about (wrong account name in a /accounts/<id> call, resources that don\'t match what the user expects), say so explicitly rather than presenting it as correct — do not silently trust the config row. Calls https://api.cloudflare.com/client/v4 directly — GET only, no method override, so it can never mutate any account. Common paths: "/r2/buckets" (list buckets), "/r2/buckets/<bucket>/objects?prefix=<p>" (list objects — prefix also settable via the query param), "/storage/kv/namespaces" (list KV namespaces), "/storage/kv/namespaces/<id>/keys?prefix=<p>" (list keys in a namespace), "/workers/scripts" (list deployed Workers), "/zones" then "/zones/<zone_id>/dns_records" (DNS records — needs the zone id from the first call), "" or "/" (account details — useful to confirm WHICH account you\'re actually looking at). Pass EITHER a bare resource path (auto-prefixed with /accounts/<account_id>) OR a full /accounts/... or /zones/... path. Returns {path, result, result_info} — result is the raw Cloudflare API result array/object, present it directly (bucket names, key names, counts) rather than re-deriving a verdict. If no credentials are available, this throws — tell the user rather than guessing.',
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: 'Optional. A specific founder\'s config-row email whose OWN Cloudflare account to inspect, e.g. stine.oksvold@gmail.com. OMIT this to use the platform admin\'s own account instead (the default, and what to use for "my account" questions).' },
        path: { type: 'string', description: 'Cloudflare API path, e.g. "/r2/buckets" or "/storage/kv/namespaces/<id>/keys". Bare resource paths are auto-prefixed with /accounts/<resolved_account_id>.' },
        query: { type: 'object', description: 'Optional query-string parameters as key/value pairs, e.g. {"prefix": "audio/"}' }
      },
      required: ['path']
    }
  },
  {
    name: 'mcp_call',
    description: 'Call a tool on a remote MCP (Model Context Protocol) server. Use this for authoritative, CURRENT Cloudflare product documentation — Workers, R2, KV, D1, Durable Objects, Queues, Hyperdrive, Workers AI, Vectorize, AI Gateway, Zero Trust/Access/Tunnel/WARP, CDN/Cache/DNS, Rulesets, Terraform, billing. PREFER THIS over answering Cloudflare questions from memory: model training data goes stale and Cloudflare config syntax changes, whereas this returns the live docs. TWO MODES: (1) DISCOVERY — pass only `server` and omit `tool_name` to list the tools that server offers, with their input schemas. (2) CALL — pass `server`, `tool_name`, and `arguments` to run a tool. Servers: "cloudflare-docs" — PUBLIC, no credentials; tool `search_cloudflare_documentation` taking {"query": "<search text>"}. "cloudflare-observability" — VERIFIED WORKING; a founder\'s own Workers logs, analytics and errors (tools: workers_list, workers_get_worker, workers_get_worker_code, query_worker_observability, observability_keys, observability_values); pass `founder_email` to query THAT founder\'s Cloudflare account. "cloudflare-bindings" — KV/R2/D1/Hyperdrive listing; tools/list works but individual calls need the matching product scope on the founder\'s token (e.g. r2_buckets_list returns 403 without Workers R2 Storage: Read). "cloudflare" — Cloudflare API "Code Mode"; tools are `docs`, `search` (query the OpenAPI spec) and `execute` (run JavaScript via cloudflare.request against ANY Cloudflare endpoint). This is the ONLY server that can reach zones and domains — use it for "which domains / zones does this account have" (GET /zones) or "which custom domains point at this worker" (GET /accounts/<id>/workers/domains), which no other server exposes. CALLER RESTRICTION: only the platform owner may invoke this server. That governs WHO may call it — it does NOT fix WHICH account it acts on. When the owner calls it WITH founder_email, it authenticates as that founder and returns THAT founder\'s zones and domains. So "list founder X\'s domains" is a fully supported, expected use: pass founder_email and write the code using the `accountId` variable, which the sandbox derives from the token being used. Inside execute, do NOT hardcode an account id. EXECUTE CODE FORMAT — the `code` argument MUST be a single JavaScript ASYNC ARROW FUNCTION EXPRESSION, not loose statements. Bare `const ...` or `return ...` at the top level fails with "Unexpected token". And `cloudflare.request` takes ONE OPTIONS OBJECT — `cloudflare.request({ method, path, query, body })` — NOT positional arguments like request("GET", "/zones"), which fails with "is not a function". Verified working example, copy this shape exactly: async () => { const z = await cloudflare.request({ method: "GET", path: "/zones" }); const d = await cloudflare.request({ method: "GET", path: `/accounts/${accountId}/workers/domains` }); return { zones: (z.result || []).map(x => x.name), domains: (d.result || []).map(x => ({ hostname: x.hostname, service: x.service })) }; } — note `accountId` is a bare variable provided by the sandbox. Also on this server: the `search` tool searches the OpenAPI spec and takes a `code` argument (not `query`), while the `docs` tool takes `query`. DEPLOYMENT STATUS / "when was this last deployed" / "check the deployment status for <domain>" questions about a domain on THIS platform account: use the dedicated `check_pages_deployment_status` tool instead of writing execute JS for it — pass it `domain` (or `projectName` if already known) and it deterministically resolves domain→project→real latest deployment in backend code. Do NOT answer a deployment-status question from a DNS record\'s `created_on` (that is when the CNAME/A record was first created, e.g. months or years ago, and has no relationship to how recently the site was actually built or deployed) or from a zone\'s `created_on`/`modified_on` — those are DNS/zone timestamps, not deployment timestamps, even though both call the same word "created_on". Only fall back to hand-written execute JS against /accounts/<id>/pages/projects/<name>/deployments (with use_pages_token:true) for a domain outside this platform account, i.e. when you have a founder_email. "cloudflare-builds" — registered but untested. These use a plain Cloudflare API token, NOT OAuth. "vegr" — VEGR.AI\'s OWN MCP server (knowledge.vegvisr.org/mcp), the same one users connect from Claude: knowledge graphs, generate_node_image / compose_node_image, chat, contacts. It ALWAYS runs as the signed-in user with their own login token and the scopes their own Claude connection has — founder_email is ignored and there is no way to act as someone else; the owner restriction below does not apply to it, the server enforces permissions itself. Use it when the user wants to see or test what the MCP tools do for them (or, under Login as, for the impersonated user). Discover its tools first (omit tool_name). ACCESS CONTROL: read-shaped tools (names ending in _list or _get, plus search_*, migrate_*, query_*, observability_*, workers_get_worker_code) are open to any signed-in user; every mutating tool (any *_create, *_update, *_delete, *_edit, and d1_database_query which runs arbitrary SQL) and the entire "cloudflare" server are restricted to the platform owner. This is a CALLER check on who is signed in — it is NOT a limit on which founder\'s account can be targeted. If, and only if, a call comes back with an explicit permission error naming the platform owner, report that restriction and do not retry. Never pre-emptively refuse a call on these grounds: if you have not actually made the call and seen that error, make the call. Returns {server, tool, text, structured, is_error} where `text` is the flattened documentation content — quote and cite it, and include the source URLs it contains rather than paraphrasing from memory. NOTE this is documentation lookup, NOT account inspection: to read a specific World Founder\'s actual R2 buckets or KV namespaces use the `cloudflare_api` tool instead, which authenticates with that founder\'s own stored credentials.',
    input_schema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server name — "cloudflare-docs" (public docs search), "cloudflare-observability" (a founder\'s Workers logs/analytics), or "vegr" (VEGR.AI\'s own MCP server, as the signed-in user). Omit tool_name to discover what tools it offers.' },
        tool_name: { type: 'string', description: 'Tool to invoke on that server, e.g. "search_cloudflare_documentation" or "workers_list". Omit to list the server\'s tools instead of calling one.' },
        describe_tool: { type: 'string', description: 'With tool_name omitted: return ONE tool\'s full description and input schema. Use it when discovery came back compact (a long list, e.g. server "vegr", lists every tool by name with a short description and leaves the schemas out) and you need the exact arguments before calling that tool.' },
        arguments: { type: 'object', description: 'Arguments for the tool, matching its input schema. For search_cloudflare_documentation: {"query": "your search text"}. For workers_list: {}. For server "cloudflare" + tool_name "execute": REQUIRED — {"code": "<async arrow function string, see the code-format rules below>"}. An empty {} for execute is always wrong and will fail validation; never call execute without a code string.' },
        founder_email: { type: 'string', description: 'Whose Cloudflare account to act on, e.g. stine.oksvold@gmail.com — uses THAT founder\'s own stored cf_api_token. Applies to EVERY token-gated server INCLUDING "cloudflare" (the execute/Code Mode server): the account is determined solely by which token is sent, and the `accountId` available inside execute\'s sandbox is derived from that token. ALWAYS pass founder_email when the user GIVES YOU an actual email address, or names a founder whose email you already know from context (e.g. a prior world_founders lookup) — omitting it in that case silently runs against the PLATFORM OWNER\'s account instead and returns the wrong account\'s data. NEVER fabricate or guess an email address for this field — a project/repo/domain name (e.g. "gambo", "gimboGamboo") is NOT a founder and has no email; do not reuse an unrelated email seen elsewhere in the conversation (like a GitHub account owner) as a guess. If you do not have a real, known email for the founder in question, OMIT this parameter (defaults to the platform account) rather than inventing one — an omitted param is recoverable, a wrong account is a silent data leak across founders. Ignored by cloudflare-docs, which is public. NEVER claim a server cannot be scoped to a founder, and never say a server is "hardcoded" to one account — no server is. Owner-restriction and account-targeting are INDEPENDENT: the owner-only check decides who may call, founder_email decides which account is acted on, so an owner-only server can still be pointed at any founder. If a result looks like the wrong account, you likely omitted this parameter when you should have had a real email to pass; retry with it included only if you actually have one.' },
        use_pages_token: { type: 'boolean', description: 'For the "cloudflare" server\'s execute tool ONLY, and only when founder_email is omitted (platform account). Set true to use CF_PAGES_TOKEN instead of the default CF_API_TOKEN. RULE OF THUMB: set this true for EVERY call whose path contains "/pages/" — creation, domain attach, AND reads alike (GET /accounts/<id>/pages/projects, GET .../pages/projects/<name>, GET .../pages/projects/<name>/deployments, etc). The default token has no Pages permission at all, so a Pages GET without use_pages_token does not 404 or return empty — it fails with "Cloudflare API error: 10000: Authentication error", which looks like a broken/misconfigured token rather than a missing flag. If you see that specific error on a call whose path includes "/pages/", the fix is to retry the SAME call with use_pages_token:true, not to tell the user the token is broken or ask them for a new one. Required (not merely helpful) for Cloudflare Pages project creation (POST /accounts/<id>/pages/projects) and Pages custom-domain attachment (POST /accounts/<id>/pages/projects/<name>/domains), since the default token does not have Pages permission. CRITICAL: with use_pages_token, do NOT use the sandbox\'s auto-derived `accountId` variable — this token has visibility into multiple Cloudflare accounts, so accountId resolution fails with "No account selected: this token has access to multiple accounts." (calling GET /accounts to discover them also returns an empty list — do not try that either). Instead HARDCODE the known account id "5d9b2060ef095c777711a8649c24914e" directly in every path. Verified working end-to-end: cloudflare.request({method:"POST", path:"/accounts/5d9b2060ef095c777711a8649c24914e/pages/projects", body:{name, production_branch, source:{type:"github", config:{owner, repo_name, production_branch}}, build_config:{build_command:"npm run build", destination_dir:"dist", root_dir:""}}}) creates a project connected to an existing GitHub repo (no manual OAuth step needed — the repo just needs to exist) AND with a working build config already set, a second call to "/accounts/5d9b2060ef095c777711a8649c24914e/pages/projects/<project_name>/domains" with body {name: "<custom-domain>"} attaches a custom domain in the same account (Pages: Edit + User Details: Read was sufficient, no explicit Zone permission needed on the token — the Pages domain flow can create its own DNS record even without one). CRITICAL — attaching the domain does NOT auto-create its DNS record (unlike the dashboard own "Add custom domain" wizard, which does this automatically): without a third call, the domain sits stuck on status:"pending" with verification_data.error_message:"CNAME record not set" forever, even though the attach call itself returned success. The needed third call: cloudflare.request({method:"POST", path:"/zones/<zone_tag>/dns_records", body:{type:"CNAME", name:"<subdomain-only, e.g. \"myapp\" for myapp.vegr.ai>", content:"<pages-project-name>.pages.dev", proxied:true}}) — the zone_tag comes back in the domain-attach response own `zone_tag` field. After that DNS record exists, verification_data.status flips to "active" within seconds and validation_data (the SSL cert) finishes within a couple of minutes on its own — no further action needed once the CNAME exists. CRITICAL — ALWAYS include build_config on project creation (build_command/destination_dir at minimum): a project created WITHOUT it deploys successfully with a 200 response but the Cloudflare dashboard shows empty Build command/Build output directory fields and the actual site never gets built correctly — this exact gap was hit and fixed live (added build_config via a follow-up PATCH to the same path, i.e. cloudflare.request({method:"PATCH", path:"/accounts/.../pages/projects/<name>", body:{build_config:{...}}}), then triggering a fresh deployment produced a real working site). destination_dir is "dist" for a Vite app specifically — adjust for other frameworks (e.g. "build" for CRA, "out" for Next static export) if the repo is not Vite-based. CRITICAL — the `owner` field in source.config is the GitHub ACCOUNT/ORG name, NOT the repo name: this project\'s connected GitHub account is "torarnehave1" for every repo under it. A wrong owner (e.g. reusing the repo name as owner) fails with a misleading Cloudflare error (code 8000011, "internal issue with your Cloudflare Pages Git installation") that looks like a Cloudflare-side account problem but is actually just a wrong parameter — verified by reproducing the exact same error with a wrong owner and getting a clean 201 with the correct one. Also, Pages project `name` must be lowercase with dashes only (no camelCase, no underscores) — derive it from the repo name by lowercasing and dash-separating, e.g. repo "gimboGamboo" -> project name "gimbo-gamboo". Do not set use_pages_token for zones/DNS/Workers calls — those still need the default token and its auto-derived accountId.' }
      },
      required: ['server']
    }
  },
  {
    name: 'calendar_list_tables',
    description: 'List all tables in the calendar database (calendar_db). Returns table names so you can explore the calendar schema.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'calendar_query',
    description: 'Run a read-only SQL query against the calendar database (calendar_db). Use this to view bookings, settings, availability, meeting types, and group meetings. Only SELECT queries are allowed.',
    input_schema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'SQL SELECT query to execute (e.g., "SELECT * FROM bookings LIMIT 10")' },
        params: {
          type: 'array',
          description: 'Optional bind parameters for the query (e.g., ["torarnehave@gmail.com"])',
          items: { type: 'string' }
        }
      },
      required: ['sql']
    }
  },
  {
    name: 'chat_db_list_tables',
    description: 'List all tables in the chat database (hallo_vegvisr_chat). Returns table names so you can explore the chat schema — groups, group_messages, group_members, chat_bots, polls, etc.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'chat_db_query',
    description: 'Run a read-only SQL SELECT query against the chat database (hallo_vegvisr_chat). Use this to count messages, analyze chat data, check group membership, inspect bots, etc. Only SELECT queries are allowed. Key tables: groups, group_messages, group_members, chat_bots, polls, poll_votes, message_reactions.',
    input_schema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'SQL SELECT query to execute (e.g., "SELECT COUNT(*) FROM group_messages WHERE group_id = ?")' },
        params: {
          type: 'array',
          description: 'Optional bind parameters for the query (e.g., ["66229483-281d-4be2-86d7-c63858f8fdc6"])',
          items: { type: 'string' }
        }
      },
      required: ['sql']
    }
  },
  {
    name: 'add_whats_new',
    description: "Add a feature entry to any Vegvisr app's What's New page. Creates a node in graph_<app>_new_features (auto-creates the graph if it doesn't exist). Users see new entries via the info icon in each app. Use after deploying a feature or when the user asks to document a change.",
    input_schema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Target app: "chat", "calendar", "photos", "aichat", "vemail", "connect". Determines which graph to update (graph_<app>_new_features).' },
        title: { type: 'string', description: 'Short feature title (e.g., "Voice Message Titles")' },
        description: { type: 'string', description: 'One-paragraph explanation of the feature and how users benefit from it' },
        color: { type: 'string', description: 'Hex color for the feature dot (e.g., "#38bdf8" for blue, "#a78bfa" for purple, "#34d399" for green, "#f59e0b" for amber). Optional, defaults to sky blue.' }
      },
      required: ['app', 'title', 'description']
    }
  },
  {
    name: 'add_user_suggestion',
    description: "Add a user suggestion to any Vegvisr app's Suggestions board. Creates a node in graph_<app>_user_suggestions (auto-creates the graph if it doesn't exist). Use when a user asks to submit a feature request, bug report, or improvement idea.",
    input_schema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Target app: "chat", "calendar", "photos", "aichat", "vemail", "connect". Determines which graph to update (graph_<app>_user_suggestions).' },
        title: { type: 'string', description: 'Short suggestion title (e.g., "Add dark mode")' },
        description: { type: 'string', description: 'Detailed description of the suggestion' },
        category: { type: 'string', description: 'Category: "feature", "bug", "ux", "integration", "other". Defaults to "feature".' }
      },
      required: ['app', 'title', 'description']
    }
  },
  {
    name: 'update_suggestion_status',
    description: "Update the status of an existing user suggestion. Use when an admin wants to mark a suggestion as reviewed, planned, or shipped. Requires the suggestion node ID (e.g., 'suggestion-1710000000000').",
    input_schema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Target app: "chat", "calendar", "photos", "aichat", "vemail", "connect". Determines which graph to query (graph_<app>_user_suggestions).' },
        suggestionId: { type: 'string', description: 'The node ID of the suggestion to update (e.g., "suggestion-1710000000000")' },
        status: { type: 'string', enum: ['new', 'reviewed', 'planned', 'shipped'], description: 'New status for the suggestion' }
      },
      required: ['app', 'suggestionId', 'status']
    }
  },
  {
    name: 'calendar_get_settings',
    description: 'Get a user\'s booking profile — availability hours, available days of the week, meeting types (with durations), and upcoming group meetings. Use this before booking to understand what slots and meeting types are available.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' }
      },
      required: ['userEmail']
    }
  },
  {
    name: 'calendar_check_availability',
    description: 'Check occupied time slots for a specific date. Returns free/busy blocks from both D1 bookings and Google Calendar events. Use this to find free time or answer availability questions, not to list named appointments.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' },
        date: { type: 'string', description: 'Date to check in YYYY-MM-DD format (e.g., "2026-03-10")' }
      },
      required: ['userEmail', 'date']
    }
  },
  {
    name: 'calendar_list_bookings',
    description: 'List bookings for a user with guest details, times, sources, and meeting type info. Supports optional date filter in YYYY-MM-DD. Use this for questions like "what bookings do I have today", "do you see my Irene meeting", or when the user expects meeting names/titles rather than just busy slots.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' },
        date: { type: 'string', description: 'Optional filter for a single day in YYYY-MM-DD format' }
      },
      required: ['userEmail']
    }
  },
  {
    name: 'calendar_create_booking',
    description: 'Book a meeting for a user. Automatically syncs to Google Calendar if connected. Returns conflict error if the time slot is already taken. Times must be ISO 8601 format.',
    input_schema: {
      type: 'object',
      properties: {
        ownerEmail: { type: 'string', description: 'The calendar owner\'s email address (who is being booked)' },
        guestName: { type: 'string', description: 'Full name of the guest booking the meeting' },
        guestEmail: { type: 'string', description: 'Email address of the guest' },
        startTime: { type: 'string', description: 'Meeting start time in ISO 8601 format (e.g., "2026-03-10T10:00:00.000Z")' },
        endTime: { type: 'string', description: 'Meeting end time in ISO 8601 format (e.g., "2026-03-10T10:30:00.000Z")' },
        description: { type: 'string', description: 'Optional meeting description or notes' },
        meetingTypeId: { type: 'number', description: 'Optional meeting type ID (from calendar_get_settings)' }
      },
      required: ['ownerEmail', 'guestName', 'guestEmail', 'startTime', 'endTime']
    }
  },
  {
    name: 'calendar_reschedule_booking',
    description: 'Reschedule an existing booking to a new time. Updates both D1 and Google Calendar (if synced). Returns conflict error (409) if the new time overlaps another booking.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' },
        bookingId: { type: 'number', description: 'The booking ID to reschedule (from calendar_list_bookings)' },
        newStartTime: { type: 'string', description: 'New start time in ISO 8601 format (e.g., "2026-03-12T14:00:00.000Z")' },
        newEndTime: { type: 'string', description: 'New end time in ISO 8601 format (e.g., "2026-03-12T14:30:00.000Z")' }
      },
      required: ['userEmail', 'bookingId', 'newStartTime', 'newEndTime']
    }
  },
  {
    name: 'calendar_delete_booking',
    description: 'Cancel/delete a booking. Removes it from D1 and from Google Calendar (if synced). This action cannot be undone.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' },
        bookingId: { type: 'number', description: 'The booking ID to delete (from calendar_list_bookings)' }
      },
      required: ['userEmail', 'bookingId']
    }
  },
  {
    name: 'calendar_get_status',
    description: 'Check if a user\'s Google Calendar is connected. Returns connected: true/false.',
    input_schema: {
      type: 'object',
      properties: {
        userEmail: { type: 'string', description: 'The calendar owner\'s email address' }
      },
      required: ['userEmail']
    }
  },
  {
    name: 'list_chat_groups',
    description: 'List all chat groups in Hallo Vegvisr. Returns group IDs and names. Use this to find a group before adding users.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'add_user_to_chat_group',
    description: 'Add a vegvisr.org user (by email) to a chat group in Hallo Vegvisr. Looks up the user in the vegvisr_org config table, then adds them to the specified group.',
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'User email address (must exist in vegvisr.org)' },
        groupId: { type: 'string', description: 'Chat group UUID (use list_chat_groups to find it)' },
        groupName: { type: 'string', description: 'Chat group name — used to find groupId if groupId is not provided' },
        role: { type: 'string', enum: ['member', 'admin'], description: 'Role in the group (default: member)' }
      },
      required: ['email']
    }
  },
  {
    name: 'get_group_messages',
    description: 'Get ALL messages from a Hallo Vegvisr chat group. Automatically paginates to fetch the complete history. Returns message text, sender email, and timestamp. Use this to read, analyze, summarize, or do sentiment analysis on group conversations.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID' },
        groupName: { type: 'string', description: 'Chat group name (resolves to groupId if groupId not provided)' },
        limit: { type: 'number', description: 'Max messages to return (default 200, max 4000). Fetches all by paginating automatically.' }
      },
      required: []
    }
  },
  {
    name: 'get_group_stats',
    description: 'Get activity statistics for all Hallo Vegvisr chat groups. Returns message count, member count, last message time, and creator for each group, sorted by most active.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'send_group_message',
    description: 'Send a text or voice message to a Hallo Vegvisr chat group on behalf of a user. The user must be a member of the group. For voice messages, use list_recordings to get the audioUrl first.',
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Sender email address (must exist in vegvisr.org and be a group member)' },
        groupId: { type: 'string', description: 'Chat group UUID' },
        groupName: { type: 'string', description: 'Chat group name (resolves to groupId if groupId not provided)' },
        body: { type: 'string', description: 'Message text to send (required for text, optional for voice)' },
        messageType: { type: 'string', enum: ['text', 'voice'], description: 'Message type (default: text)' },
        audioUrl: { type: 'string', description: 'URL to audio file (required for voice messages). Get from list_recordings.' },
        audioDurationMs: { type: 'number', description: 'Audio duration in milliseconds' },
        transcriptText: { type: 'string', description: 'Transcription of the voice message' },
        transcriptLang: { type: 'string', description: 'Language code of transcript (e.g. "en", "no")' }
      },
      required: ['email']
    }
  },
  {
    name: 'create_chat_group',
    description: 'Create a new Hallo Vegvisr chat group. The creator (identified by email) becomes the owner. Use this when the user asks to create or set up a new chat group.',
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Email of the user creating the group (becomes owner)' },
        name: { type: 'string', description: 'Name for the new chat group' },
        graphId: { type: 'string', description: 'Optional knowledge graph ID to link to the group' }
      },
      required: ['email', 'name']
    }
  },
  {
    name: 'register_chat_bot',
    description: 'Register an AI chatbot in a Hallo Vegvisr chat group. Creates the bot and optionally adds it to a group. Only Superadmin can do this. The bot can be @mentioned by users in the group to trigger responses.',
    input_schema: {
      type: 'object',
      properties: {
        botName: { type: 'string', description: 'Display name for the bot (e.g. "SIMULA")' },
        username: { type: 'string', description: 'Unique @username for the bot (lowercase, alphanumeric, - or _). Users @mention this to trigger the bot.' },
        graphId: { type: 'string', description: 'Knowledge graph ID containing bot personality (fulltext nodes become personality context)' },
        systemPrompt: { type: 'string', description: 'System prompt for the bot (optional, used alongside graph personality)' },
        avatarUrl: { type: 'string', description: 'URL to bot avatar image' },
        model: { type: 'string', description: 'Claude model to use (default: claude-haiku-4-5-20251001)' },
        temperature: { type: 'number', description: 'Response temperature 0-1 (default: 0.7)' },
        maxTurns: { type: 'number', description: 'Max tool-use turns per response (default: 10, max: 20)' },
        tools: { type: 'array', items: { type: 'string' }, description: 'Bot tools to enable: search_knowledge, read_node, web_search, translate' },
        groupId: { type: 'string', description: 'Chat group UUID to add the bot to (optional — can add later)' },
      },
      required: ['botName', 'username']
    }
  },
  {
    name: 'get_group_members',
    description: 'Get all members of a chat group with their names, emails, IDs, roles, and profile images. Also shows which members are bots.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID' },
        groupName: { type: 'string', description: 'Chat group name (use this or groupId)' }
      },
      required: []
    }
  },
  {
    name: 'trigger_bot_response',
    description: 'Trigger a chatbot to GENERATE its own reply based on recent group context. The bot uses its chatbot subagent (with tools like search_knowledge, web_search) to author a fresh response, which is then posted to the group. The bot decides what to say — there is NO parameter for custom message text and any verbatim text you might want it to say is IGNORED. Use this only when you want the bot to react autonomously to the conversation. If the user asked you to make a bot SAY a specific message (e.g. "tell the group X", "post Y as @botname"), DO NOT use this tool — use `bot_send_message` instead, which posts the literal text you provide.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID' },
        botId: { type: 'string', description: 'Specific bot ID to trigger. If omitted, triggers all bots in the group.' },
        messageCount: { type: 'number', description: 'Number of recent messages to include as context (default 20, max 50)' }
      },
      required: ['groupId']
    }
  },
  {
    name: 'delete_chat_group',
    description: 'Archive (soft-delete) a Hallo Vegvisr chat group. Only Superadmin can do this. The group can be restored later with restore_chat_group.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID to archive' },
        groupName: { type: 'string', description: 'Chat group name (resolves to groupId if groupId not provided)' }
      },
      required: []
    }
  },
  {
    name: 'restore_chat_group',
    description: 'Restore a previously archived Hallo Vegvisr chat group. Only Superadmin can do this.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID to restore' }
      },
      required: ['groupId']
    }
  },
  {
    name: 'update_chat_group',
    description: 'Update a Hallo Vegvisr chat group name or image. Only the group owner or admin can do this.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID' },
        groupName: { type: 'string', description: 'Chat group name (resolves to groupId if groupId not provided)' },
        name: { type: 'string', description: 'New group name' },
        imageUrl: { type: 'string', description: 'New group image URL (empty string to remove)' }
      },
      required: []
    }
  },
  {
    name: 'remove_chat_bot',
    description: 'Remove an AI chatbot from a Hallo Vegvisr chat group, or deactivate the bot entirely. Only Superadmin can do this.',
    input_schema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: 'Bot ID to remove' },
        groupId: { type: 'string', description: 'Group UUID to remove the bot from. If omitted, deactivates the bot entirely.' }
      },
      required: ['botId']
    }
  },
  {
    name: 'create_poll',
    description: 'Create a poll in a Hallo Vegvisr chat group. The poll appears as a message that members can vote on.',
    input_schema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'Chat group UUID' },
        groupName: { type: 'string', description: 'Chat group name (resolves to groupId if groupId not provided)' },
        question: { type: 'string', description: 'Poll question' },
        options: { type: 'array', items: { type: 'string' }, description: 'Array of poll options (2-6 choices)' }
      },
      required: ['question', 'options']
    }
  },
  {
    name: 'close_poll',
    description: 'Close a poll so no more votes can be cast. Only the poll creator or Superadmin can close it.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: { type: 'string', description: 'Poll UUID to close' }
      },
      required: ['pollId']
    }
  },
  {
    name: 'get_poll_results',
    description: 'Get the current results of a poll, including vote counts per option and who voted.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: { type: 'string', description: 'Poll UUID' }
      },
      required: ['pollId']
    }
  },
  {
    name: 'describe_capabilities',
    description: 'Describe this agent\'s capabilities — returns a structured list of all available tools (with descriptions), all HTML templates (with descriptions and placeholders), and supported node types. Use this when the user asks "what can you do?", "what tools do you have?", "describe yourself", or "what are your capabilities?".',
    input_schema: {
      type: 'object',
      properties: {
        include_tools: {
          type: 'boolean',
          description: 'Include the full list of available tools (default true)',
          default: true
        },
        include_templates: {
          type: 'boolean',
          description: 'Include the list of HTML templates (default true)',
          default: true
        }
      },
      required: []
    }
  },
  {
    name: 'get_system_registry',
    description: 'Dynamically discover the full system at runtime. Queries all 13 service-bound workers for health/OpenAPI, introspects D1 database schemas (PRAGMA table_info), lists user-created agents, knowledge graph inventory, templates (graph/AI/tool/HTML), frontend apps, configured API keys, and storage stats. Returns live data. Use for "what can you do?", "what tables exist?", "how many graphs?", "what agents exist?", etc.',
    input_schema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Return only one section. Pass "all" or omit for everything. Available filters are returned dynamically in the response under availableFilters.'
        },
        include_endpoints: {
          type: 'boolean',
          description: 'Include full endpoint lists from each worker OpenAPI spec. Default: true. Set false for a lighter summary.'
        }
      }
    }
  },
  {
    name: 'list_components',
    description: 'List the verified UI components available in the Component Registry (a KG registry discovered via graph_system_registry). Each entry is a reusable, real-browser-verified component (e.g. a theme toggle) with a schema and a vetted implementation. ALWAYS call this before hand-writing a known interactive component (theme toggle, login/logout, etc.) — if it exists here, use get_component and insert its impl intact instead of re-implementing it (reuse over re-implement).',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'get_component',
    description: 'Fetch one verified component from the Component Registry by name (e.g. "theme-toggle"). ALWAYS insert what the `impl` field returns, verbatim — the tool decides the delivery mode for you. delivery "inline" components (theme-picker, theme-toggle, site-footer, …) are NOT put on a page from here: call insert_component(graphId, nodeId, name) — the server splices the verified impl so it is never retyped; for them this tool returns only the contract, and includeImpl:true returns the source for EDITING the registry node, never for pasting. delivery "graph-js" (large shared renderers, e.g. a fulltext-element renderer): impl is the <script src="https://api.vegvisr.org/components/<name>.js"> line PLUS the mount markup the component needs, and the source is deliberately omitted. Insert BOTH: the script once (before_body_end) and the mount markup where the component should APPEAR. A script tag on its own renders NOTHING — the `mount` field tells you the marker the component looks for (a custom tag, or an element carrying a data- attribute), derived from the component code itself. NEVER invent a tag name or an attribute: a wrong marker fails silently with no console error. If `mount` is null the marker could not be derived — re-call with includeImpl:true and read the usage comment instead of guessing (implOmitted:true, implChars tells you how much was withheld) — insert that single line, never paste or re-implement the source. That url is served from this same registry node, so editing the node updates every page with no republish; pasting a copy freezes it per page and pushes hundreds of lines of JS through a tool call, which is how regex/escaping syntax errors get introduced. Also returns schema (contract/props) and real-browser verification proof. Use this instead of hand-writing components that exist in the registry. Call list_components first to see what exists (each entry reports its delivery mode).',
    input_schema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Component name, e.g. "theme-toggle". Case-insensitive.' },
        includeImpl: { type: 'boolean', description: 'Escape hatch for graph-js components only: return the full JS source instead of the one-line <script src>. Use ONLY when you must read the source in order to EDIT the registry node. Never use it just to put the component on a page.' }
      }
    }
  },
  {
    name: 'list_layouts',
    description: 'List the verified page LAYOUTS in the Component Registry (skeletons with named slots — e.g. holy-grail, app-shell, two-column, left/right sidebar, single/two column). Each is real-browser-verified for render + slots + responsive reflow. When building a NEW full page, call this first to pick a layout instead of hand-writing page structure.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_theme_graphs',
    description: "List the CSS THEME catalog. Theme graphs are knowledge graphs flagged metadata.isThemeGraph (the same signal aichat's Theme Studio uses); each holds one html-node per named theme (e.g. \"Nordic Light\", \"Coastal Blue\", \"cocoa\") carrying that theme's full CSS. Call with NO args to list the available theme graphs; call with graphId to list the themes (html-nodes) inside one. Use in the homepage BUILD wizard's theme step to offer the user real, existing themes instead of inventing colors. Read-only.",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'Optional. A theme graph id — returns the themes (html-nodes) inside it. Omit to list all theme graphs.' }
      }
    }
  },
  {
    name: 'get_theme',
    description: "Fetch ONE theme's design tokens so you can apply it when building a page. Returns css_root (the theme's :root{…} block of CSS variables — colors/fonts/radii), detected fonts, uses_google_fonts, and the full theme HTML. APPLY a theme by injecting css_root into the composed page's <style> and building with its var(--…) tokens — the registry layouts/components are theme-aware and consume these. Look up by name (theme label, case-insensitive) or nodeId, within a theme graph (graphId from list_theme_graphs). Do NOT link external CDN fonts.",
    input_schema: {
      type: 'object',
      required: ['graphId'],
      properties: {
        graphId: { type: 'string', description: 'The theme graph id (from list_theme_graphs).' },
        name: { type: 'string', description: 'Theme name / label, e.g. "Nordic Light" (case-insensitive). Provide name or nodeId.' },
        nodeId: { type: 'string', description: 'The theme html-node id, if known instead of name.' }
      }
    }
  },
  {
    name: 'get_layout',
    description: 'Fetch one verified page layout by name (e.g. "holy-grail"). Returns its schema (named slots + responsive rules), its vetted implementation HTML (impl — a CSS-grid skeleton with <div data-slot="NAME"> containers; insert intact), and its real-browser proof. After inserting, fill each data-slot with content or a component (get_component). Call list_layouts first to see what exists.',
    input_schema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Layout name, e.g. "holy-grail". Case-insensitive.' }
      }
    }
  },
  {
    name: 'save_component',
    description: "REGISTER a reusable UI COMPONENT into the Component Registry so it can be inserted intact into future pages (get_component / fill_slot_with_component) — this is how the component library GROWS through the app instead of every app re-implementing the same widget. Store `impl` = the self-contained HTML/CSS/JS (its own <style>+markup+<script>), `schema` = the contract (props/description), and `verify` = the proof. VERIFICATION IS THE SYSTEM'S OPEN FRONTIER: this tool STORES what you pass and defaults to UNVERIFIED — pass verify:{verdict:'PASS', verifiedDate, method} ONLY after you have actually observed the component working in a real rendered browser; never mark PASS from source inspection. Pass overwrite:true to replace an existing component. Superadmin only. Stored in the Component Registry graph (4072b898), NOT hardcoded in code — visible/manageable as a graph node.",
    input_schema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'kebab-case component name, e.g. "grid-builder", "stat-card".' },
        impl: { type: 'string', description: 'The self-contained HTML/CSS/JS to store and later insert intact (its own <style>, markup, <script>). Provide this OR fromNodeId.' },
        fromNodeId: { type: 'string', description: "Instead of pasting a large impl inline, read it from an html-node you already built + verified: pass fromNodeId (+ fromGraphId) and the node's full HTML becomes the impl. This is the build→verify→register-from-node workflow." },
        fromGraphId: { type: 'string', description: 'The graph containing fromNodeId (defaults to graphId if omitted).' },
        fromUrl: { type: 'string', description: "Read the impl from an https URL on a vegvisr origin (api.vegvisr.org, knowledge.vegvisr.org, vegvisr.org). The right way to register a BUILD ARTEFACT — a generated component is tens of thousands of characters and must not travel through a tool-call argument. Other hosts are refused: a registry component is served onto user pages." },
        schema: { type: 'object', description: 'The contract: { description, props: {name: "..."} }. Optional but recommended.' },
        schemaProps: { type: 'object', description: 'Overwrite only: props to ADD to the stored schema ({ name: { type, attr, default, description } }), keeping every existing prop. An overwrite without schema keeps the stored schema as it is.' },
        description: { type: 'string', description: 'One-line human description (stored in node info).' },
        verify: { type: 'object', description: "Proof of real-browser verification: { verdict: 'PASS'|'UNVERIFIED', verifiedDate, method, note }. Defaults to UNVERIFIED. Only PASS after an actual rendered-page observation." },
        delivery: { type: 'string', enum: ['inline', 'graph-js'], description: "How pages get this component. Omit (or 'inline') for a small self-contained HTML fragment that is pasted into each page — the default and right choice for buttons/widgets like theme-toggle. Use 'graph-js' ONLY when impl is PLAIN JavaScript (no <script> wrapper, no markup) that should be SERVED from https://api.vegvisr.org/components/<name>.js: api-worker reads this same registry node and returns metadata.impl as application/javascript, so pages carry one <script src> line and a single edit here updates every page with no republish. Correct for large shared renderers; a broken edit breaks every referencing page at once, so verify first." },
        overwrite: { type: 'boolean', description: 'Replace an existing component of this name. Default false.' }
      }
    }
  },
  {
    name: 'set_contact_route',
    description: "Point the contact-form on ONE html-node at ONE chat group. The <contact-form> component has NO group attribute and never did — do not invent one. Its data-graph + data-node ARE the route key: brand-worker's /__contact/submit looks up KV c:route:<graphId>:<nodeId> and posts the submission to that route's group as its bot. With no route registered the submission silently falls back to a default group, which is why a new contact form appears to work but nothing arrives. This tool writes the route; the page and the component are not touched. Give the group BY NAME (groupName) — it is resolved, and the bot is chosen and checked for you. The tool refuses when the group has no active bot or the given bot is not a member, because brand-worker posts as a BOT and group-chat-worker answers 403 otherwise — a failure that would otherwise surface only as a 502 AFTER the sender received an SMS code. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId'],
      properties: {
        graphId: { type: 'string', description: 'Graph holding the html-node with the contact-form. Must match the mount element data-graph.' },
        nodeId: { type: 'string', description: 'The html-node id. Must match the mount element data-node.' },
        groupName: { type: 'string', description: 'Chat group that receives submissions, BY NAME (e.g. "SlowYou Kontakt"). Resolved for you — no need to look the id up first. Give this or groupId.' },
        groupId: { type: 'string', description: 'Chat group id, if you already have it. Otherwise use groupName.' },
        botId: { type: 'string', description: 'Optional. The bot that posts into the group. Omit when the group has exactly one bot — it is chosen and verified for you. The tool REFUSES if the bot is not an active member, because group-chat-worker would reject every submission with 403.' }
      }
    }
  },
  {
    name: 'save_layout',
    description: "REGISTER a reusable page LAYOUT into the Component Registry (apply_layout / get_layout will then offer it). `impl` MUST be a CSS-grid skeleton containing <div data-slot=\"NAME\"> containers (that is what apply_layout fills). Same verification contract as save_component: stored UNVERIFIED unless you pass verify:{verdict:'PASS',...} after a real rendered-browser test at multiple widths. Pass overwrite:true to replace. Superadmin only. Stored in the Component Registry graph (4072b898).",
    input_schema: {
      type: 'object',
      required: ['name', 'impl'],
      properties: {
        name: { type: 'string', description: 'kebab-case layout name, e.g. "sidebar-builder".' },
        impl: { type: 'string', description: 'CSS-grid skeleton with <div data-slot="NAME"> containers + its own <style>. Must contain data-slot=.' },
        schema: { type: 'object', description: 'The contract: { description, slots: ["header","main",...], responsive: "..." }.' },
        description: { type: 'string', description: 'One-line description.' },
        verify: { type: 'object', description: "Real-browser proof: { verdict:'PASS'|'UNVERIFIED', verifiedDate, method }. Defaults UNVERIFIED." },
        overwrite: { type: 'boolean', description: 'Replace an existing layout of this name. Default false.' }
      }
    }
  },
  {
    name: 'fill_slot_with_component',
    description: "ASSEMBLY primitive: fetch a registered component's verified impl and splice it into a named layout slot ([data-slot=\"NAME\"]) of an html-node, in ONE deterministic call. This is the 'app = layout + components + content' model made concrete: apply_layout to get the slots, then fill_slot_with_component to populate them — no hand-writing, no exact-string matching. If the node has no [data-slot=\"<slot>\"] container it tells you to apply a layout first. position 'end' (default) / 'start'. Returns version + charDelta. Superadmin only.",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId', 'slot', 'component'],
      properties: {
        graphId: { type: 'string', description: 'The graph ID' },
        nodeId: { type: 'string', description: 'The html-node ID (must already have a layout applied so slots exist)' },
        slot: { type: 'string', description: 'The layout slot name to fill, e.g. "main", "aside", "header".' },
        component: { type: 'string', description: 'A registered component name (see list_components).' },
        position: { type: 'string', enum: ['start', 'end'], description: "'end' (default) appends inside the slot; 'start' prepends." }
      }
    }
  },
  {
    name: 'get_component_options',
    description: "Which components with changeable settings are on a live page, and what each setting is NOW — e.g. on gruppesamtaler.enkelendring.no: graph-portfolio with search=off, filters=on, sort=updated. For each option: the value in force, whether the page sets it or the component's default applies, the allowed values, and what it does. USE THIS for 'what can I change on my page?', 'is search on?', and BEFORE set_component_option, so you propose a change from what is there. canChange says whether the signed-in person may change them (the World's founder or a Superadmin). Read-only; it changes nothing. A page the person cannot read is refused.",
    input_schema: {
      type: 'object',
      required: ['host'],
      properties: {
        host: { type: 'string', description: 'The live site, e.g. "gruppesamtaler.enkelendring.no". A full URL works too.' }
      }
    }
  },
  {
    name: 'set_component_option',
    description: "Change ONE setting of a served component on a live page and republish that page — e.g. turn on the search field of the graph portfolio on gruppesamtaler.enkelendring.no. A served component (graph-portfolio) is one piece of code for every site; what a page decides is the component's settings, and this sets one of them without touching anything else on the page. Give the host, the component, the option and the value. graph-portfolio options: search (on|off), filters (auto|on|off), sort (updated|title|nodes), columns (auto|1-6), gap (0-64), limit (0-500), badges (all|0-20 — meta-area badges per card), categories (all|0-20 — the graph's own category badges per card, 0 = none), lang (no|en), title (text), hidden (comma-separated graph IDs to hide from visitors, or empty to show all). Allowed for a Superadmin, and for the FOUNDER of the World the host belongs to — a founder cannot edit or publish the page any other way. THE CHANGE GOES LIVE AT ONCE: say what will change and get a yes first, or call it with dryRun:true to see what would change. Refused, with nothing changed, when the option or value is not on the list, when the page has several of the component and no instance is given, or (for a founder) when the page has unpublished changes. If the republish cannot be verified the page's source is put back. A setting the component does not have yet (new behaviour) is a change to the component itself and is not done here.",
    input_schema: {
      type: 'object',
      required: ['host', 'component', 'option', 'value'],
      properties: {
        host: { type: 'string', description: 'The live site the component is on, e.g. "gruppesamtaler.enkelendring.no". A full URL works too.' },
        component: { type: 'string', description: 'The served component, e.g. "graph-portfolio".' },
        option: { type: 'string', description: 'The setting, e.g. "search".' },
        value: { type: 'string', description: 'The new value, e.g. "on".' },
        instance: { type: 'number', description: 'Only when the page has several of the component: which one (1-based). The refusal lists them.' },
        dryRun: { type: 'boolean', description: 'true: report what would change, change nothing.' }
      }
    }
  },
  {
    name: 'insert_component',
    description: "Put a Component Registry component on an html-node page in ONE deterministic call — the ONLY way to add an INLINE registry component (theme-picker / Theme Catalog, theme-toggle, site-footer, grid-builder, trash-zone, …). The SERVER reads the verified impl from the registry and splices it in: you never paste, retype or 'fix' component code, so it cannot arrive cut, rewritten or twice. Re-running it UPGRADES or REPAIRS the component on that page (it lives in one owned block that is replaced) and removes earlier copies of the same component. Default placement is just before </body> (right for floating/self-mounting widgets such as the theme-picker); pass target (e.g. 'nav', '#header', '[data-slot=\"aside\"]') to place it inside an element. The result lists suspectedLeftovers — scripts that look like earlier hand-written attempts at the same feature, with the nth remove_html_element uses — re-run with removeSuspected:true when they are. It also reports authBarMissing when a Superadmin/Admin-only component has no <vegvisr-auth> login bar on the page. For served (graph-js) components (contact-form, image-gallery, vegvisr-fulltext) use get_component instead. Superadmin only. Saved as a new version, not live until published.",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId', 'component'],
      properties: {
        graphId: { type: 'string', description: 'The graph containing the html-node.' },
        nodeId: { type: 'string', description: 'The html-node to put the component on.' },
        component: { type: 'string', description: 'Registered component name from list_components, e.g. "theme-picker".' },
        target: { type: 'string', description: "Optional selector to place the component INSIDE (tag, '.class', '#id', '[data-slot=\"header\"]'). Omit to insert before </body>." },
        position: { type: 'string', enum: ['start', 'end'], description: "Only with target: 'end' (default) appends inside it, 'start' prepends." },
        nth: { type: 'number', description: 'If target matches several elements, which one (1-based).' },
        removeSuspected: { type: 'boolean', description: 'Also delete the scripts a previous run listed as suspectedLeftovers (earlier hand-written attempts at the same component). Default false.' }
      }
    }
  },
  {
    name: 'bind_node_text',
    description: "Show a NODE's TEXT on an html-node page as an EDITABLE bound-text block, in ONE deterministic call — the ONLY approved way to display editable node text. Use whenever the user says \"show the text from node X on the page\", \"put the about/intro/preparations text on the page\", \"make this section editable\", or \"so I/admins can edit it directly\". Does BOTH steps atomically and idempotently: (1) inserts the verified bound-text component if the page doesn't already have it; (2) places a <div data-bound-node=\"…\" data-bound-graph=\"…\"> marker (with the REAL graph id) where the text goes. The page then renders the node's markdown and gives Superadmin/Admin a hover pencil that saves edits back to the source node; visitors see read-only rendered text. NEVER hand-roll a getknowgraph fetch for node text (that is read-only) and NEVER delegate_to_html_builder for this. Superadmin only.",
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId', 'sourceNodeId'],
      properties: {
        graphId: { type: 'string', description: 'The graph containing the html-node to edit.' },
        nodeId: { type: 'string', description: 'The html-node ID to add the editable text block to.' },
        sourceNodeId: { type: 'string', description: 'The node whose text (info) to display and make editable.' },
        sourceGraphId: { type: 'string', description: 'Graph of the source node, if DIFFERENT from graphId (cross-graph binding). Defaults to graphId.' },
        target: { type: 'string', description: "Optional selector (tag or '#id' or [data-slot=\"main\"]) to place the marker INSIDE. Omit to append before </body>." },
        nth: { type: 'number', description: 'If target matches several elements, which one (1-based).' }
      }
    }
  },
  {
    name: 'create_world_member_page',
    description: 'Build a World\'s member page ("Min side") from the shared World member-page template and install the chat workspace in it. Reads the World from the registry (name, founder, tag, community group) — register_world_founder first. Everything World-specific is a setting: name, brand mark, colours, founder, and the ids of the meeting room, common-info graph and personal graphs; a World without those does not show those tabs. The page reads its groups and its community from /world-chat-groups, so no chat id is written into it. Creates a new graph for the page when no graphId is given, prepares the login gate for minside.<domain>, and does NOT publish: run create_subdomain for minside.<domain> and publish_html_node afterwards. Use overwrite:true to rebuild an existing page from the template — a rebuild KEEPS whatever the founder changed inside the named anchors of the page (pass discard_edits:true for a clean page instead). The template itself is data: WORLD_TEMPLATES["template:world-member-page"] when it exists, else the copy bundled with the worker as a seed; edit it with save_world_founder_template and the result says which was used.',
    input_schema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. vegr.ai.' },
        discard_edits: { type: 'boolean', description: "Rebuild from the template WITHOUT carrying the founder's anchored edits across. Default false — a rebuild keeps them." },
        graphId: { type: 'string', description: 'Existing graph to put the page in. Omit to create a new graph named "<World> | Min side".' },
        nodeId: { type: 'string', description: 'Node id for the page. Default member-page-<domain stem>.' },
        world_name: { type: 'string', description: 'Display name. Default: the registered World name.' },
        world_mark: { type: 'string', description: 'Short mark in the logo circle. Default: the display name.' },
        world_tag: { type: 'string', description: 'Content tag without #, e.g. VEGR. Default: the registered meta_area_tag.' },
        founder_email: { type: 'string', description: 'Who counts as leader on the page. Default: the registered founder.' },
        brand_colour: { type: 'string', description: 'Main colour as hex, e.g. #17634b.' },
        accent_colour: { type: 'string', description: 'Accent colour as hex.' },
        logo_url: { type: 'string', description: 'Logo for the login gate.' },
        team_meeting_id: { type: 'string', description: 'Realtime meeting id for the Møterom tab. Omit to hide that tab.' },
        common_graph_id: { type: 'string', description: 'Graph behind the Felles Info tab. Omit to hide that tab.' },
        personal_graph_id: { type: 'string', description: 'Graph behind the Min Info tab. Omit to hide that tab.' },
        personal_user_id: { type: 'string', description: 'The only user who may open Min Info, when that tab is used.' },
        section_types: { type: 'object', description: 'Optional map of node id to section type (e.g. aktuelt, kalender) that orders the Felles Info sections.' },
        email_alerts: { type: 'boolean', description: 'Show the e-mail alert switches. Default false; the alert e-mails themselves are still NIBI-only in group-chat-worker.' },
        overwrite: { type: 'boolean', description: 'Rebuild an existing page node from the template (replaces its content).' }
      }
    }
  },
  {
    name: 'setup_chat_workspace',
    description: 'Put the registered chat workspace (Component Registry entry chat-workspace, delivery "embedded") into a World member page html-node, or update the copy it carries. Uses the release the registry names (or an earlier version for rollback), refuses a bundle whose SHA-256 does not match, replaces the page\'s embedded copy (const workspaceComponent = "data:…") and records version, hash and source tag in the node\'s metadata.chatWorkspace. The page must already contain the workspace host from the World member-page template; this tool never builds a page or picks chat groups (the page reads the World\'s groups from /world-chat-groups). Idempotent: an up-to-date page is left unchanged. Does not publish: call publish_html_node afterwards.',
    input_schema: {
      type: 'object',
      required: ['graphId', 'nodeId'],
      properties: {
        graphId: { type: 'string', description: 'Graph holding the World member page.' },
        nodeId: { type: 'string', description: 'The member page html-node.' },
        version: { type: 'string', description: 'Optional release version, e.g. "0.3.0", to install an earlier release (rollback). Default: the version the registry names.' }
      }
    }
  },
  {
    name: 'get_secure_worker_template',
    description: 'Return the canonical Vegvisr server-side auth pattern and worker template for new Cloudflare Workers. ALWAYS call this before deploy_worker when creating or modifying a privileged worker that updates data, deletes data, reads private user data, or deploys infrastructure. Includes secure admin and user-scoped templates plus mandatory rules.',
    input_schema: {
      type: 'object',
      properties: {
        templateType: {
          type: 'string',
          enum: ['admin', 'user-scoped', 'public-readonly', 'all'],
          description: 'Which secure worker template to return. Use "admin" for privileged mutations, "user-scoped" for logged-in user actions, "public-readonly" for public data. Default: "all".'
        }
      }
    }
  },
  {
    name: 'create_capability_blueprint',
    description: 'Classify a natural-language capability request and return the governed implementation plan. Use this FIRST when the user asks to add/create/build a new capability for the agent. It determines whether the capability is public-readonly, user-scoped, or privileged/admin; recommends the implementation path; tells you which secure template flow to use; and indicates when the capability should be treated as a worker-plus-template package with ordered phases.',
    input_schema: {
      type: 'object',
      required: ['request'],
      properties: {
        request: {
          type: 'string',
          description: 'The user\'s natural-language capability request.'
        },
        preferredImplementation: {
          type: 'string',
          enum: ['worker', 'tool', 'html-app', 'graph-template', 'auto'],
          description: 'Optional implementation hint. Default: auto.'
        },
        answers: {
          type: 'object',
          description: 'Optional structured answers from a prior clarification step. Use this when the user has already answered follow-up questions.',
          properties: {
            deliveryMode: {
              type: 'string',
              enum: ['backend-only', 'simple-admin-form', 'reusable-template'],
              description: 'How the capability should be delivered.'
            },
            targetScope: {
              type: 'string',
              enum: ['self', 'selected-user', 'both'],
              description: 'Whether the action affects only the current user, another selected user, or both.'
            },
            mutableFields: {
              type: 'array',
              items: { type: 'string' },
              description: 'Editable fields such as ["bio"].'
            },
            identifierField: {
              type: 'string',
              description: 'Primary lookup field, e.g. "email".'
            },
            tableName: {
              type: 'string',
              description: 'Target D1 table if already known, e.g. "config".'
            }
          }
        }
      }
    }
  },
  {
    name: 'build_capability_worker_scaffold',
    description: 'Generate a governed Worker scaffold from a capability blueprint. Use this after create_capability_blueprint when the recommended implementation is a worker. It applies the canonical secure worker template and produces scaffold code for a specific endpoint and D1 action, reducing freeform worker generation.',
    input_schema: {
      type: 'object',
      required: ['workerName', 'templateType', 'endpointPath', 'actionType'],
      properties: {
        workerName: {
          type: 'string',
          description: 'Worker script name, e.g. "user-bio-admin".'
        },
        templateType: {
          type: 'string',
          enum: ['admin', 'user-scoped', 'public-readonly'],
          description: 'Template chosen from the capability blueprint.'
        },
        endpointPath: {
          type: 'string',
          description: 'Endpoint path such as "/update-bio".'
        },
        method: {
          type: 'string',
          enum: ['GET', 'POST', 'PUT', 'DELETE'],
          description: 'HTTP method. Default: POST.'
        },
        actionType: {
          type: 'string',
          enum: ['update', 'insert', 'delete', 'select'],
          description: 'CRUD action to scaffold.'
        },
        tableName: {
          type: 'string',
          description: 'D1 table name if the worker uses D1.'
        },
        identifierField: {
          type: 'string',
          description: 'Primary lookup field, e.g. "email".'
        },
        mutableFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Fields the endpoint may update or insert.'
        },
        responseFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Fields to return in the success response.'
        },
        capabilitySummary: {
          type: 'string',
          description: 'Short human description of what the capability does.'
        },
        allowEmptyFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Fields that may legally be empty string, e.g. ["bio"].'
        }
      }
    }
  },
  {
    name: 'deploy_worker',
    description: 'Deploy or modify a Cloudflare Worker via the API. Can create new workers or update existing ones. The worker code (ES module JavaScript) is uploaded and deployed instantly — no wrangler or git needed. Use when the user asks to create a new worker, modify an existing endpoint, add functionality to a worker, or fix a bug in a deployed worker. Requires Superadmin role. For new capabilities, first call create_capability_blueprint, then build_capability_worker_scaffold or get_secure_worker_template before deploy_worker. Never trust x-user-role or other client-supplied identity headers.',
    input_schema: {
      type: 'object',
      required: ['workerName', 'code'],
      properties: {
        workerName: {
          type: 'string',
          description: 'The worker script name (e.g., "my-new-worker"). Used in the URL: https://<name>.torarnehave.workers.dev'
        },
        code: {
          type: 'string',
          description: 'Full ES module JavaScript code for the worker. Must export default with a fetch handler.'
        },
        enableSubdomain: {
          type: 'boolean',
          description: 'Enable workers.dev subdomain route. Default: true'
        },
        compatibilityDate: {
          type: 'string',
          description: 'Cloudflare compatibility date. Default: 2024-11-01'
        },
        registerInGraph: {
          type: 'boolean',
          description: 'Register the worker as a system-worker node in graph_system_registry. Default: true'
        },
        description: {
          type: 'string',
          description: 'Human-readable description of what this worker does. Stored in graph_system_registry info field so other agents can understand when to invoke it.'
        },
        domain: {
          type: 'string',
          description: 'Custom domain for this worker (e.g. "admin-bio-updater.vegvisr.org"). Defaults to workerName.torarnehave.workers.dev'
        },
        binding: {
          type: 'string',
          description: 'Cloudflare service binding name if this worker is wired as a binding (e.g. "KG_WORKER"). Leave blank for API-only workers.'
        },
        endpoints: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of endpoint paths this worker exposes (e.g. ["/update-bio", "/get-bio"]). Helps agents know what to call.'
        },
      }
    }
  },
  {
    name: 'register_deployed_worker',
    description: 'Register or update a worker in graph_system_registry without deploying it. Use this to register workers that were deployed outside this agent, fix stale registry entries, or add missing registry nodes after a deploy. Requires Superadmin role.',
    input_schema: {
      type: 'object',
      required: ['workerName'],
      properties: {
        workerName: {
          type: 'string',
          description: 'The worker script name (e.g. "admin-bio-updater")'
        },
        description: {
          type: 'string',
          description: 'Human-readable description of what this worker does'
        },
        domain: {
          type: 'string',
          description: 'Domain for this worker. Defaults to workerName.torarnehave.workers.dev'
        },
        binding: {
          type: 'string',
          description: 'Cloudflare service binding name if applicable'
        },
        endpoints: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of endpoint paths this worker exposes'
        },
      }
    }
  },
  {
    name: 'register_capability_worker',
    description: 'Register an OpenAPI-publishing worker as a first-class capability provider for the Agent Builder. After registration, the worker\'s OpenAPI operations are auto-discovered on the next /tools fetch and become callable tools — no agent-worker code change needed. Use this any time you want a deployed worker that exposes /openapi.json (or any /<prefix>/openapi.json) to extend the agent\'s capabilities. Upserts by `binding`: if a system-worker node with the same binding already exists in graph_system_registry, its metadata is updated in place; otherwise a new node is added. The in-isolate OpenAPI cache is cleared so the worker\'s tools appear on the next request.',
    input_schema: {
      type: 'object',
      required: ['binding', 'name', 'openapi_url'],
      properties: {
        binding: {
          type: 'string',
          description: 'The Cloudflare service-binding name as configured in the agent-worker\'s wrangler.toml (e.g. "VEMOTION_WORKER", "ALBUMS_WORKER"). Must already be bound — registration without a matching env binding is allowed but the worker\'s tools won\'t actually be reachable until the binding exists.'
        },
        name: {
          type: 'string',
          description: 'The Cloudflare worker script name (matches the binding\'s target — e.g. "vemotion-worker"). Used as the URL host for service-binding fetches: https://<name>/<path>.'
        },
        openapi_url: {
          type: 'string',
          description: 'Where the worker serves its OpenAPI spec. Either an absolute URL (https://...) or a path relative to the worker base. For workers whose spec lives at the root use "/openapi.json"; for workers that prefix their routes (e.g. Vemotion at api.vegvisr.org/vemotion/*) use the matching path like "/vemotion/openapi.json".'
        },
        label: {
          type: 'string',
          description: 'Human-readable label for the registry node (e.g. "Vemotion Worker"). Defaults to the binding name.'
        },
        domain: {
          type: 'string',
          description: 'Public domain the worker is reachable on (e.g. "api.vegvisr.org"). Informational; not used for tool dispatch.'
        },
        description: {
          type: 'string',
          description: 'Brief description of what capabilities this worker provides. Shown to the agent and to humans browsing the registry.'
        },
        tool_prefix: {
          type: 'string',
          description: 'Optional prefix prepended to every tool name derived from the worker\'s operationIds (e.g. "kg_"). Omit for no prefix — operation IDs are used as-is (snake_cased). Useful to namespace tool names and avoid collisions with existing tools.'
        },
        auth: {
          type: 'string',
          enum: ['service-binding-superadmin', 'x-api-token', 'none'],
          description: 'How the agent should authenticate calls to this worker. service-binding-superadmin (default): sends `x-user-role: Superadmin` header via the service binding. x-api-token: forwards the calling user\'s emailVerificationToken as X-API-Token. none: no auth header.'
        },
        tool_blocklist: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of fully-qualified tool names (after tool_prefix is applied) to exclude from discovery. Use to prevent collisions with hardcoded tools or to hide internal endpoints.'
        }
      }
    }
  },
  {
    name: 'read_worker',
    description: 'List all deployed Cloudflare Workers or get details about a specific worker. Use to inspect current state before modifying. Superadmin only.',
    input_schema: {
      type: 'object',
      properties: {
        workerName: {
          type: 'string',
          description: 'If provided, get details for this specific worker. If omitted, lists all workers.'
        },
      }
    }
  },
  {
    name: 'delete_worker',
    description: 'Delete a Cloudflare Worker. Requires Superadmin role. Use with caution — this removes the worker from Cloudflare entirely. For privileged workers, confirm the replacement path before deleting.',
    input_schema: {
      type: 'object',
      required: ['workerName'],
      properties: {
        workerName: {
          type: 'string',
          description: 'The worker script name to delete'
        },
        removeFromGraph: {
          type: 'boolean',
          description: 'Also remove the system-worker node from graph_system_registry. Default: true'
        },
      }
    }
  },
  {
    name: 'invoke_registry_worker',
    description: 'Call a deployed worker that exists in graph_system_registry, even when it is not available as a first-class tool in the current model path. Use this for deployed capability workers such as admin-bio-updater. Pass the worker name, endpoint path, HTTP method, and JSON body. For update-style workers, read the current value first and send the full merged replacement value unless the worker explicitly supports patch semantics.',
    input_schema: {
      type: 'object',
      required: ['workerName'],
      properties: {
        workerName: {
          type: 'string',
          description: 'Registered worker name, id, or label (for example "admin-bio-updater").'
        },
        endpointPath: {
          type: 'string',
          description: 'Worker endpoint path. Default: "/". Example: "/update-bio".'
        },
        method: {
          type: 'string',
          enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
          description: 'HTTP method to use. Default: POST.'
        },
        query: {
          type: 'object',
          description: 'Optional query parameters as key-value pairs.'
        },
        body: {
          type: 'object',
          description: 'Optional JSON body to send to the worker.'
        }
      }
    }
  },
  {
    name: 'delegate_to_html_builder',
    description: 'Delegate an HTML building or editing task to the specialized HTML Builder subagent. Use this when the user asks to create, edit, debug, fix, or redesign an HTML app. The subagent has focused HTML expertise and tools for reading specific sections of large HTML files. Use this instead of calling edit_html_node directly.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph containing the HTML node'
        },
        nodeId: {
          type: 'string',
          description: 'The html-node ID to work on. Omit for new HTML creation.'
        },
        task: {
          type: 'string',
          description: 'What to do: create, edit, fix errors, redesign, etc. Include all user requirements and any error messages from the console.'
        },
        consoleErrors: {
          type: 'array',
          items: { type: 'string' },
          description: 'Console error messages from the HTML preview, if any.'
        }
      },
      required: ['graphId', 'task']
    }
  },
  {
    name: 'delegate_to_kg',
    description: 'Delegate knowledge graph operations to the specialized KG subagent. Use this when the user asks to: create a graph, add/edit/remove nodes, manage edges, export data to a graph, search for graphs, organize content, or read/analyze graph content. The subagent knows all KG API conventions, node types, and formatting rules. Use this instead of calling graph/node tools directly.',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do: create graph, add nodes, export data, read content, search, etc. Include all context the subagent needs.'
        },
        graphId: {
          type: 'string',
          description: 'The graph ID to work with. Omit for new graph creation or search tasks.'
        },
        nodeId: {
          type: 'string',
          description: 'A specific node ID to work with, if applicable.'
        },
        world: {
          type: 'string',
          description: "Where a NEW graph is to be stored: a World's domain, e.g. \"sodesign.no\", when the user says the graph should live in their (or a founder's) World or own storage. The subagent's create_graph is then made there — pass it here rather than only in the task text, which the subagent may not act on. Omit for the platform's normal storage."
        }
      },
      required: ['task']
    }
  },
  {
    name: 'list_bots',
    description: 'List all active AI chatbots in the Hallo Vegvisr system. Returns bot names, usernames, models, graph IDs, and creation dates.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'get_bot',
    description: 'Get detailed information about a specific AI chatbot, including its configuration and which groups it belongs to.',
    input_schema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: 'Bot UUID' }
      },
      required: ['botId']
    }
  },
  {
    name: 'update_chat_bot',
    description: 'Update an AI chatbot configuration. Can change name, system prompt, knowledge graph, avatar, model, temperature, tools, and active status. Superadmin only.',
    input_schema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: 'Bot UUID to update' },
        name: { type: 'string', description: 'New display name' },
        systemPrompt: { type: 'string', description: 'New system prompt' },
        graphId: { type: 'string', description: 'Knowledge graph ID for bot personality' },
        avatarUrl: { type: 'string', description: 'Avatar image URL' },
        model: { type: 'string', description: 'Claude model to use' },
        temperature: { type: 'number', description: 'Response temperature 0-1' },
        maxTurns: { type: 'number', description: 'Max tool-use turns per response' },
        tools: { type: 'array', items: { type: 'string' }, description: 'Bot tools: search_knowledge, read_node, web_search, translate' },
        isActive: { type: 'boolean', description: 'Set to false to deactivate' }
      },
      required: ['botId']
    }
  },
  {
    name: 'delegate_to_chat',
    description: 'Delegate chat group tasks to the Chat Groups subagent. Use this for: list/create/delete/update groups, list members, add/remove members, send messages, read messages, create/close/view polls, get group statistics. Do NOT use this for bot management — use delegate_to_bot instead.',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do: create group, add members, create poll, get stats, etc. Include all context the subagent needs.'
        },
        groupId: {
          type: 'string',
          description: 'The chat group UUID to work with, if known.'
        },
        groupName: {
          type: 'string',
          description: 'The chat group name to work with. The subagent resolves it to a UUID.'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'delegate_to_bot',
    description: 'Delegate bot MANAGEMENT tasks to the specialized Bot Management subagent. Use this for: list/create/update/delete bots, get bot details, add/remove bots from groups, change bot configuration (model, temperature, tools, personality graph), or asking the bot to GENERATE a contextual reply from conversation. DO NOT use this when the user asks you to make a bot post a SPECIFIC, verbatim message (e.g. "tell the group X", "post Y as @botname", "have @creative say Z") — for that, call `bot_send_message` directly, which posts the literal text. delegate_to_bot uses trigger_bot_response under the hood and that auto-generates the bot\'s reply, DISCARDING any verbatim text.',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do: list bots, create bot, update bot config, remove bot, trigger response, etc. Include all context the subagent needs.'
        },
        botId: {
          type: 'string',
          description: 'The bot UUID to work with, if known.'
        },
        groupId: {
          type: 'string',
          description: 'The chat group UUID, if relevant.'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'list_agents',
    description: 'List all active AI agents configured in the Agent Builder. Returns agent names, descriptions, models, tools, and avatar URLs.',
    input_schema: {
      type: 'object',
      properties: {},
    }
  },
  {
    name: 'get_agent',
    description: 'Get detailed configuration for a specific agent by ID. Returns name, description, system prompt, model, temperature, tools, metadata (including chatBotId), and avatar URL.',
    input_schema: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description: 'The agent ID (e.g. "agent_abc12345")'
        }
      },
      required: ['agentId']
    }
  },
  {
    name: 'create_agent',
    description: 'Create a new AI agent with a name and optional configuration. Returns the new agent ID.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name for the agent (required)' },
        description: { type: 'string', description: 'Short description of what the agent does' },
        systemPrompt: { type: 'string', description: 'System prompt that defines the agent behavior' },
        model: { type: 'string', description: 'LLM model ID. Use stable names so Anthropic snapshot retirements do not break the agent. Options: claude-haiku-4-5-20251001 (fast/cheap), claude-sonnet-4-6 (balanced), claude-opus-4-8 (most capable).' },
        temperature: { type: 'number', description: 'Temperature (0.0–1.0). Default 0.3' },
        maxTokens: { type: 'integer', description: 'Max response tokens. Default 4096' },
        tools: { type: 'array', items: { type: 'string' }, description: 'Array of tool names the agent can use' },
        avatarUrl: { type: 'string', description: 'URL to avatar image' },
      },
      required: ['name']
    }
  },
  {
    name: 'update_agent',
    description: 'Update an existing agent configuration. Only provided fields are changed.',
    input_schema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'The agent ID to update' },
        name: { type: 'string', description: 'New display name' },
        description: { type: 'string', description: 'New description' },
        systemPrompt: { type: 'string', description: 'New system prompt' },
        model: { type: 'string', description: 'New model ID' },
        temperature: { type: 'number', description: 'New temperature' },
        maxTokens: { type: 'integer', description: 'New max tokens' },
        tools: { type: 'array', items: { type: 'string' }, description: 'New tool list' },
        avatarUrl: { type: 'string', description: 'New avatar URL' },
        metadata: { type: 'object', description: 'New metadata object' },
      },
      required: ['agentId']
    }
  },
  {
    name: 'deactivate_agent',
    description: 'Soft-delete an agent by setting is_active = 0. The agent can be reactivated later.',
    input_schema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'The agent ID to deactivate' }
      },
      required: ['agentId']
    }
  },
  {
    name: 'upload_agent_avatar',
    description: 'Upload a base64-encoded image as an agent avatar. The image is stored in R2 via photos-worker and the URL is saved on the agent.',
    input_schema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'The agent ID to set the avatar for' },
        base64: { type: 'string', description: 'Base64-encoded image data (PNG, JPG, or WebP)' },
        mediaType: { type: 'string', description: 'MIME type (e.g. "image/png"). Default: image/png' },
        filename: { type: 'string', description: 'Optional filename for the image' },
      },
      required: ['agentId', 'base64']
    }
  },
  {
    name: 'delegate_to_agent_builder',
    description: 'Delegate agent management tasks to the Agent Builder subagent. Use this for ALL questions about AI agents — including: list/create/update/delete agents, get agent details, change agent configuration (model, temperature, tools, system prompt), upload agent avatars. If the user asks anything about agents, agent creation, agent configuration, how many agents they have, or agent avatars, ALWAYS delegate here. Do NOT use this for chatbot/bot management — use delegate_to_bot instead.',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do: list agents, create agent, update config, upload avatar, etc. Include all context.'
        },
        agentId: {
          type: 'string',
          description: 'The agent ID to work with, if known.'
        }
      },
      required: ['task']
    }
  },
  // -------------------------------------------------------------------------
  // Contact Management
  // -------------------------------------------------------------------------
  {
    name: 'delegate_to_albums',
    description: 'Delegate photo album / image management tasks to the Albums subagent. Use for: listing the user\'s albums, browsing album contents, creating/renaming/deleting albums, adding or removing images from an album, uploading new images from URLs, publishing an album for public sharing (with shareId), or soft-deleting images (with cascade across all albums). The subagent knows the auth + cascade gotchas and the two backing workers (albums.vegvisr.org + photos-api.vegvisr.org).',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do. Include all relevant details: which album, which images (URLs or R2 keys), whether to publish, etc. Examples: "List my albums", "Add these 3 URLs to my Summer-2025 album", "Show what is in album Norse-Gongs", "Publish album Summer-2025 for sharing", "Remove image 1730000000000-1.png from Summer-2025".'
        },
        albumName: {
          type: 'string',
          description: 'Optional: a specific album name the task targets, if the user already named one.'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'delegate_to_contact',
    description: 'Delegate contact management tasks to the Contact subagent. Use for: listing/searching contacts, viewing contact details, adding interaction logs (text or transcribed voice notes), creating or updating contacts. The subagent knows the exact table IDs and column names.',
    input_schema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to do: search contacts, get contact details, add a log entry, list recent interactions, create a contact, etc. Include all relevant details (contact name, note text, interaction type, etc.)'
        },
        contactId: {
          type: 'string',
          description: 'Optional: the _id of a specific contact to work with'
        },
        contactName: {
          type: 'string',
          description: 'Optional: name of the contact (used to look up the contactId if not known)'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'list_contacts',
    description: 'List contacts from the contacts table. Supports filtering by label/tag, by the date a contact was added (createdFrom/createdTo, newest first, `total` is the true count in that window) and pagination. Each contact\'s `_created_at` is when it was written to the table — a bulk import shows the import date.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max results (default 50)' },
        offset: { type: 'number', description: 'Pagination offset' },
        label: { type: 'string', description: 'Filter by label/tag value' },
        createdFrom: { type: 'string', description: 'Only contacts added on or after this date, YYYY-MM-DD (UTC)' },
        createdTo: { type: 'string', description: 'Only contacts added on or before this date, YYYY-MM-DD (UTC, whole day included)' }
      },
      required: []
    }
  },
  {
    name: 'search_contacts',
    description: 'Search contacts by name, company, email, or phone. The search runs in SQL over the ENTIRE contacts table (case-insensitive, Norwegian letters included; every word of the query must appear, in any order, so a partial name like \'Olve Storås\' finds \'Olve Aleksander Storås\') and returns `total` matches plus the first `limit` of them, each with its `_id` (the contactId used by get_contact_logs and add_contact_log). A zero-result answer means the contact genuinely is not in the table — but say the search found nothing, never that the person does not exist, and offer list_contacts if the spelling may differ.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search string to match against name, company, email, phone' },
        limit: { type: 'number', description: 'Max results to return (default 20); `total` reports how many matched' }
      },
      required: ['query']
    }
  },
  {
    name: 'get_contact_logs',
    description: 'THE contact\'s INTERACTION HISTORY — every meeting, Zoom call, phone call, email, message and note logged against them, newest first. This is the same list the Contacts app shows under "Interaction History", so use it for any question about interactions, history, meetings or contact with a person. `list_recordings` is NOT a substitute: it returns only the subset of these entries that carry an audio file. Returns `total` (how many the contact has), the entries themselves, and how many carry an audio recording (`recording_url`). If `total` is larger than the number returned, say so or raise `limit` — never present a truncated history as the complete one.',
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'The _id of the contact' },
        limit: { type: 'number', description: 'Max log entries to return (default 50)' },
        fullNotes: { type: 'boolean', description: 'Return each entry\'s complete note text. Off by default — notes come back flattened and capped at 400 characters, with `notesTruncated` giving the real length.' }
      },
      required: ['contactId']
    }
  },
  {
    name: 'add_contact_log',
    description: 'Add an interaction log entry for a contact. Use after a meeting, call, or any interaction. Can include voice transcription text.',
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'The _id of the contact' },
        contactName: { type: 'string', description: 'Display name of the contact' },
        contact_type: {
          type: 'string',
          enum: ['Meeting', 'Phone Call', 'Zoom', 'Email', 'Message', 'Note', 'Other'],
          description: 'Type of interaction. These are the exact values the Contacts app stores and renders; a Norwegian value such as "Møte" shows up as an unknown type there.'
        },
        notes: { type: 'string', description: 'Notes or transcribed voice content from the interaction' },
        logged_at: { type: 'string', description: 'ISO datetime of the interaction (defaults to now if omitted)' }
      },
      required: ['contactId', 'contactName', 'contact_type', 'notes']
    }
  },
  {
    name: 'create_contact',
    description: 'Create a complete contact record. Name, email, and phone are required; incomplete contacts are rejected.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Full name (required)' },
        email: { type: 'string', description: 'Email address (required)' },
        phone: { type: 'string', description: 'Phone number (required)' },
        company: { type: 'string', description: 'Company/organisation name' },
        job_title: { type: 'string', description: 'Job title / role' },
        tags: { type: 'string', description: 'Comma-separated tags' },
        labels: { type: 'string', description: 'Comma-separated labels (e.g. "Aktiv,Kunde")' },
        notes: { type: 'string', description: 'General notes about the contact' }
      },
      required: ['name', 'email', 'phone']
    }
  },
  {
    name: 'delegate_to_video',
    description: 'Delegate video and streaming tasks to the Video & Streaming subagent. Use this when the user asks to: upload/list/delete Cloudflare Stream videos, create/manage live streams, create cloudflare-video or cloudflare-live nodes, get Stream video playback URLs, or set up RTMP streaming. The subagent talks to the Cloudflare Stream API via videostream-worker. **DO NOT use this for realtime/meeting recordings** — those come from `list_realtime_videos`, already live in the user\'s R2 with a permanent `playUrl`, and are embedded directly as a `video` node. Never upload a realtime recording to Cloudflare Stream.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The graph to add video nodes to. Omit if just managing videos/streams without a graph.'
        },
        nodeId: {
          type: 'string',
          description: 'An existing video node ID to update. Omit for new operations.'
        },
        task: {
          type: 'string',
          description: 'What to do: upload video, list videos, create live stream, add video to graph, etc. Include all user requirements.'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'delegate_to_meeting_graph',
    description: 'Turn a MEETING / INTERVIEW / PODCAST transcript into a STRUCTURED knowledge graph. Use this when the user asks to turn a recording or conversation into a graph, summarise a meeting as a graph, or extract themes/decisions/action points from a recording. Produces an overview node, a participants node, one node per theme, plus decisions, action points, pull quotes, and the full transcript preserved as a final node — NOT one flat wall of text. WORKFLOW: (1) find the recording with list_realtime_videos (meeting/podcast recordings in R2) or list_recordings (audio portfolio / Contact app); (2) call transcribe_audio with saveToGraph:false — pass `recordingKey` for realtime recordings, `audioUrl` for portfolio ones. Transcription happens in the USER\'S BROWSER and the text is NEVER returned to you; the conversation shows only a `[transcript:tx_N]` handle; (3) call this tool with that handle as `transcriptId` — the browser sends its stored transcript straight to the subagent. Pass `transcript` instead ONLY when you genuinely hold the text (e.g. the user pasted it). NEVER ask the user to paste a transcript so you can forward it. Do NOT use transcribe_audio saveToGraph:true when the user wants structure — that path creates a single fulltext node and this tool is the structured alternative. For YouTube videos use delegate_to_youtube_graph instead.',
    input_schema: {
      type: 'object',
      properties: {
        transcriptId: { type: 'string', description: 'The `[transcript:tx_N]` handle from a transcription message, e.g. "tx_1". Use this for anything transcribed by transcribe_audio — the text lives in the user\'s browser, not in your context. Omit to use the most recent transcript.' },
        transcript: { type: 'string', description: 'The full transcript text. Pass this ONLY when you actually hold the text (the user pasted it). For browser-produced transcriptions use transcriptId instead — you do not have the text.' },
        recordingName: { type: 'string', description: 'Human name of the recording, used as a title hint and shown on the overview node.' },
        playUrl: { type: 'string', description: 'Permanent playback URL of the recording, linked from the overview node. Copy verbatim from the list result.' },
        targetLanguage: { type: 'string', description: 'Language for the generated text (e.g. "norwegian", "english"). Defaults to the transcript\'s own language.' },
        metaArea: { type: 'string', description: 'Hashtag meta area for the graph, e.g. "#MEETING #ONBOARDING". Defaults to "#MEETING".' }
      }
    }
  },
  {
    name: 'delegate_to_youtube_graph',
    description: 'Delegate YouTube-to-knowledge-graph creation to the YouTube Graph subagent. Use this when the user provides a YouTube URL (youtu.be/..., youtube.com/watch?v=..., shorts) and asks to create / turn it into / generate a knowledge graph from it. The subagent fetches the transcript via Transcript IO, processes it through the grok-worker, and creates a brand-new graph (never merges into an existing one). Defaults: sourceLanguage=auto, targetLanguage=norwegian.',
    input_schema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The YouTube URL (or bare 11-char videoId) the user supplied.'
        },
        task: {
          type: 'string',
          description: 'What the user asked for, in their own words. Include any language override if they requested one.'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'reorder_nodes',
    description: 'Reorder the nodes in a knowledge graph to a specific sequence. Fetches the full graph, reorders the nodes array to match the provided list of node IDs, and saves it back. Use this when the user asks to reorganise, reorder, or sort nodes. You MUST read_graph first to get the exact node IDs.',
    input_schema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'The ID of the graph whose nodes you want to reorder'
        },
        nodeOrder: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ordered list of node IDs. Nodes will appear in this sequence. Any node IDs not listed will be appended at the end in their original order.'
        }
      },
      required: ['graphId', 'nodeOrder']
    }
  },
  {
    name: 'preflight_world',
    description: "READ-ONLY health check for a World — run it BEFORE setup_world, before a zone move, and whenever something behaves oddly. Answers what is actually TRUE about the World rather than what is assumed: do world_founders and domains agree (a half-registered own_account World with no account id makes every account-resolving tool read the wrong account); is the domain hard-coded in the platform zone lists while living in its own account (this broke create_subdomain and sent publishes into the wrong KV while reporting success); is the stored Cloudflare token still ACCEPTED by Cloudflare (a revoked token still looks 'SET' to anything that only checks for a non-empty string); can every founder actually SIGN IN as the registered founder account (account exists, verified phone, phone not shared with another account — check founder-signin, which also lists other accounts that may be the same person); does the World have its page store, its brand proxy and its publish secret; and are pages still sitting in the PLATFORM store for a domain the platform no longer serves. Writes nothing. Returns a verdict (READY / PROCEED WITH CARE / BLOCKED), a per-check list with a fix for each failure, and the first thing to do. Superadmin only. Code-hardcoded (not in registry). Both the result and every failing check carry a `guide` pointing at the World-founder setup graph (b7f3a1d0-9c52-4e18-a6b4-3f5d8e2c7a91, one node per step) — ALWAYS pass that step title and URL on to the user, so the answer says what to do next, not only what is wrong.",
    input_schema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: "The World domain to inspect, e.g. 'alivenesslab.org'." },
      },
    },
  },
  {
    name: 'setup_world',
    description: "Provision a World in ONE call instead of six prompts. Runs the whole sequence server-side in a fixed order — store credentials, register the World as own_account, create its HTML_PAGES KV, deploy its brand proxy, set its publish secret — and VERIFIES each step by reading the system back (D1 rows, stored ids), never from a tool's own summary. Idempotent: every step checks whether it is already true and is skipped if so, so it is safe to run again after a human step. When something genuinely needs a person (no API token stored yet, no account id known), it stops with ONE instruction and reports which steps were finished; run it again afterwards. Use this INSTEAD of calling set_world_credentials / register_world_founder / provision_world_kv / deploy_world_proxy / set_world_publish_secret one at a time. It does NOT move the zone, attach hosts, publish pages or set up mail — those stay human or separate, and are named in the result. Superadmin only. Code-hardcoded (not in registry). Both the result and every failing check carry a `guide` pointing at the World-founder setup graph (b7f3a1d0-9c52-4e18-a6b4-3f5d8e2c7a91, one node per step) — ALWAYS pass that step title and URL on to the user, so the answer says what to do next, not only what is wrong.",
    input_schema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: "The World domain, e.g. 'alivenesslab.org'." },
        cf_account_id: { type: 'string', description: "The World's OWN Cloudflare account id. Needed the first time; afterwards it is read from what is stored. Pass it whenever you have it — a World registered own_account without one leaves the registry disagreeing with itself." },
        cf_api_token: { type: 'string', description: "DO NOT ASK THE USER TO TYPE A TOKEN INTO THE CHAT. A secret in a prompt is read and logged by the model provider and must then be treated as compromised — one token was burned that way on 2026-09-23. Tell them to paste it in Settings -> World Cloudflare credentials instead, which posts it straight to the worker; then run setup_world again with only cf_account_id and it will find the stored token. Accept this parameter ONLY if the user volunteers a token unprompted, and say plainly that it should be rolled afterwards. Scopes: account Workers Scripts / Workers KV / Workers R2 / Pages / Account Settings Read / Email Sending, and on all zones Zone Read, DNS Edit, Workers Routes, Zone Settings." },
        founder_email: { type: 'string', description: "The account the founder SIGNS IN to (by SMS — the account carrying their verified phone). Required only when the World is not registered yet; otherwise taken from the registry. A new founder goes through register_world_founder's sign-in check: setup_world then stops with needs_signin_confirmation; ask the USER, and on their yes run setup_world again with confirm_signin_account and signin_check." },
        account_holder_email: { type: 'string', description: "The account whose stored Cloudflare credentials open the World's account (e.g. post@<domain>), when it is not the founder's sign-in account. Credentials are stored and read here; founder_email is the fallback." },
        confirm_signin_account: { type: 'string', description: 'Only after the USER confirmed: the founder sign-in account, named again.' },
        signin_check: { type: 'string', description: 'Only after the USER confirmed: the signin_check code from the previous run.' },
      },
    },
  },
  // ── Nodetyper: a World founder's own node types, without MCP or JSON (PLAN-nodetyper-chat.md,
  // 2026-10-18). The rules live in the KG worker's node-type-service.js; these call its
  // /node-types/world/* routes as the signed-in user. There is deliberately NO tool to put a type to
  // use: that is the founder's own click on the card (V1 A), so a model can never make unseen code live.
  {
    name: 'create_node_type',
    description:
      "Create a new node TYPE for the signed-in founder's own World — e.g. a 'Kursmodul' card with fields title, summary, duration, image. " +
      "Use when the user describes a kind of card/content they want in their World. The type name is made from the title; the World is the one they founded (pass world only if they have several). " +
      "fields: what each node of this type holds, as [{label, kind}] with kind one of text, longtext, number, date, link, image (image = an https image URL). " +
      "The type starts with NO look: call change_node_type_look right after to give it one, then the user sees a preview card and puts it to use themselves. " +
      "Talk to the user in plain words: say 'type', 'fields', 'look', 'put to use' — never renderer, approve, slug, metadata or JSON. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: "The name the founder sees, e.g. 'Kursmodul'." },
        description: { type: 'string', description: 'One sentence: what a node of this type holds.' },
        fields: {
          type: 'array',
          description: 'The fields, in the order they are shown.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: "Field name as the founder says it, e.g. 'Varighet'." },
              kind: { type: 'string', enum: ['text', 'longtext', 'number', 'date', 'link', 'image'] },
              key: { type: 'string', description: 'Optional data key; made from the label when omitted.' },
            },
            required: ['label', 'kind'],
          },
        },
        world: { type: 'string', description: 'Only if the founder has several Worlds: which one, e.g. universi.no.' },
      },
      required: ['title', 'description', 'fields'],
    },
  },
  {
    name: 'change_node_type_look',
    description:
      "Give a node type of the founder's World a new LOOK (or change its fields/title) — saved as a DRAFT; it shows nowhere until the founder presses 'Ta i bruk' on the preview card. " +
      "Write impl yourself from the type's fields: an HTML fragment with inline <style> and <script>. The script MUST listen for the message " +
      "`addEventListener('message', e => { const d = e.data; if (d.vegvisrNode !== 'render') return; /* d.node = {id,label,type,info,metadata}, d.theme = 'light'|'dark' */ })` " +
      "and draw into document.body. Field values are in d.node.metadata[<field key>]; d.node.label is the node's name; style both themes (d.theme). Escape text (use textContent). " +
      "The card's height follows its content: never use vh/vmin/vmax units or a height/min-height on html/body. It runs isolated: NO network (no fetch, no external CSS/fonts/scripts), images only from data: or *.vegvisr.org / *.vegr.ai / vegvisr.imgix.net. Height is reported automatically. " +
      "Also pass sample: realistic example values for every field key, so the preview card looks real — but leave image fields empty ('') unless the founder gave a real image URL, and make the look hide the image area when the value is empty or the image fails to load (img onerror). After each change, tell the user to look at the card and press 'Ta i bruk' when it looks right. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'The type name returned by create_node_type or list_my_node_types.' },
        impl: { type: 'string', description: 'The full look: HTML fragment with inline <style> and <script>.' },
        sample: { type: 'object', description: 'Example values per field key for the preview, e.g. {"tittel":"Stillhet som metode","varighet":45}.' },
        sample_label: { type: 'string', description: 'Example node name for the preview.' },
        fields: { type: 'array', description: 'Only when the fields change: the full new list [{label, kind, key?}].', items: { type: 'object' } },
        title: { type: 'string', description: 'Only when the shown name changes.' },
        world: { type: 'string', description: 'Only if the founder has several Worlds.' },
      },
      required: ['type', 'impl'],
    },
  },
  {
    name: 'list_my_node_types',
    description:
      "List the node types of the signed-in founder's own World: each with its title, fields and whether its look is a draft or in use. Use for 'which types do I have', and before changing one. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        world: { type: 'string', description: 'Only if the founder has several Worlds.' },
      },
    },
  },
  {
    name: 'register_world_founder',
    description:
      'Register (or confirm) a World Founder in the world_founders + domains registry. This makes their domain resolve in onboarding-status (domain_source=world-founder-registry), permits them in the me.<domain> login allowlist (system owner + founder), and links the World content tag. Superadmin only. Idempotent — safe to re-run. Pure D1 registry write; does NOT touch Cloudflare. Use for "connect/link user X as World Founder of domain Y" (register the user with admin_register_user first if they do not exist). A domain that already has a founder gets an ADDITIONAL founder row unless replace_founder_email is given; use that for "replace/change/transfer the founder". ' +
      'TWO ROLES, keep them apart: founder_email = the account the person SIGNS IN to (they sign in by SMS, and the phone number decides the account), account_holder_email = the Cloudflare account the World\'s data lives in. ' +
      'SIGN-IN CHECK: any call that makes an email a founder (new row or replacement) first checks that the account exists, has a VERIFIED phone, and that no other account shares the phone; it lists other accounts that may be the same person (same phone, same name, similar email). It writes NOTHING on the first call: it returns needs_signin_confirmation with a signin_check code and the sentence "This person will sign in as <account>". Put that sentence and the list to the USER and ask whether that is the account the person signs in to — never confirm on your own. On their yes, call again with the same arguments plus confirm_signin_account (the account, named) and signin_check (the code). If the result says signin_check_failed, the person cannot sign in as that account at all: register the account they do sign in to instead.',
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "The account the founder SIGNS IN to (the one carrying their verified phone), e.g. person@example.com. Not necessarily the World's own address or the Cloudflare account." },
        confirm_signin_account: { type: 'string', description: 'Only after the USER confirmed it: the sign-in account, named again (must equal founder_email). Never on the first call.' },
        signin_check: { type: 'string', description: 'Only after the USER confirmed: the signin_check code returned by the previous call.' },
        replace_founder_email: { type: 'string', description: "The CURRENT founder email on this domain to replace with founder_email. Moves that registry row to founder_email and keeps world_name, cf_account_id, hosting_model and account_holder_email. Fails, changing nothing, if that email is not a founder of the domain, if founder_email already is one, or if founder_email has no Vegvisr account. Omit to add a founder instead." },
        domain: { type: 'string', description: "The World's domain, e.g. vitalinnsikt.no" },
        world_name: { type: 'string', description: 'Display name for the World, e.g. Vitalinnsikt. Defaults to the capitalized domain stem.' },
        meta_area_tag: { type: 'string', description: "Content tag, e.g. '#VITALINNSIKT'. Defaults to '#' + the uppercased domain stem." },
        cf_account_id: { type: 'string', description: "The founder's Cloudflare account id (32 hex chars). Optional." },
        hosting_model: { type: 'string', description: "'own_account' (founder hosts in their own CF account) or 'central'. Default 'own_account'." },
        account_holder_email: { type: 'string', description: "The Cloudflare account holder: the account whose stored credentials open the World's Cloudflare account. Pass it whenever it differs from the sign-in account (founder_email). Not checked for sign-in." },
      },
      required: ['founder_email', 'domain'],
    },
  },
  {
    name: 'get_world_app_interests',
    description:
      "Get the apps a World Founder marked as interested in — read from their config.data.app_interests, which they set via the Apps tab on me.<domain>. Returns the selected app ids with human-readable titles from the App Catalog. Superadmin only. Read-only.",
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "The founder's Vegvisr login email, e.g. lydmorah.net@gmail.com" },
      },
      required: ['founder_email'],
    },
  },
  {
    name: 'list_challenge_templates',
    description:
      "List available challenge page templates — reads all template-meta:challenge-* entries from WORLD_TEMPLATES KV and returns their name, description, key, and preview_html. Use this when a World Founder is choosing a visual style for their challenge page. The result includes preview_html for each template so the UI can render a side-by-side picker. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'backup_challenge_templates_to_kg',
    description:
      "Backup all challenge page templates from WORLD_TEMPLATES KV into the knowledge graph graph_challenge_templates_backup. Each template is stored as a fulltext node containing its full HTML. Run this before editing templates or any time you want a restore point. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'restore_challenge_template_from_kg',
    description:
      "Restore a single challenge page template from the KG backup graph back into WORLD_TEMPLATES KV. Use template_key to specify which template to restore (e.g. 'template:challenge-page' or 'template:challenge-page-gamified'). Optionally specify graph_id to restore from a different graph (defaults to graph_challenge_templates_backup). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        template_key: { type: 'string', description: "KV key of the template to restore, e.g. 'template:challenge-page'" },
        graph_id: { type: 'string', description: "KG graph ID to restore from (default: graph_challenge_templates_backup)" },
      },
      required: ['template_key'],
    },
  },
  {
    name: 'publish_challenge_page',
    description:
      "Publish the challenge participant page to challenge.<domain> — reads the challenge's template_key from D1 (falls back to template:challenge-page) from WORLD_TEMPLATES KV, mints a host-scoped publish token, and POSTs to challenge.<domain>/__html/publish. The challenge.<domain> custom domain must already be attached to the brand proxy (provision_world_kv does this automatically). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World Founder's domain, e.g. lydmorah.net — the page publishes to challenge.<domain>" },
        host: { type: 'string', description: 'Override the target host (default: challenge.<domain>)' },
        proxy_url: { type: 'string', description: 'Override the brand-proxy publish endpoint (default: https://challenge.<domain>/__html/publish). Use the .workers.dev URL if the custom domain is not yet routed.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'create_challenge',
    description:
      "Create a new Challenge for a World Founder — writes a row to the `challenges` table in vegvisr_org. A Challenge is bound to a chat group (group_id = the group whose members are the participants) and a shared KG graph (main_graph_id = the journey graph). Participants access it at challenge.<domain>. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World Founder's domain, e.g. lydmorah.net" },
        group_id: { type: 'string', description: 'The hallo_vegvisr_chat group_id whose members are the challenge participants (= the membership gate)' },
        main_graph_id: { type: 'string', description: 'KG graph ID for the shared challenge journey (the main content / weekly tasks graph)' },
        title: { type: 'string', description: 'Human-readable challenge title' },
        slug: { type: 'string', description: 'URL-safe slug (optional)' },
        weeks: { type: 'number', description: 'Duration in weeks (optional, default 0 = open-ended)' },
        hero_image_url: { type: 'string', description: 'HTTPS URL for the challenge hero image shown at the top of the participant page (e.g. an imgix URL or Pexels/Unsplash URL the user provided in chat)' },
        template_key: { type: 'string', description: "KV key of the chosen challenge page template (from list_challenge_templates). Defaults to 'template:challenge-page' if omitted." },
      },
      required: ['domain', 'group_id', 'main_graph_id'],
    },
  },
  {
    name: 'list_challenge_participants',
    description:
      "List all participants enrolled in a Challenge — reads the `challenge_participants` table. Returns each participant's user_id, personal_graph_id, progress, and status. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        challenge_id: { type: 'string', description: 'The UUID of the challenge (from the challenges table, returned by create_challenge)' },
      },
      required: ['challenge_id'],
    },
  },
  {
    name: 'get_participant_graph',
    description:
      "Get a single participant's personal graph ID and progress for a given Challenge. Useful for the founder to review a specific participant's build-up or progress state. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        challenge_id: { type: 'string', description: 'The UUID of the challenge' },
        participant_user_id: { type: 'string', description: "The participant's user_id (from config.userId or their email)" },
      },
      required: ['challenge_id', 'participant_user_id'],
    },
  },
  {
    name: 'publish_world_page',
    description:
      "Publish the World-Founder page so it serves at me.<domain>. Reads the central template (template:world-founder-page in WORLD_TEMPLATES), mints a host-scoped publish token signed with agent-worker's own HTML_PUBLISH_SECRET, then POSTs the page to the brand proxy's /__html/publish, which writes html:<host> into its own KV. Superadmin only. The page self-brands from its own host. The brand proxy must hold the SAME secret — provision_world_kv (or set_world_publish_secret) sets it. If a World returns 'Invalid or missing publish token', run provision_world_kv for it first.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. lydmorah.net" },
        host: { type: 'string', description: 'Host to publish at. Defaults to me.<domain>.' },
        proxy_url: { type: 'string', description: "Override the publish endpoint, e.g. https://<brand-proxy>.workers.dev/__html/publish." },
        template_key: { type: 'string', description: "Template key in WORLD_TEMPLATES. Default 'template:world-founder-page'." },
      },
      required: ['domain'],
    },
  },
  {
    name: 'setup_world_homepage',
    description:
      "Set up a World's PUBLIC homepage (the site at the apex domain + www) in ONE step. This is the intent to use when the user wants a World's own website/landing page live at <domain> and www.<domain> — NOT the founder console (me.<domain>). Does everything: (1) writes the page into the brand proxy's KV as html:<apex> — POSTed through me.<domain> which already routes, so it works even before apex/www exist (no chicken-and-egg); (2) attaches BOTH <apex> and www.<apex> as Workers custom domains so both resolve to the proxy; (3) reads the key back to verify. ONE html:<apex> key serves www too (the proxy falls back www→apex) — never a separate www key. THREE SOURCES for the page, in this order of preference: (a) `graphId` + `nodeId` — an html-node, published through the normal publish path so the node stays the SOURCE and the page gets the auth bridge and version pill; (b) inline `html` — quick, but then the KV snapshot is the only copy and nothing in a graph tracks it; (c) `template_key` in WORLD_TEMPLATES. If the user gives NONE of them the tool does not fail: it returns needs_choice:true with the html-nodes of the currently selected graph (Graph Context, delivered as contextGraphId) listed by nodeId and label. RELAY THAT LIST AND ASK which page should serve — never pick one yourself, and never invent inline html to get past the question. Superadmin only; needs the founder's stored token (set_world_credentials) with Workers Routes/Domains edit + Zone read, and the brand proxy must already exist + hold the publish secret (deploy_world_proxy / provision_world_kv). Idempotent. A newly attached custom domain can take ~a minute for DNS/cert.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain / apex, e.g. universi.no. The page serves at this apex and at www.<domain>." },
        html: { type: 'string', description: 'The full HTML of the homepage (inline). Use only when the user explicitly wants a plain string on the apex — a page that should live in a graph belongs in graphId + nodeId instead.' },
        graphId: { type: 'string', description: "The graph holding the homepage html-node. Defaults to the currently selected Graph Context when omitted; pass it explicitly when the page lives in a different graph." },
        nodeId: { type: 'string', description: "The html-node to serve at the apex. With this set, the page is published through publish_html_node, so the node remains the source and later edits are republished rather than retyped." },
        template_key: { type: 'string', description: 'A key in WORLD_TEMPLATES to read the HTML from, instead of inline html.' },
        founder_email: { type: 'string', description: 'Optional — resolved from the domain via world_founders if omitted.' },
        worker_name: { type: 'string', description: 'Override the brand-proxy worker name (default <stem>-brand-proxy).' },
        proxy_url: { type: 'string', description: 'Override the publish endpoint (default https://me.<domain>/__html/publish). Use the brand proxy workers.dev URL if me.<domain> is not routed yet.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'list_world_founder_templates',
    description:
      "List all world-founder page templates in WORLD_TEMPLATES KV (keys starting with 'template:world-founder'). Returns the key, byte length, and full HTML for each. Use this to see what templates exist, read their current HTML, and decide what to edit. After editing, save with save_world_founder_template, then publish with publish_world_page or publish_all_world_pages. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'save_world_founder_template',
    description:
      "Save (create or overwrite) a world-founder page template in WORLD_TEMPLATES KV. Provide the template_key (must start with 'template:world-founder') and the full html string. Use this after editing a template retrieved via list_world_founder_templates. After saving, run publish_world_page or publish_all_world_pages to push the change live to all me.<domain> sites. The previous value is kept as '<template_key>.prev' (one step of rollback). NEVER call this to test, probe or stand in for another tool: it overwrites a template every World page is built from. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        template_key: { type: 'string', description: "KV key for the template, e.g. 'template:world-founder-page' or 'template:world-founder-page-v2'" },
        html: { type: 'string', description: 'The full HTML string to save as the template — the WHOLE edited document, never a fragment or placeholder. A save more than 40% smaller than the stored template is refused unless force:true.' },
        force: { type: 'boolean', description: 'Allow a save that shrinks the stored template by more than 40%. Only when the shrink is intended.' },
      },
      required: ['template_key', 'html'],
    },
  },
  {
    name: 'backup_world_founder_templates_to_kg',
    description:
      "Backup all world-founder page templates from WORLD_TEMPLATES KV into knowledge graph graph_world_founder_templates_backup. Each template is stored as a fulltext node with its full HTML. Run before editing any template. Restore with restore_world_founder_template_from_kg. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'restore_world_founder_template_from_kg',
    description:
      "Restore a world-founder page template from the KG backup graph back into WORLD_TEMPLATES KV. Specify template_key (e.g. 'template:world-founder-page'). Optionally specify graph_id to restore from a non-default graph (defaults to graph_world_founder_templates_backup). After restoring, run publish_world_page or publish_all_world_pages to push live. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        template_key: { type: 'string', description: "KV key of the template to restore, e.g. 'template:world-founder-page'" },
        graph_id: { type: 'string', description: "KG graph ID to restore from (default: graph_world_founder_templates_backup)" },
      },
      required: ['template_key'],
    },
  },
  {
    name: 'publish_all_world_pages',
    description:
      "Re-publish the World-Founder page to EVERY active World in the world_founders registry — use this after editing the shared template (template:world-founder-page in WORLD_TEMPLATES) so all live me.<domain> pages pick up the change in ONE call. For each active domain it mints a host-scoped token (signed with agent-worker's HTML_PUBLISH_SECRET) and POSTs to me.<domain>/__html/publish. Superadmin only. Returns a per-World result list with published/failed counts. Worlds not yet provisioned (no me.<domain> route / publish secret) fail individually with their error and are reported — they do NOT stop the rest; run provision_world_kv for those.",
    input_schema: {
      type: 'object',
      properties: {
        template_key: { type: 'string', description: "Template key in WORLD_TEMPLATES. Default 'template:world-founder-page'." },
      },
      required: [],
    },
  },
  {
    name: 'deploy_world_proxy',
    description:
      "Create (deploy) a founder-owned World's brand-proxy worker. PROHIBITED for hosting_model='central' Worlds: those use the existing shared brand-worker and must never create <stem>-brand-proxy. For central domains use create_subdomain and publish_html_node. For own_account Worlds this uploads the canonical proxy, creates/binds HTML_PAGES + BRAND_CONFIG, sets the per-World secret, and attaches the custom domain. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. movemetime.com" },
        founder_email: { type: 'string', description: 'Optional — resolved from the domain via world_founders if omitted.' },
        worker_name: { type: 'string', description: 'Override the brand-proxy worker name (default <stem>-brand-proxy).' },
        host: { type: 'string', description: 'Host to attach (default me.<domain>).' },
        default_origin: { type: 'string', description: "What the proxy passes unpublished paths through to, e.g. https://www.vegvisr.org. DEFAULTS TO https://<domain>, which is WRONG for any World whose apex is routed to the proxy — the worker would then proxy to itself. On a force redeploy the whole binding set is replaced, so an existing DEFAULT_ORIGIN is LOST unless it is passed here. Before force-redeploying an apex-routed World, check what it currently passes through to (GET https://<domain>/<a-path-that-is-not-published>) and pass that same origin." },
        force: { type: 'boolean', description: 'Redeploy the script even if the worker already exists. The tool now READS the live worker first: it resolves which script actually serves the host (rather than guessing <stem>-brand-proxy), carries the existing DEFAULT_ORIGIN forward, and REFUSES the overwrite if the live script is not template-derived, reporting what would be lost.' },
        overwrite_custom: { type: 'boolean', description: 'Only meaningful with force=true. Proceed even though the live worker is NOT running the canonical template. Doing so DELETES whatever else that script does — the refusal lists it (e.g. `route:<host>` origin mapping, /__html/list). Prefer porting the change into the existing script instead. Never pass this to silence the refusal without reading the script.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'set_world_credentials',
    description:
      "Store a founder's Cloudflare account id + API token in their config so the World-provisioning tools (provision_world_kv, publish_world_page, deploy_world_proxy, set_world_route_dns) can act in the founder's OWN Cloudflare account. Superadmin only. The token is stored server-side and never echoed. It must have Workers KV Storage edit scope (plus Workers Scripts + DNS edit for the deploy/route tools).",
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "The founder's email (or pass domain to resolve it from world_founders)." },
        domain: { type: 'string', description: "The World's domain, used to resolve the founder if founder_email is omitted." },
        cf_account_id: { type: 'string', description: "The founder's Cloudflare account id (32 hex). Optional if already set." },
        cf_api_token: { type: 'string', description: "The founder's Cloudflare API token (scoped to their account). Stored, never returned. NEVER ask for it in the chat — a secret typed into a prompt is logged by the model provider. Point the user at Settings -> World Cloudflare credentials, which stores it through this same code path without the token passing through the conversation." },
      },
      required: ['cf_api_token'],
    },
  },
  {
    name: 'set_realtime_recordings_domain',
    description:
      "Set the R2 bucket and permanent public URL for a founder's realtime-video recordings (config.cf_r2_bucket and config.cf_r2_public_base, read by realtime-worker). Pass bucket when the bucket was created outside the system, then pass recordings_domain such as https://recordings.<founderdomain>. This does NOT provision DNS/CNAME or Cloudflare custom-domain routing — the hostname must already resolve to the founder's R2 bucket (or a proxy in front of it) before calling this. Superadmin only. Requires an existing config row for the founder (register the user first).",
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "The founder's email — must already have a config row." },
        bucket: { type: 'string', description: 'Exact existing R2 bucket name, e.g. meeting-recordings. Stores config.cf_r2_bucket when supplied.' },
        recordings_domain: { type: 'string', description: 'Full https URL for the recordings origin, e.g. https://recordings.stineoksvolddesign.no' },
      },
      required: ['founder_email', 'recordings_domain'],
    },
  },
  {
    name: 'check_world_credentials',
    description:
      "Read-only: report whether a World's Cloudflare credentials (cf_account_id + cf_api_token) are stored in config — the token value is never returned (just a last-6 suffix). It also names each stored token as it appears in the Cloudflare dashboard (cf_tokens[].name, and a 'Cloudflare token used: <name> …' line in the summary), or says REJECTED when Cloudflare no longer accepts it. Use it to answer 'which Cloudflare token does this World use'. Every World tool result carries the same token line — quote the token name to the user when a World tool fails. Checks every candidate email for the domain: the registry founder, the registry account_holder_email, and any founder_email you pass. Use it to answer 'are the World credentials set, and under which account?' — e.g. iamazing.page's token may live under iamazing.page@gmail.com, not the founder msneeggen@gmail.com. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. iamazing.page — checks the registry founder + account_holder for it." },
        founder_email: { type: 'string', description: 'Also check this specific email/account, e.g. iamazing.page@gmail.com.' },
      },
      required: [],
    },
  },
  {
    name: 'provision_world_kv',
    description:
      "Make an own_account World publishable by creating/binding its HTML_PAGES KV and setting its per-World proxy secret. PROHIBITED for hosting_model='central' Worlds: shared brand-worker and shared HTML_PAGES are used instead; use create_subdomain/publish_html_node. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. iamazing.page (resolves the founder)." },
        founder_email: { type: 'string', description: 'Override the founder email (else resolved from the domain via world_founders).' },
        cf_account_id: { type: 'string', description: "Override the founder's Cloudflare account id (else from config)." },
        worker_name: { type: 'string', description: "Brand-proxy worker name for the secret step. Defaults to <stem>-brand-proxy." },
        title: { type: 'string', description: "KV namespace title. Default 'HTML_PAGES'." },
      },
      required: [],
    },
  },
  {
    name: 'provision_world_photos',
    description:
      "Provision a World Founder's OWN isolated photo storage in ONE step, inside the founder's OWN Cloudflare account (Superadmin only): (1) create/find a dedicated R2 bucket world-photos-<stem>, (2) create/find a per-world PHOTO_ALBUMS-<stem> KV namespace, (3) deploy the <stem>-photos-proxy worker from WORLD_TEMPLATES (key template:world-photos-proxy) bound to that bucket, and (4) attach cdn.<domain> as its Workers custom domain for delivery. Records photos_bucket_name / photos_proxy_worker / photos_delivery_base / photos_albums_kv_id / photos_status on the founder's config row. Idempotent (find-or-create; pass force=true to redeploy the worker). This replaces the shared imgix/blog-pictures path with per-founder, physically-isolated, Cloudflare-native storage + delivery. Requires the founder's stored token (set_world_credentials) to have Workers R2 Storage edit + Workers KV Storage edit + Workers Scripts edit + Workers Routes edit + DNS edit + SSL edit scope, and agent-worker to have HTML_PUBLISH_SECRET set (stamped as the upload secret). Phase 1: delivery serves original bytes; resize (?w=&h=) is a deferred v2.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. universi.no (resolves the founder)." },
        founder_email: { type: 'string', description: 'Override the founder email (else resolved from the domain via world_founders).' },
        cf_account_id: { type: 'string', description: "Override the founder's Cloudflare account id (else from config)." },
        bucket_name: { type: 'string', description: 'R2 bucket name. Default world-photos-<stem>.' },
        worker_name: { type: 'string', description: 'Photos-proxy worker name. Default <stem>-photos-proxy.' },
        delivery_host: { type: 'string', description: 'Delivery hostname to attach. Default cdn.<domain>.' },
        force: { type: 'boolean', description: 'Redeploy the photos-proxy worker even if it already exists.' },
      },
      required: [],
    },
  },
  // ---- World course builder (2026-10-24, world-course.js) — one set of rules for this agent, the
  // World's course-builder page (/world-course/*) and later MCP. Founder of the World, its account
  // holder, a Superadmin or a system owner. Step 17 of the World setup guide (graph b7f3a1d0).
  {
    name: 'list_world_courses',
    description: "List a World's courses: its graphs tagged #KURS, read from the World's own graph store. Start here to find a course's graphId.",
    input_schema: { type: 'object', properties: { world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, }, required: ['world'] },
  },
  {
    name: 'get_world_course',
    description: "Read one course in a World as the builder sees it: title, status (draft/published/archived), the course image, «Om kurset», and every step in order with its type, video, duration, visibility and what is missing (video, transkripsjon, oppsummering, tekst). Read before changing a course.",
    input_schema: { type: 'object', properties: { world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, }, required: ['world', 'graphId'] },
  },
  {
    name: 'create_world_course',
    description: "Create a new, empty course in a World, on the course template Min side reads: a produkt node (metadata.product: kind course, status draft, slug, folder kurs/<slug>, access), an optional course image, and «Om kurset». Tagged #KURS. Add steps afterwards with add_course_lesson. Never publishes anything.",
    input_schema: {
      type: 'object',
      properties: {
        world: { type: 'string', description: "The World's domain, e.g. sodesign.no." },
        title: { type: 'string', description: 'Course title, e.g. «Enkel lue».' },
        tagline: { type: 'string', description: 'One short line for the course card.' },
        about: { type: 'string', description: '2-3 sentences: what the course is.' },
        you_make: { type: 'string', description: 'What the participant has made at the end.' },
        for_whom: { type: 'string', description: 'Who the course is for.' },
        level: { type: 'string', description: 'nybegynner, litt erfaren or erfaren.' },
        you_need: { type: 'array', items: { type: 'string' }, description: 'Equipment and materials.' },
        access: { type: 'object', description: 'Optional, e.g. {"type":"membership","ref":"den-lille-strikkeskolen"}.' },
        image_url: { type: 'string', description: 'Optional course image already on the World cdn.' },
        image_key: { type: 'string', description: 'Its storage key, e.g. kurs/enkel-lue/kursbilde.jpg.' },
        metaArea: { type: 'string', description: 'Extra meta areas besides #KURS, e.g. "#STRIKKESKOLEN".' },
      },
      required: ['world', 'title'],
    },
  },
  {
    name: 'add_course_lesson',
    description: "Add one step to a course. A video step needs a video already uploaded to the World's cdn (video_url, key; max 100 MB). A text step takes text and optionally a PDF url. Order, the «Steg N av M» labels, the product counts and the step list in «Om kurset» are recomputed. The step's id never changes afterwards (customers' progress points at it).",
    input_schema: {
      type: 'object',
      properties: {
        world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, version: { type: 'number', description: 'Optional: the version you read; the save is refused if the course changed since.' },
        title: { type: 'string', description: 'Step title, e.g. «Legg opp».' },
        type: { type: 'string', enum: ['video', 'text'] },
        video_url: { type: 'string' }, key: { type: 'string' }, bytes: { type: 'number' }, duration_s: { type: 'number' },
        text: { type: 'string', description: 'Markdown for a text step.' },
        pdf_url: { type: 'string' }, pdf_key: { type: 'string' }, pdf_name: { type: 'string' },
        position: { type: 'number', description: 'Optional 1-based place; default last.' },
      },
      required: ['world', 'graphId', 'title', 'type'],
    },
  },
  {
    name: 'update_course_lesson',
    description: "Change one step: title, text, PDF, visibility (visible:false hides it from customers but keeps it and its file), a replaced video (new url/key — its transcript and summary are marked as belonging to the old video), or the summary/transcript text by hand.",
    input_schema: {
      type: 'object',
      properties: {
        world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, version: { type: 'number', description: 'Optional: the version you read; the save is refused if the course changed since.' },
        lessonId: { type: 'string' },
        title: { type: 'string' }, text: { type: 'string' }, visible: { type: 'boolean' },
        video_url: { type: 'string' }, key: { type: 'string' }, bytes: { type: 'number' }, duration_s: { type: 'number' },
        pdf_url: { type: 'string' }, pdf_key: { type: 'string' }, pdf_name: { type: 'string' },
        summary: { type: 'string' }, transcript: { type: 'string' },
      },
      required: ['world', 'graphId', 'lessonId'],
    },
  },
  {
    name: 'reorder_course_lessons',
    description: 'Put a course\'s steps in a new order. order = lesson ids first to last; steps not listed keep their relative order after them.',
    input_schema: { type: 'object', properties: { world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, version: { type: 'number', description: 'Optional: the version you read; the save is refused if the course changed since.' }, order: { type: 'array', items: { type: 'string' } } }, required: ['world', 'graphId', 'order'] },
  },
  {
    name: 'update_world_course',
    description: "Change the course itself: title, description, level, access, course image (image_url/image_key), or the fields of «Om kurset» (tagline, about, you_make, for_whom, you_need, keywords, hashtags) — «Om kurset» is then written fresh from those fields.",
    input_schema: {
      type: 'object',
      properties: {
        world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, version: { type: 'number', description: 'Optional: the version you read; the save is refused if the course changed since.' },
        title: { type: 'string' }, description: { type: 'string' }, level: { type: 'string' }, access: { type: 'object' },
        image_url: { type: 'string' }, image_key: { type: 'string' },
        tagline: { type: 'string' }, about: { type: 'string' }, you_make: { type: 'string' }, for_whom: { type: 'string' },
        you_need: { type: 'array', items: { type: 'string' } }, keywords: { type: 'array', items: { type: 'string' } }, hashtags: { type: 'array', items: { type: 'string' } },
      },
      required: ['world', 'graphId'],
    },
  },
  {
    name: 'set_world_course_status',
    description: 'Set a course to draft, published or archived (metadata.product.status). Access for customers is still decided by grants only (grant_world_access).',
    input_schema: { type: 'object', properties: { world: { type: 'string', description: "The World's domain, e.g. sodesign.no." }, graphId: { type: 'string', description: 'The course graph id (from list_world_courses or create_world_course).' }, version: { type: 'number', description: 'Optional: the version you read; the save is refused if the course changed since.' }, status: { type: 'string', enum: ['draft', 'published', 'archived'] } }, required: ['world', 'graphId', 'status'] },
  },
  {
    name: 'set_world_app_features',
    description: "Switch what the Contacts app (contacts.vegvisr.org) may do in a World — stored as data per World and read by the app. Switches: email, rooms (RealTime rooms), sms, reports (coaching reports), register_user, logs (contact log), calendar, analytics, photo (photo upload), clear_all. Without a stored profile a World gets: email and rooms on, everything else off. Contact work itself (view, search, labels, edit, add, delete one, import) is always on. E-mail, rooms and photo act as the signed-in person, so they are on only when the World's founder or account holder is signed in. logs, calendar, analytics and clear_all cannot be switched on in a World yet (they write to the signed-in user's own tables). Pass only the switches to change; the rest are kept. Reads the profile back. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. sodesign.no." },
        app: { type: 'string', enum: ['contacts'], description: 'The app; only contacts so far.' },
        features: { type: 'object', description: 'Switches to change, e.g. {"sms": false, "email": true}.', additionalProperties: { type: 'boolean' } },
      },
      required: ['domain', 'features'],
    },
  },
  {
    name: 'grant_world_access',
    description: "Give (or with revoke:true take back) one person's access to one product in a World — e.g. a test customer, or a purchase made outside the shop. Writes customers + grants in the World's OWN customer database (provision_world_commerce first) and reads the row back. product_ref is the product number from world_products (e.g. SOD-KUR-0002) or, for older products, the product graph's id. Customer pages decide access from grants only, never from role. Superadmin only. Code-hardcoded (not in registry). For letting someone send e-mail from an address, use grant_email_sender instead.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. sodesign.no." },
        email: { type: 'string', description: "The customer's e-mail (their Vegvisr login)." },
        product_ref: { type: 'string', description: 'The product number (e.g. SOD-KUR-0002) or, for older products, the product graph id.' },
        kind: { type: 'string', description: 'course (default), file or membership.' },
        name: { type: 'string', description: 'Optional customer name.' },
        ends_at: { type: 'string', description: 'Optional ISO time when access ends.' },
        note: { type: 'string', description: 'Optional reason, e.g. "test customer".' },
        revoke: { type: 'boolean', description: 'true = take the access away.' },
      },
      required: ['domain', 'email', 'product_ref'],
    },
  },
  {
    name: 'world_products',
    description: "A World's PRODUCT REGISTER (varenummer): one fixed product number per item it sells, e.g. SOD-OPP-0001, kept in the World's OWN customer database (tables products + product_prices). action list = read the register (filter by type/status/sku); upsert = create or change items and their prices (only the fields sent change; a number is never deleted or reused — set status ended instead); set_prefix = give the World its code once (SOD for sodesign.no), unique across VEGR.AI. purchases = the purchase list (kjøperliste) summary: distinct buyers per product number and per source (Kajabi Stripe, Edpay, Kajabi payments, Kajabi tags, e-mail sequences) — counts only, never e-mails; a purchase is history, not access. Number format <CODE>-<TYPE>-<NNNN>, TYPE one of MED (membership), KUR (course), OPP (pattern), HEF (booklet/bundle), SAM (knit-along), GRA (free pattern). Prices are in øre (75 kr = 7500). grant_world_access and Min side accept the number. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. sodesign.no." },
        action: { type: 'string', enum: ['list', 'upsert', 'set_prefix', 'purchases'], description: 'list (default), upsert, set_prefix or purchases.' },
        prefix: { type: 'string', description: 'set_prefix only: the World code, 2–6 capital letters, e.g. SOD.' },
        type: { type: 'string', description: 'list only: MED, KUR, OPP, HEF, SAM or GRA.' },
        status: { type: 'string', description: 'list only: draft, active, buyers_only or ended.' },
        sku: { type: 'string', description: 'list only: one product number.' },
        products: {
          type: 'array',
          description: 'upsert only: up to 200 items. sku is required; name is required for a new item.',
          items: {
            type: 'object',
            properties: {
              sku: { type: 'string' },
              name: { type: 'string' },
              family: { type: 'string' },
              graph_id: { type: 'string', description: "The item's product or course graph, once it exists." },
              status: { type: 'string', enum: ['draft', 'active', 'buyers_only', 'ended'] },
              isbn: { type: 'string' },
              stripe_product_id: { type: 'string' },
              legacy_ids: { type: 'object', description: 'Earlier numbers, e.g. {"kajabi":["363558"],"edpay":["1085"]}.' },
              prices: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    amount_minor: { type: 'integer', description: 'Øre: 75 kr = 7500.' },
                    currency: { type: 'string' },
                    billing: { type: 'string', enum: ['once', 'monthly', 'halfyear', 'yearly'] },
                    stripe_price_id: { type: 'string' },
                    legacy_kajabi_offer: { type: 'string' },
                    active: { type: 'boolean' },
                  },
                  required: ['label', 'amount_minor'],
                },
              },
            },
            required: ['sku'],
          },
        },
      },
      required: ['domain'],
    },
  },
  {
    name: 'list_world_grants',
    description: "List who has access to what in a World, read from the World's own customer database. Optional email filter. Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain." },
        email: { type: 'string', description: 'Optional: only this customer.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'provision_world_commerce',
    description: "Create a World's CUSTOMER database in the founder's OWN Cloudflare account (D1, EU jurisdiction): tables customers, orders, grants (who may open which product), memberships and progress, schema version 1. Idempotent: finds an existing database, applies only missing tables, reads the tables back, refuses an existing database outside the EU. Registers ONLY where the database is (platform table world_commerce_stores) — the platform never stores the World's customers. Step 14 of the World setup guide (graph b7f3a1d0). Superadmin only. Code-hardcoded (not in registry).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's primary domain, e.g. sodesign.no." },
        database_name: { type: 'string', description: 'Optional. Default world-commerce-<first label of domain>.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'provision_world_graphs',
    description:
      "Provision a World Founder's OWN knowledge-graph storage inside the founder's OWN Cloudflare account (Superadmin only), idempotent: (1) find-or-create D1 database world-graphs-<stem> with EU jurisdiction, (2) deploy the <stem>-graphs-proxy worker from WORLD_TEMPLATES template:world-graphs-proxy, bound to that database, the World's domain and the platform's PUBLIC signing key (no secret goes into the founder's account), (3) attach graphs.<domain>, (4) create the graph tables through the proxy from the platform's live schema, (5) read the proxy back, (6) record world_graph_stores with status 'provisioned'. It never sets the store active: graphs keep living on the platform until the architect switches the row to active. Needs the World token to carry D1 edit, Workers Scripts edit, Workers Routes edit and Zone Read. Pass force:true to redeploy the proxy after a template update.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. sodesign.no (resolves founder, account and token from the registry)." },
        founder_email: { type: 'string', description: 'Override the founder email (else resolved from the domain via world_founders).' },
        cf_account_id: { type: 'string', description: "Override the World's Cloudflare account id (else from the registry)." },
        force: { type: 'boolean', description: 'Redeploy the graph proxy even if it already exists (after a template update).' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'set_world_redirect',
    description:
      "Make one host of a World answer with a redirect (Superadmin only), e.g. the apex stineoksvolddesign.no → https://www.stineoksvolddesign.no/. Deploys a tiny redirect worker in the World's OWN Cloudflare account and attaches the host to it as a Workers custom domain. The host's existing A/AAAA/CNAME records conflict with that and are REMOVED — they are read first, returned in removed_dns_records, and put back automatically if the attach fails. Refuses a host already served by another worker unless force is true. Checks the redirect live. Use only when the user asks for a host to redirect.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain (its zone), e.g. stineoksvolddesign.no." },
        host: { type: 'string', description: 'The host to redirect: the domain itself or a subdomain. Defaults to the domain.' },
        target: { type: 'string', description: 'Full https URL to send visitors to, e.g. https://www.stineoksvolddesign.no/' },
        status: { type: 'number', enum: [301, 302, 307, 308], description: '301 (permanent, default) or 302/307/308.' },
        keep_path: { type: 'boolean', description: 'Carry the path and query over to the target (default true).' },
        worker_name: { type: 'string', description: 'Override the worker name (default <host>-redirect).' },
        force: { type: 'boolean', description: 'Take the host over from another worker.' },
      },
      required: ['domain', 'target'],
    },
  },
  {
    name: 'save_world_report',
    description:
      "Store a World's private report — e.g. key \"dashboard\": the sales numbers its dashboard page shows — in the World's OWN customer database. The published page carries no numbers and fetches the report after sign-in from /world-reports/get, which only the World's founder, account holder or the system owner may read (not other Superadmins). Replaces the whole report for that key; reads it back. Only aggregates — never names or e-mail addresses. For the founder, account holder or system owner.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. sodesign.no.' },
        key: { type: 'string', description: 'Report name, default "dashboard".' },
        data: { type: 'object', description: 'The report as a JSON object (max 200 KB).' },
      },
      required: ['domain', 'data'],
    },
  },
  {
    name: 'get_world_brand',
    description:
      "Read a World's brand from its brand graph (the single source of its look): name, slogan, logo, square logo, favicon, colours (accent, accentDark, ink, muted, surface, card), fonts (display, body, Google Fonts cssUrl), language, light/dark. CALL THIS BEFORE you build or restyle any page, email or app for a World, and use these exact values — never guess a World's colours or fonts. For the World's founder, account holder or a Superadmin.",
    input_schema: {
      type: 'object',
      properties: { domain: { type: 'string', description: 'The World domain, e.g. sodesign.no.' } },
      required: ['domain'],
    },
  },
  {
    name: 'save_world_brand',
    description:
      "Create or update a World's brand graph (tag #BRAND-<domain>, stored in the World's own storage, one world-brand node). Pass only what changes; the rest is kept. Colours must be hex, fonts.css_url a https://fonts.googleapis.com/ stylesheet, logos https URLs. Reads it back. Then run publish_world_brand to put it on the World's hosts. For the World's founder, account holder or a Superadmin.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. sodesign.no.' },
        name: { type: 'string', description: 'Brand name, e.g. "Stine Oksvold Design". Required the first time.' },
        slogan: { type: 'string' },
        logo_url: { type: 'string', description: 'HTTPS URL of the main logo.' },
        logo_square_url: { type: 'string', description: 'HTTPS URL of a square logo (login card, app icon).' },
        favicon_url: { type: 'string', description: 'HTTPS URL of the favicon (180x180 works well).' },
        lang: { type: 'string', enum: ['no', 'en'] },
        scheme: { type: 'string', enum: ['light', 'dark'] },
        email_from_name: { type: 'string', description: 'Sender name for the World\'s e-mail.' },
        colors: {
          type: 'object',
          description: 'Hex colours.',
          properties: { accent: { type: 'string' }, accentDark: { type: 'string' }, ink: { type: 'string' }, muted: { type: 'string' }, surface: { type: 'string' }, card: { type: 'string' } },
        },
        fonts: {
          type: 'object',
          properties: {
            display: { type: 'string', description: 'CSS font-family for headings, e.g. "Alegreya, serif".' },
            body: { type: 'string', description: 'CSS font-family for body text, e.g. "\'Alegreya Sans\', sans-serif".' },
            css_url: { type: 'string', description: 'Google Fonts stylesheet URL that loads both.' },
          },
        },
      },
      required: ['domain'],
    },
  },
  {
    name: 'publish_world_brand',
    description:
      "Put a World's brand graph on all its hosts: writes it as brand:<domain> into the World brand proxy's BRAND_CONFIG, which every host of the World without a brand of its own falls back to (/branding.json — the login card, the editor, Contacts). Superadmin only. Visible within about 5 minutes.",
    input_schema: {
      type: 'object',
      properties: { domain: { type: 'string', description: 'The World domain, e.g. sodesign.no.' } },
      required: ['domain'],
    },
  },
  {
    name: 'set_world_brand',
    description:
      "Set how one of a World's hosts looks (Superadmin only): writes brand:<host> into the World's OWN BRAND_CONFIG (the KV its brand proxy serves as /branding.json). Name, slogan, logo, tab title, favicon, and — under editor — the knowledge-graph editor's fonts and colours, which the editor applies on editor.<domain>. Replaces the whole value for that host; reads it back.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World domain, e.g. sodesign.no (resolves the World's account and token)." },
        host: { type: 'string', description: 'The host to dress, e.g. editor.sodesign.no.' },
        name: { type: 'string', description: 'Brand name shown in the app, e.g. "Stine Oksvold Design".' },
        slogan: { type: 'string', description: 'Short tagline under the name.' },
        logo_url: { type: 'string', description: 'HTTPS URL of the logo image.' },
        title: { type: 'string', description: 'Browser tab title. Defaults to name.' },
        favicon_url: { type: 'string', description: 'HTTPS URL of the favicon (180x180 works well).' },
        target_app: { type: 'string', description: "Which app the host serves through the proxy, e.g. 'editor'. Omit to route by the host's first label." },
        editor: {
          type: 'object',
          description: "The editor's look on this host.",
          properties: {
            fontsCssUrl: { type: 'string', description: 'Google Fonts stylesheet URL, e.g. https://fonts.googleapis.com/css2?family=Alegreya:wght@500;700&family=Alegreya+Sans:wght@400;500;700&display=swap' },
            fontSans: { type: 'string', description: 'CSS font-family for body text, e.g. "\'Alegreya Sans\', sans-serif".' },
            fontUi: { type: 'string', description: 'CSS font-family for UI chrome; defaults to fontSans.' },
            accent: { type: 'string', description: 'Accent colour, hex, e.g. #a3386b.' },
            ink: { type: 'string', description: 'Dark ink colour, hex, e.g. #2b3445.' },
            fontDisplay: { type: 'string', description: 'CSS font-family for headings, e.g. "Alegreya, serif".' },
            surface: { type: 'string', description: 'Page colour behind the login card, hex, e.g. #eadce2.' },
            scheme: { type: 'string', enum: ['light', 'dark'], description: "'light' keeps the editor in light mode on this host whatever the visitor's system setting." },
            lang: { type: 'string', enum: ['no', 'en'], description: 'Language of the login and primary actions.' },
          },
        },
      },
      required: ['domain', 'host'],
    },
  },
  {
    name: 'set_world_graph_store_status',
    description:
      "Switch a World's own graph store between 'provisioned' and 'active' (Superadmin only). ACTIVE means: when that World's founder or account holder creates a graph without naming a World, it is stored in the World's own storage instead of the platform's. Existing graphs never move because of this. Activation is refused if the store does not answer its readiness check. Use only when the user asks to activate or deactivate a World's graph storage.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World domain, e.g. sodesign.no.' },
        status: { type: 'string', enum: ['active', 'provisioned'], description: "'active' to make the World the default for its founder's new graphs; 'provisioned' to go back to the platform default." },
      },
      required: ['domain', 'status'],
    },
  },
  {
    name: 'move_graph_to_world',
    description:
      "Move ONE existing graph from the platform's shared storage into a World's OWN storage (the World Founder's Cloudflare account), e.g. world \"sodesign.no\". Superadmin only. The row and its full version history are copied, every version is verified by SHA-256, and only then does the graph id point at the World; the platform original goes to the platform trash for 30 days. The graph id and its links stay the same. A #EMAIL- system graph cannot be moved. Move only graphs the user has named — never pick graphs to move on your own.",
    input_schema: {
      type: 'object',
      properties: {
        graphId: { type: 'string', description: 'The platform graph to move.' },
        world: { type: 'string', description: 'The World domain to move it to, e.g. sodesign.no.' },
      },
      required: ['graphId', 'world'],
    },
  },
  {
    name: 'upload_world_image',
    description:
      "Copy an image into a World Founder's OWN photo storage (their isolated R2 bucket) and return its cdn.<domain> URL. Fetches source_url and stores it via the World's photos-proxy, so the image lives in the founder's OWN Cloudflare account (world-photos-<stem>), NOT the shared blog-pictures/imgix path. The World must be photo-provisioned first (provision_world_photos). Superadmin only. Use this to bring an external image (a pexels/unsplash result, or any HTTPS image) into a World's own Cloudflare-native storage; the returned url (https://cdn.<domain>/photos/<key>) is what to embed in that World's nodes.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. universi.no (resolves the founder + their photo storage)." },
        source_url: { type: 'string', description: 'HTTPS URL of the image to copy into the World storage.' },
        founder_email: { type: 'string', description: 'Override the founder (else resolved from the domain via world_founders).' },
        key: { type: 'string', description: 'Optional object key/filename. Default a timestamped name with the right extension.' },
        album: { type: 'string', description: 'Optional album name (reserved for album grouping).' },
      },
      required: ['domain', 'source_url'],
    },
  },
  {
    name: 'check_world_publish',
    description:
      "Read-only readiness check for a World's publish path. Stores nothing and creates no token. Asks the World's own brand proxy (GET /__html/check) whether HTML_PAGES is enabled+bound and whether the host(s) route to the brand proxy, and whether the Superadmin publish-token mint works. Use this to see if a World (e.g. lydmorah.net) has HTML_PAGES set up before publishing. HTML_PAGES is enabled per-World from the Cloudflare dashboard; this only reports status. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. lydmorah.net" },
        host: { type: 'string', description: 'Check a single host. Defaults to checking both me.<domain> and <domain>.' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'set_world_publish_secret',
    description:
      "Set an own_account World's per-World brand-proxy secret. PROHIBITED for hosting_model='central' Worlds, which use shared brand-worker and need no World-specific secret. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. lydmorah.net" },
        founder_email: { type: 'string', description: 'Override the founder email (else resolved from world_founders for the domain).' },
        cf_account_id: { type: 'string', description: "Override the founder's Cloudflare account id (else from config)." },
        worker_name: { type: 'string', description: "Brand-proxy worker script name. Defaults to <stem>-brand-proxy (e.g. lydmorah-brand-proxy). If wrong, the tool lists the account's scripts." },
      },
      required: ['domain'],
    },
  },
  {
    name: 'generate_app_showcase',
    description:
      "Build or refresh the World-Founder-facing app showcase on the Vegr.ai App Catalog graph (default 6074a2bf-082b-4e92-a91d-eeab94c69b66). For each app node it embeds the app logo (resolved from the 'Assets' photo album by the semantic label '<app-slug>-logo', served via imgix) and a generated benefit pitch laid out as logo, then app name, then a one-line tagline, then three benefit cards — written for a World Founder who does not know the apps. The showcase becomes the node body; the original catalog content is preserved losslessly in the node's showcaseSourceInfo field, so a manual edit or a re-run never loses it. Idempotent: nodes that already have a showcase are left untouched unless regenerate:true. Apps with no '<slug>-logo' image in the Assets album are skipped and reported so the operator knows which logos to add. Superadmin only. Run with app:'all' for every app, or app:'<name or slug>' (e.g. 'Vemotion') for one.",
    input_schema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: "App name or slug to (re)build, e.g. 'Vemotion' or 'vemotion', or 'all' for every app node in the catalog. Default 'all'." },
        regenerate: { type: 'boolean', description: 'If true, rewrite the showcase for apps that already have one. If false (default), apps that already have a showcase are left untouched.' },
        graphId: { type: 'string', description: 'Override the catalog graph id. Defaults to the App Catalog 6074a2bf-082b-4e92-a91d-eeab94c69b66.' },
        albumName: { type: 'string', description: "Photo album holding the logos. Defaults to 'Assets'." },
        authToken: { type: 'string', description: 'User emailVerificationToken. Auto-forwarded by the chat client.' }
      }
    }
  },
  {
    name: 'migrate_app_markers',
    description:
      "Migrate App Catalog nodes onto the me.<domain> MARKER CONTRACT without rewriting their content. The Apps/Capabilities tab on a World Founder's console reads three HTML-comment markers out of each app node's fulltext body — <!--INTRO-->…<!--/INTRO--> (the card line), <!--DESCRIPTION-->…<!--/DESCRIPTION--> (the detail-modal text) and <!--URL: https://…--> (the 'See it live' link) — and falls back to the old prose-scraping when a marker is absent. This tool adds the missing markers MECHANICALLY: it wraps the node's existing card line (the '**What it is:**' line, else the first prose line under [SECTION]) in INTRO markers in place, appends a DESCRIPTION block seeded from that node's metadata.capabilities_summary, and appends a URL marker ONLY for urls the caller passes in. No model call, so no text is invented and [FLEXBOX-CARDS] content is never touched. Idempotent — a marker that already exists is left alone. Run with dry_run:true first to see what would change. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: "App name or slug to migrate, e.g. 'Vemotion', or 'all' for every app-NN node in the catalog. Default 'all'." },
        urls: { type: 'object', description: "Live app URLs to write as <!--URL: …--> markers, keyed by node id ('app-07'), slug ('audio-studio') or label ('Audio Studio'). Apps missing from this map get no URL marker and are reported in the result. Only http(s) URLs are accepted." },
        dry_run: { type: 'boolean', description: 'If true, report what would change (with a preview) without patching any node. Default false.' },
        graphId: { type: 'string', description: 'Override the catalog graph id. Defaults to the App Catalog 6074a2bf-082b-4e92-a91d-eeab94c69b66.' }
      }
    }
  },
  {
    name: 'github_list_repos',
    description: "List the GitHub repositories the current user's connected GitHub App can access. Requires the user to have connected GitHub in Settings first — if not connected, this returns an error telling the user to connect.",
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'github_list_files',
    description: 'List files and folders at a path in a connected GitHub repository (like `ls`). Use this before github_read_file to find the right path.',
    input_schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: "Repository full name, e.g. 'torarnehave/Agent-Builder'" },
        path: { type: 'string', description: "Directory path within the repo. Empty string or omitted for repo root." },
        ref: { type: 'string', description: 'Branch, tag, or commit SHA. Defaults to the repo default branch.' }
      },
      required: ['repo']
    }
  },
  {
    name: 'github_read_file',
    description: 'Read the contents of a single file from a connected GitHub repository.',
    input_schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: "Repository full name, e.g. 'torarnehave/Agent-Builder'" },
        path: { type: 'string', description: "File path within the repo, e.g. 'worker/index.js'" },
        ref: { type: 'string', description: 'Branch, tag, or commit SHA. Defaults to the repo default branch.' }
      },
      required: ['repo', 'path']
    }
  },
  {
    name: 'github_write_file',
    description: 'Create or update a single file in a connected GitHub repository by committing directly to a branch. This is a real, irreversible-without-a-revert write to the repo — always tell the user which repo/branch/file will be committed before calling this, and only call it after the user has confirmed.',
    input_schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: "Repository full name, e.g. 'torarnehave/Agent-Builder'" },
        path: { type: 'string', description: 'File path within the repo to create or update.' },
        content: { type: 'string', description: 'The full new file content (plain text, not base64).' },
        message: { type: 'string', description: 'Commit message.' },
        branch: { type: 'string', description: 'Branch to commit to. Defaults to the repo default branch.' },
        confirmed: { type: 'boolean', description: 'Must be true. Set only after the user has explicitly confirmed this exact write.' }
      },
      required: ['repo', 'path', 'content', 'message', 'confirmed']
    }
  },
  {
    name: 'github_create_pr',
    description: 'Open a pull request in a connected GitHub repository from an existing branch. This creates a real, visible PR — always tell the user the repo/branch/title before calling this, and only call it after the user has confirmed.',
    input_schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: "Repository full name, e.g. 'torarnehave/Agent-Builder'" },
        title: { type: 'string', description: 'Pull request title.' },
        head: { type: 'string', description: 'The branch containing the changes.' },
        base: { type: 'string', description: 'The branch to merge into. Defaults to the repo default branch.' },
        body: { type: 'string', description: 'Pull request description.' },
        confirmed: { type: 'boolean', description: 'Must be true. Set only after the user has explicitly confirmed opening this PR.' }
      },
      required: ['repo', 'title', 'head', 'confirmed']
    }
  },
  {
    name: 'github_create_repo',
    description: 'Create a new GitHub repository owned by the connected user. Requires the Administration permission on the GitHub App connection — if that permission has not been granted/approved, this will fail with a clear error telling the user to approve it. This creates a real, visible repository — always tell the user the exact name/visibility before calling this, and only call it after the user has confirmed.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name.' },
        description: { type: 'string', description: 'Short repository description.' },
        private: { type: 'boolean', description: 'Create as a private repository. Defaults to true if omitted.' },
        autoInit: { type: 'boolean', description: 'Initialize with a README so the repo has a default branch immediately. Defaults to true if omitted.' },
        confirmed: { type: 'boolean', description: 'Must be true. Set only after the user has explicitly confirmed the exact name/visibility.' }
      },
      required: ['name', 'confirmed']
    }
  },
  {
    name: 'github_generate_from_template',
    description: "Create a new repository by copying an existing GitHub template repository's file tree in one call (GitHub's native 'Generate from template' feature) — the correct way to scaffold a new app (e.g. a Vite/React starter) instead of committing files one by one. The source repo must already be marked as a template repository (Settings -> General -> Template repository on GitHub). This creates a real, visible repository — always tell the user the exact template/new-name/visibility before calling this, and only call it after the user has confirmed.",
    input_schema: {
      type: 'object',
      properties: {
        templateRepo: { type: 'string', description: "Full name of the template repository to copy from, e.g. 'torarnehave1/Vegvisr-App-Starter'. Must have is_template:true on GitHub." },
        name: { type: 'string', description: 'Name for the new repository.' },
        description: { type: 'string', description: 'Short description for the new repository.' },
        private: { type: 'boolean', description: 'Create as a private repository. Defaults to true if omitted.' },
        includeAllBranches: { type: 'boolean', description: 'Copy all branches from the template, not just the default branch. Defaults to false.' },
        confirmed: { type: 'boolean', description: 'Must be true. Set only after the user has explicitly confirmed the exact template/name/visibility.' }
      },
      required: ['templateRepo', 'name', 'confirmed']
    }
  },
  {
    name: 'cloudflare_pages_deploy',
    description: "Trigger a real Cloudflare Pages deployment for an existing Pages project connected to a GitHub repo — builds and deploys the project's current default branch. This does NOT create the Pages project or attach a domain (use mcp_call with the cloudflare server + use_pages_token:true for that, see its description) — it only starts a build for a project that already exists. Superadmin (platform owner) only. This triggers a real, live deployment on Cloudflare — always tell the user the exact project name before calling this, and only call it after the user has explicitly confirmed.",
    input_schema: {
      type: 'object',
      properties: {
        projectName: { type: 'string', description: "The Cloudflare Pages project name (lowercase-with-dashes), e.g. 'gimbo-gamboo'. Not the GitHub repo name if they differ." },
        confirmed: { type: 'boolean', description: 'Must be true. Set only after the user has explicitly confirmed the exact project name.' }
      },
      required: ['projectName', 'confirmed']
    }
  },
  {
    name: 'check_pages_deployment_status',
    description: "Deterministic, code-driven check of a Cloudflare Pages project's REAL latest deployment (build status, deployment id, timestamp, commit, branch) for a given domain or project name — on this worker's own platform account (5d9b2060...). Use this for ANY \"is X deployed\", \"deployment status for X\", \"when was X last deployed\" question about a domain/project on THIS platform account, INSTEAD OF hand-writing mcp_call/execute JavaScript for it. This tool does the zone→domain→project→deployments lookup itself in backend code and always reads the actual Pages deployments endpoint — it cannot be short-circuited into answering from a DNS record's created_on (a common and wrong stand-in for deployment recency: a DNS record can be a year old while the project deploys daily). Pass EITHER domain (e.g. \"www.vegvisr.org\", matched against each Pages project's domains list) OR projectName (e.g. \"vegvisr-frontend-page\") if already known — domain is more reliable when unsure of the exact project name. For a domain/founder OUTSIDE this platform account, this tool cannot help (it only has this worker's own CF_PAGES_TOKEN) — use mcp_call with founder_email instead.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'A hostname to look up, e.g. "www.vegvisr.org". Matched against each Pages project\'s attached custom domains.' },
        projectName: { type: 'string', description: 'The exact Cloudflare Pages project name, e.g. "vegvisr-frontend-page", if already known. Skips the domain-matching step.' },
      },
    },
  },
  {
    name: 'run_cloudflare_selftest',
    description: "Run a FIXED, deterministic suite of Cloudflare API checks IN BACKEND CODE against this platform account (or a founder's account via founder_email) and write the REAL results to a self-test knowledge graph. Use this for any \"run tests against Cloudflare and document them\" / \"self-test Cloudflare\" request INSTEAD OF hand-assembling mcp_call/cloudflare_api/execute calls — those fail on wrong paths (e.g. /zones is TOP-LEVEL, not /accounts/<id>/zones, which cloudflare_api cannot express) and tempt fabricated pass/fail. This tool makes each call correctly, captures the ACTUAL HTTP status and error string verbatim (a FAIL is a real API error; a SKIP is a missing precondition such as no Pages token), and NEVER invents a root cause. It writes/overwrites the graph '7fcaa5f8-c530-4038-8f7c-ef385f6159dd' (or a graphId you pass) with a summary node, a manifest node describing what each check proves, and one node per check with its real outcome; then returns pass/fail/skip counts and the viewer URL. Checks: account_info, zones, pages_projects, r2_buckets, kv_namespaces, workers_scripts, dns_records. Owner-only (uses the platform Cloudflare token).",
    input_schema: {
      type: 'object',
      properties: {
        founder_email: { type: 'string', description: "Optional. Run the suite against THIS founder's own Cloudflare account (their stored cf_account_id + cf_api_token) instead of the platform account. Omit to test the platform account." },
        graphId: { type: 'string', description: "Optional. Graph id to write the report into. Defaults to the canonical '7fcaa5f8-c530-4038-8f7c-ef385f6159dd' (overwritten each run; saveGraphWithHistory preserves version history)." },
      },
    },
  },

  {
    name: 'provision_world_email',
    description: "Set up a working inbox on a domain in ONE step: turns on Cloudflare Email Routing, registers the forwarding destination, and creates the rule. Replaces five manual dashboard steps (the same gap provision_world_kv closed for KV). The domain does NOT need to be a registered World and there is NO need to ask for a 'World Founder email' — if no World is registered for the domain, the tool uses the CALLER'S OWN Cloudflare account and says so in account_owner. Only pass founder_email to act on somebody else's World explicitly. Enabling routing makes Cloudflare write the MX and SPF records itself, so do NOT add them by hand. Idempotent: re-running reports what already existed instead of duplicating it. Read the returned blockers/mail_flows — a destination that has never clicked Cloudflare's verification link, or a zone where routing is not on, means mail does not flow yet. Requires the domain to already be a zone in that Cloudflare account (nameservers pointed at Cloudflare) and a stored token with Email Routing edit scope. Superadmin only.",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: "The World's domain, e.g. \"hagal.no\". Must already be a zone in the founder's Cloudflare account." },
        address: { type: 'string', description: 'Local part of the address to create. Defaults to "post" (giving post@<domain>).' },
        forward_to: { type: 'string', description: "Inbox that mail is forwarded to. Defaults to the founder's own email." },
        replace_existing_mx: { type: 'boolean', description: "Required only when the domain ALREADY delivers mail somewhere else. Enabling Cloudflare Email Routing replaces the zone's MX records, so any existing mailbox (a registrar's hosted mail, Google Workspace, …) stops receiving. The tool refuses and names the current MX hosts unless this is explicitly true. Never set it without the user confirming they want that mail service dropped." },
        founder_email: { type: 'string', description: "Optional. Only for acting on somebody else's World. Leave it out for a domain in the caller's own account — do NOT ask the user for it, and never invent a World Founder registration as a precondition." }
      },
      required: ['domain']
    }
  },
  {
    name: 'set_world_dns_records',
    description: "Add or update DNS records (TXT, CNAME, MX) on a World's Cloudflare zone, using the World's stored Cloudflare token — e.g. the SPF, DKIM and DMARC records an outside mail host (Uniweb, Google Workspace, …) gives the user. Use this for \"add these DNS records\", \"legg inn SPF/DKIM/DMARC\". Put the records in Cloudflare (the zone's real DNS), never at the mail host. Behaviour: CNAMEs are always DNS only (never proxied); a name keeps ONE DMARC record, ONE SPF record and ONE CNAME, so an existing one is UPDATED in place instead of duplicated; identical records are reported unchanged; nothing is ever deleted; an MX on the domain itself is refused unless allow_apex_mx is true. Returns each record's action (created/updated/unchanged/failed) with the content Cloudflare stored. Needs the token to carry Zone → Zone → Read and Zone → DNS → Edit. Superadmin only. This does NOT set up Cloudflare Email Routing (that is provision_world_email, which replaces the domain's MX).",
    input_schema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'The World\'s domain (the Cloudflare zone), e.g. "nibi.no".' },
        records: {
          type: 'array',
          description: 'Records to add or update.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['TXT', 'CNAME', 'MX'] },
              name: { type: 'string', description: '"@" for the domain itself, or the part before the domain, e.g. "_dmarc" or "ed1._domainkey". A full name ending in the domain also works.' },
              content: { type: 'string', description: 'TXT text without quotes (e.g. "v=spf1 include:_spf.uniweb.no ~all"), the CNAME target host, or the MX mail server host.' },
              priority: { type: 'number', description: 'MX only. Default 10.' },
              ttl: { type: 'number', description: 'Seconds, or 1 for automatic (default).' },
            },
            required: ['type', 'name', 'content'],
          },
        },
        founder_email: { type: 'string', description: "Optional — resolved from the domain via world_founders if omitted." },
        allow_apex_mx: { type: 'boolean', description: 'Only true after the user confirms: an MX on the domain itself changes where its mail is delivered.' },
      },
      required: ['domain', 'records'],
    }
  },
  // ── Billing (catalog-only) ────────────────────────────────────────
  // These decide what is SOLD, never what it COSTS. Stripe products and prices are
  // created by a human in the Stripe dashboard; the agent only chooses which existing
  // price is sellable and how it is presented.
  {
    name: 'list_stripe_prices',
    description: 'List the active prices that exist in the platform Stripe account, so you can see what is available to sell. Read-only — it never creates anything in Stripe. Each price reports a derived kind: "fixed" (one-time set amount), "custom_amount" (buyer types the amount, e.g. a donation) or "recurring" (a subscription, with its interval). Superadmin only.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_products',
    description: 'List the products currently sellable on Vegvisr — the billing catalog. This is what a page can link a buy button to. Public information: no auth needed.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'set_product',
    description: 'Make an existing Stripe price sellable, or update how it is presented. Upserts one row in the billing catalog — it does NOT create a Stripe product or price, and cannot change an amount. The kind (fixed/custom_amount/recurring) is derived from the Stripe price itself and a contradicting kind is refused, so a recurring price can never be sold in one-time mode. Use list_stripe_prices first to get a real price id. Superadmin only.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Catalog id — a readable slug like "prod_nine_supporter". This is what a page\'s buy button refers to, NOT the Stripe prod_... id.' },
        name: { type: 'string', description: 'Display name shown to a buyer.' },
        stripe_price_id: { type: 'string', description: 'An existing Stripe price id (price_...), from list_stripe_prices.' },
        description: { type: 'string', description: 'Short description shown to a buyer.' },
        price_nok: { type: 'number', description: 'Display-only amount in whole NOK. Defaults from the Stripe price. Never charged from.' },
        grants: { type: 'string', description: 'Entitlement key a purchase should confer. Recorded on the order but not yet enforced anywhere.' },
        active: { type: 'boolean', description: 'false removes it from the catalog without deleting history. Defaults true.' }
      },
      required: ['id', 'name', 'stripe_price_id']
    }
  },
  {
    name: 'list_orders',
    description: 'List billing activity: one-time orders and supporter subscriptions. Status "pending" means a checkout was started, "paid"/"active" means the Stripe webhook confirmed it. Superadmin sees all buyers. Use this to answer "has anyone bought/donated yet".',
    input_schema: { type: 'object', properties: {} }
  },
]

/**
 * Proff.no tools for Norwegian business/person lookups (Brønnøysundregistrene)
 */
const PROFF_TOOLS = [
  {
    name: 'proff_search_companies',
    description: 'Search for Norwegian companies in Brønnøysundregistrene using name, industry/NACE code, company type, location, and other register filters. Returns the current page of companies plus totalResults across all pages. Use this for filtered search and count questions.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Company name to search for (e.g., "Equinor", "Spotify Norway")'
        },
        industryCode: {
          type: 'string',
          description: 'Industry/NACE code, e.g. "64.312"'
        },
        industry: {
          type: 'string',
          description: 'Industry text filter'
        },
        location: {
          type: 'string',
          description: 'Location filter, e.g. "Oslo" or "Vestland"'
        },
        companyType: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: 'Company type codes like AS, ANS, EP or NUF'
        },
        filter: {
          type: 'string',
          description: 'Custom Proff filter string, e.g. "status:AKTIVT"'
        },
        sort: {
          type: 'string',
          description: 'Sort order such as relevance, profitDesc, revenueDesc or companyNameDesc'
        },
        pageSize: {
          type: 'integer',
          description: 'Results per page'
        },
        pageNumber: {
          type: 'integer',
          description: 'Page number'
        },
        numEmployeesFrom: {
          type: 'string',
          description: 'Minimum number of employees'
        },
        numEmployeesTo: {
          type: 'string',
          description: 'Maximum number of employees'
        },
        revenueFrom: {
          type: 'string',
          description: 'Minimum revenue'
        },
        revenueTo: {
          type: 'string',
          description: 'Maximum revenue'
        },
        profitFrom: {
          type: 'string',
          description: 'Minimum profit'
        },
        profitTo: {
          type: 'string',
          description: 'Maximum profit'
        },
        establishedYearFrom: {
          type: 'string',
          description: 'Earliest establishment year'
        },
        establishedYearTo: {
          type: 'string',
          description: 'Latest establishment year'
        }
      }
    }
  },
  {
    name: 'proff_get_financials',
    description: 'Get financial data for a Norwegian company: revenue (omsetning), profit (resultat), EBITDA, and other key metrics. Requires the org.nr from proff_search_companies.',
    input_schema: {
      type: 'object',
      properties: {
        orgNr: {
          type: 'string',
          description: 'Norwegian organization number (org.nr) from proff_search_companies, e.g., "910298372"'
        }
      },
      required: ['orgNr']
    }
  },
  {
    name: 'proff_get_company_details',
    description: 'Get detailed company info: board members, shareholders, company status, addresses. Requires the org.nr from proff_search_companies.',
    input_schema: {
      type: 'object',
      properties: {
        orgNr: {
          type: 'string',
          description: 'Norwegian organization number (org.nr) from proff_search_companies, e.g., "910298372"'
        }
      },
      required: ['orgNr']
    }
  },
  {
    name: 'proff_get_public_company_info',
    description: 'Get public foretaksinformasjon for a Norwegian company: name, org.nr, purpose, company type, NACE, managing director, phone numbers, addresses, registration statuses, share capital, and status. Requires the org.nr from proff_search_companies.',
    input_schema: {
      type: 'object',
      properties: {
        orgNr: {
          type: 'string',
          description: 'Norwegian organization number (org.nr) from proff_search_companies, e.g., "892545642"'
        }
      },
      required: ['orgNr']
    }
  },
  {
    name: 'proff_search_persons',
    description: 'Search for a person by name in the Norwegian business registry. Returns personId needed for other Proff person tools. Use this to find connections between people.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Person name to search for (e.g., "Maiken Sneeggen", "Tor Arne Håve")'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'proff_get_person_details',
    description: 'Get detailed person info: board positions, roles, connected companies, roles and titles. Requires the personId from proff_search_persons.',
    input_schema: {
      type: 'object',
      properties: {
        personId: {
          type: 'string',
          description: 'Proff personId from proff_search_persons'
        }
      },
      required: ['personId']
    }
  },
  {
    name: 'generate_image',
    description: 'Generate an image from a text prompt with a Cloudflare Workers AI model (no key needed; the reply names the model). Returns an imgix URL. Use when the user asks to "generate", "create", "draw", or "make" an image. After generation, always display the image URL as a markdown image in your response: ![description](url)',
    input_schema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed description of the image to generate'
        },
        negative_prompt: {
          type: 'string',
          description: 'Elements to avoid. Only some models take it; the reply says when it was not used — put what matters into the prompt itself.'
        },
        width: {
          type: 'integer',
          description: 'Width in pixels (256–2048, rounded to a multiple of 8; default 1120)'
        },
        height: {
          type: 'integer',
          description: 'Height in pixels (256–2048, rounded to a multiple of 8; default 1120)'
        },
        model: {
          type: 'string',
          enum: ['@cf/leonardo/lucid-origin', '@cf/leonardo/phoenix-1.0', '@cf/black-forest-labs/flux-2-klein-4b', '@cf/black-forest-labs/flux-2-klein-9b', '@cf/black-forest-labs/flux-2-dev'],
          description: 'Which Workers AI model. Omit for the default, Lucid Origin. flux-2-klein-4b is the cheapest and fastest (about $0.001 an image); flux-2-klein-9b the same with better quality; flux-2-dev the most detailed and slowest; phoenix-1.0 is the only one that takes negative_prompt. Choose one only when the user names it, asks for FLUX, or asks for a cheap draft.'
        },
        seed: {
          type: 'integer',
          description: 'Random seed for reproducibility'
        }
      },
      required: ['prompt']
    }
  },
  {
    name: 'compose_image_from_references',
    description: 'Compose a NEW image from one to four reference pictures you already have URLs for, using gpt-image-2.5. Use this when the point is a SPECIFIC thing rather than a described one — this exact product, mascot, person or logo, placed in a new scene, or two of them combined. generate_image is the right tool when a description is enough; this one is slower and costs real money per call. ORDER MATTERS: write the prompt referring to "the first reference image", "the second", and so on, matching the order of referenceImageUrls. List every feature that must survive (exact colours, markings, clothing) — what you do not name may change. Returns a base64 image; upload it if it should be kept. Reference URLs must be images stored in VEGR.AI (vegvisr.imgix.net, *.vegvisr.org, *.vegr.ai) or in a World\'s own image storage (cdn.<the World\'s domain>, e.g. https://cdn.sodesign.no/photos/...); any other host is refused.',
    input_schema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'What to make, naming each reference by position and listing every feature that must be preserved.'
        },
        referenceImageUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'One to four https image URLs stored in VEGR.AI or in a World\'s own image storage (cdn.<domain>), in the order the prompt refers to them.'
        },
        quality: {
          type: 'string',
          enum: ['low', 'high', 'max'],
          description: 'low (~13s, ~$0.03) · high (~33s, ~$0.06) · max (~99s, ~$0.22). Measured. Default low; ask the user before spending more. max is available here and NOT over MCP, because a person is watching this one.'
        },
        size: {
          type: 'string',
          description: 'WIDTHxHEIGHT with both edges a multiple of 16, or "auto". E.g. 1280x720 for 16:9, 1024x1024 square, 720x1280 for a story.'
        },
        model: {
          type: 'string',
          enum: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'],
          description: 'sunburst for editing precision (default), flare for speed.'
        }
      },
      required: ['prompt', 'referenceImageUrls']
    }
  },
  {
    name: 'proff_find_business_network',
    description: 'Find the shortest path/connection between two people in the Norwegian business network. Shows how they are connected through companies and roles. Requires personIds from proff_search_persons.',
    input_schema: {
      type: 'object',
      properties: {
        fromPersonId: {
          type: 'string',
          description: 'Proff personId of the first person (from proff_search_persons)'
        },
        toPersonId: {
          type: 'string',
          description: 'Proff personId of the second person (from proff_search_persons)'
        }
      },
      required: ['fromPersonId', 'toPersonId']
    }
  }
]


/**
 * Claude API native web search tool (server-side — no API key needed from us)
 */
const WEB_SEARCH_TOOL = {
  type: 'web_search_20250305',
  name: 'web_search',
  max_uses: 5
}

export { TOOL_DEFINITIONS, WEB_SEARCH_TOOL, PROFF_TOOLS }
