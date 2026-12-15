// vite-plugin-dag-relay.js
//
// The local stand-in for the two nginx locations that relay the live DAG backdrop through this
// origin (deploy/nginx-covex-site.conf, `location ^~ /dag/` and `location ^~ /dag-api/`). It
// exists for two different reasons and behaves differently for each, which is the whole point
// of the switch below.
//
// 1. OFF BY DEFAULT: a first-party placeholder, and no network at all.
//    Vite's dev and preview servers fall back to index.html for any path they do not have a
//    file for. Without this middleware /dag/ would be answered with the APP SHELL, so the
//    backdrop's frame would load the whole application inside itself, once per frame, for ever.
//    It would also make the asset-graph measurement (which drives `vite preview`) grade a page
//    that does not exist in production. So the default answer is a tiny first-party document
//    that paints nothing and contacts nobody. That keeps the measurement hermetic and
//    deterministic, which is what its drift gate demands.
//
// 2. COVEX_DAG_RELAY=1: the real relay, so the backdrop can be seen and proven locally.
//    `COVEX_DAG_RELAY=1 npm run preview` fetches the upstream page, its assets and its data API
//    from this machine and applies deploy/dag-relay.mjs's substitutions to the HTML and the
//    JavaScript, exactly as the sub_filter lines in the two nginx configs do. The browser then
//    contacts nothing but the local origin, which is the property the whole change exists for
//    and the one worth being able to watch in a real browser.
//
// THIS IS NOT NGINX AND DOES NOT PRETEND TO BE. It shares the substitution table with the
// configs (one module, asserted by src/__tests__/dagRelay.test.js) and it strips the same
// request headers, but the caching, the rate limit and the TLS verification are the edge's job
// and are not reproduced here. Local evidence from this plugin is evidence about the
// substitutions and about what the browser contacts, not about the edge configuration.
import { Agent, request as httpsRequest } from 'node:https'
import {
  DAG_DATA_PREFIX,
  DAG_PAGE_PREFIX,
  DAG_UPSTREAM_DATA_AUTHORITY,
  DAG_UPSTREAM_PAGE_HOST,
  rewriteRelayed,
} from '../deploy/dag-relay.mjs'

const RELAY_ENV = 'COVEX_DAG_RELAY'

// A first-party document that paints nothing. The backdrop composites it like any other frame,
// so with the relay off the local page shows its themed canvas and no DAG. Said out loud here
// because a blank backdrop in local preview is otherwise a puzzle, not a decision.
const PLACEHOLDER = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  '<title>DAG backdrop placeholder</title>',
  '<style>html,body{margin:0;height:100%;background:transparent}</style>',
  '</head><body><!-- Local stand-in for the relayed DAG view. Set COVEX_DAG_RELAY=1 to relay',
  ' the real one through this server. -->\n</body></html>\n',
].join('')

const REWRITTEN_TYPES = /^(text\/html|application\/javascript|text\/javascript)\b/i

function classify(rawUrl) {
  const url = rawUrl || ''
  if (url === DAG_DATA_PREFIX || url.startsWith(`${DAG_DATA_PREFIX}/`)) {
    return { kind: 'data', path: url.slice(DAG_DATA_PREFIX.length) || '/' }
  }
  if (url === DAG_PAGE_PREFIX.slice(0, -1) || url.startsWith(DAG_PAGE_PREFIX)) {
    return { kind: 'page', path: url.slice(DAG_PAGE_PREFIX.length - 1) || '/' }
  }
  return null
}

function servePlaceholder(res, kind) {
  if (kind === 'data') {
    res.statusCode = 503
    res.setHeader('content-type', 'application/json')
    res.end('{"error":"the DAG relay is off in this local server; set COVEX_DAG_RELAY=1"}\n')
    return
  }
  res.statusCode = 200
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(PLACEHOLDER)
}

// A reused upstream socket has been observed to accept the request, send the
// headers, and then stall. The visualizer bundle never arrives, the iframe
// stays at readyState interactive, and the page keeps the black underlay.
// One fresh connection per fetch, plus one retry, is what actually paints.
const relayAgent = new Agent({ keepAlive: false })
const relayCache = new Map()

function sendCached(res, hit) {
  res.statusCode = hit.status
  if (hit.type) res.setHeader('content-type', hit.type)
  res.setHeader('content-length', hit.body.length)
  res.end(hit.body)
}

function relay(req, res, target) {
  const key = `${target.kind}:${target.path}`
  // The data feed changes. Caching it would freeze the graph on the first sample.
  const hit = target.kind === 'page' ? relayCache.get(key) : null
  if (hit) return sendCached(res, hit)
  const authority = target.kind === 'data' ? DAG_UPSTREAM_DATA_AUTHORITY : DAG_UPSTREAM_PAGE_HOST
  const [hostname, port] = authority.split(':')
  const attempt = (left) => {
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      if (left > 0) {
        attempt(left - 1)
        return
      }
      if (res.writableEnded) return
      res.statusCode = 502
      res.setHeader('content-type', 'text/plain')
      res.end(`dag relay upstream failed: ${error.message}\n`)
    }
    const upstream = httpsRequest(
      {
        hostname,
        port: port || 443,
        path: target.path,
        method: 'GET',
        servername: hostname,
        agent: relayAgent,
        // The same set the edge sends: a fixed identity, no cookie, no referer, no forwarded
        // address, and no compression so the substitutions can run over the body.
        headers: {
          host: authority,
          accept: req.headers.accept || '*/*',
          'accept-encoding': 'identity',
          'user-agent': 'covex-dag-relay/1.0 (+https://covex.studio)',
        },
      },
      (up) => {
        const type = String(up.headers['content-type'] || '')
        const chunks = []
        up.on('data', (c) => chunks.push(c))
        up.on('end', () => {
          if (settled) return
          settled = true
          let body = Buffer.concat(chunks)
          if (REWRITTEN_TYPES.test(type)) {
            body = Buffer.from(rewriteRelayed(body.toString('utf8'), req.headers.host || ''))
          }
          const status = up.statusCode || 502
          if (target.kind === 'page' && status < 400 && body.length > 0) {
            relayCache.set(key, { status, type, body })
          }
          if (res.writableEnded) return
          res.statusCode = status
          if (type) res.setHeader('content-type', type)
          res.end(body)
        })
        up.on('error', fail)
      },
    )
    const killer = setTimeout(() => upstream.destroy(new Error('timeout')), 8000)
    upstream.on('error', (error) => {
      clearTimeout(killer)
      fail(error)
    })
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy()
    })
    upstream.end()
  }
  attempt(1)
}

export function dagRelay() {
  const live = process.env[RELAY_ENV] === '1'
  const middleware = (req, res, next) => {
    const target = classify(req.url)
    if (!target) return next()
    if (!live) return servePlaceholder(res, target.kind)
    return relay(req, res, target)
  }
  return {
    name: 'covex-dag-relay',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
