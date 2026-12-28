/**
 * Skill tags — host half.
 *
 * Owns the durable tag graph (tags, skill↔tag, workspace↔tag, a conversation's
 * pre-start choice and its frozen snapshot), the HTTP bridge the browser half
 * reads and writes, and the per-conversation enforcement: the persisted skill
 * catalog is rewritten to the conversation's group, and the `skill` tool is
 * guarded so an out-of-group load is refused with a readable reason.
 *
 * Also relays the `skills.sh` catalog: search, and install into the global
 * skill directory this Harness already watches.
 *
 * @module dsh-skill-tags
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** Plugin row name. */
export const name = 'skill-tags'

/**
 * Host services this plugin needs to resolve Workspaces, skills, and the HTTP
 * carrier. `connection` is optional and read with `ctx.get`, so the bridge still
 * works where it is absent and only gains host route admission where it exists.
 */
export const inject = ['skills', 'tools', 'workingDirectory', 'workspaceRegistry', 'webServer', 'agents']

/**
 * Admit a bridge request the way the host's own `/api` channel does.
 *
 * The host keeps the source policy (loopback/bind Host, `Origin`, `Sec-Fetch-Site`)
 * and credential verification behind `connection.admit`; re-implementing either
 * here would drift from it. Without a `connection` service the route keeps
 * `auth: 'required'` and only the handler's own checks apply.
 *
 * The object handed over is the handler's `request`, whose `url` is a `URL` and
 * which carries the listener's `signal`. `connection.admit` is documented to
 * take `ConnectionTrustRequest` facts, and the shipped implementation spreads
 * whatever it receives into those facts; a node `IncomingMessage` cannot be
 * spread (its body getter lives on the prototype), so passing the raw request
 * would make `admit` throw and the listener answer every call with 400.
 * @param ctx - the plugin context.
 * @param request - the handler's request, as the webserver passes it.
 * @returns `undefined` when the host admitted the request, otherwise the
 *   refusal status and reason.
 */
function hostRefusal(ctx, request) {
  const connection = ctx.get?.('connection')
  if (connection === undefined || typeof connection.admit !== 'function') return undefined
  const admission = connection.admit({
    headers: request.headers ?? {},
    method: request.method,
    url: request.url,
    transport: 'http',
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    socket: request.socket,
  })
  if (admission === undefined || admission === null || !('rejection' in admission)) return undefined
  const status = admission.rejection === 401 || admission.rejection === 403 ? admission.rejection : 503
  const reason = status === 401
    ? '未通过宿主身份校验'
    : status === 503
      ? '宿主身份校验暂不可用'
      : '来源不在宿主的受信范围内'
  return { status, reason }
}

/**
 * The directory a Workspace's new Sessions start in, across DSH versions.
 *
 * DSH 0.4 makes a Workspace own an environment instead of a directory and
 * removes `Workspace.path`; the directory now lives in the default
 * environment (`environments.mainDirectory(defaultEnvironmentId)`). DSH 0.3
 * still stores it directly on `path`. Callers that need to match a Session's
 * working directory use this helper so both layouts resolve.
 * @param ctx - plugin context carrying `workspaceRegistry`.
 * @param workspace - a Workspace from `workspaceRegistry.list()`.
 * @returns the main directory when it can be read, otherwise undefined.
 */
function workspaceDirectory(ctx, workspace) {
  if (typeof workspace.path === 'string') return workspace.path
  if (workspace.defaultEnvironmentId === undefined) return undefined
  try {
    const directory = ctx.workspaceRegistry.environments?.mainDirectory?.(workspace.defaultEnvironmentId)
    return typeof directory === 'string' ? directory : undefined
  } catch {
    return undefined
  }
}

/**
 * The same admission, with a host that throws treated as "no host admission
 * available". The handler's own source checks still apply, and a broken or
 * upgraded-out admission API never turns every call into a 400 or a 503.
 * @param ctx - the plugin context.
 * @param request - the handler's request.
 * @returns `undefined` when admitted, otherwise the refusal to answer with.
 */
function admitViaConnection(ctx, request) {
  try {
    return hostRefusal(ctx, request)
  } catch (error) {
    console.warn('[skill-tags] host admission failed:', String(error))
    return undefined
  }
}

const API_PREFIX = '/api/dsh-skill-tags'
const STATE_VERSION = 1
/** Longest tag label the store accepts; the page uses the same limit. */
const MAX_TAG_NAME = 60

/** The one catalog this plugin relays; every request goes to a fixed path here. */
const CATALOG_ORIGIN = 'https://skills.sh'
/** The ranking page lives on the site host, which is not the API origin. */
const LEADERBOARD_URL = 'https://www.skills.sh/'
/** Longest search term accepted; the page uses the same limit. */
const CATALOG_QUERY_MAX = 100
/** Shortest search term accepted: the catalog itself rejects anything shorter. */
const CATALOG_QUERY_MIN = 2
/** Most hits returned to the page by one search. */
const CATALOG_RESULTS_MAX = 40
/** Most ranking rows kept from one page read; the page carries about 600. */
const LEADERBOARD_ROWS_MAX = 600
/** How long one ranking page is reused before it is fetched again. */
const LEADERBOARD_TTL_MS = 10 * 60 * 1000
/** Byte ceilings: the search document, the skill package, one skill's text. */
const CATALOG_SEARCH_BYTES = 1 << 20
const CATALOG_PACKAGE_BYTES = 16 << 20
const CATALOG_SKILL_BYTES = 8 << 20
/** The ranking page is a rendered document, so it is read with its own ceiling. */
const LEADERBOARD_BYTES = 4 << 20
/** Most files one catalog skill may contain. */
const CATALOG_FILES_MAX = 400
/** A catalog `source` segment or `skillId` has the shape of a GitHub path segment. */
const CATALOG_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
/** A skill name DSH can load: `dsh-skill` validates exactly this shape. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** A relative path inside one skill directory; no absolute and no `.`/`..`. */
const CATALOG_RELATIVE_PATH = /^[A-Za-z0-9._/-]{1,200}$/

/** DeepSeek Harness data root: `$DSH_HOME`, else `~/.dsh`. */
function dshHome() {
  const value = process.env.DSH_HOME
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return join(homedir(), '.dsh')
}

/** A fresh empty tag graph. */
function emptyGraph() {
  return { version: STATE_VERSION, tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {}, installs: {} }
}

/**
 * Keep only the fields the store understands, so a hand-edited or older file
 * cannot leak unexpected shapes into the page.
 * @param raw - parsed state file (or undefined).
 */
function normalizeGraph(raw) {
  const graph = emptyGraph()
  if (raw === null || typeof raw !== 'object') return graph
  if (Array.isArray(raw.tags)) {
    const seenIds = new Set()
    const seenNames = new Set()
    for (const tag of raw.tags) {
      if (tag === null || typeof tag !== 'object') continue
      if (typeof tag.id !== 'string') continue
      const label = tagLabel(tag.name)
      const folded = label.toLowerCase()
      // A hand-edited file with a repeated id or name would render duplicate
      // React keys and make rename/delete ambiguous; keep the first entry.
      if (label === '' || seenIds.has(tag.id) || seenNames.has(folded)) continue
      seenIds.add(tag.id)
      seenNames.add(folded)
      graph.tags.push({ id: tag.id, name: label, createdAt: typeof tag.createdAt === 'string' ? tag.createdAt : new Date().toISOString() })
    }
  }
  const table = (value) => {
    const out = {}
    if (value === null || typeof value !== 'object') return out
    for (const [key, ids] of Object.entries(value)) {
      if (!Array.isArray(ids)) continue
      out[key] = [...new Set(ids.filter(id => typeof id === 'string'))]
    }
    return out
  }
  graph.skillTags = table(raw.skillTags)
  graph.workspaceTags = table(raw.workspaceTags)
  graph.sessionTags = table(raw.sessionTags)
  graph.sessionChoices = table(raw.sessionChoices)
  // `null` is meaningful here ("all skills"), so it must survive normalization;
  // a missing key means "not resolved yet".
  const allow = {}
  if (raw.sessionAllow !== null && typeof raw.sessionAllow === 'object') {
    for (const [key, value] of Object.entries(raw.sessionAllow)) {
      if (value === null) allow[key] = null
      else if (Array.isArray(value)) allow[key] = [...new Set(value.filter(name => typeof name === 'string'))]
    }
  }
  graph.sessionAllow = allow
  // Provenance for skills this plugin downloaded: only what the page shows and
  // what an overwrite needs, so a hand-edited file cannot inject anything else.
  const installs = {}
  if (raw.installs !== null && typeof raw.installs === 'object') {
    for (const [name, record] of Object.entries(raw.installs)) {
      if (!SKILL_NAME.test(name) || record === null || typeof record !== 'object') continue
      const source = catalogSource(record.source)
      const skillId = typeof record.skillId === 'string' && CATALOG_IDENTIFIER.test(record.skillId) ? record.skillId : undefined
      if (source === undefined || skillId === undefined) continue
      installs[name] = {
        source,
        skillId,
        installedAt: typeof record.installedAt === 'string' ? record.installedAt : new Date().toISOString(),
        ...(typeof record.hash === 'string' ? { hash: record.hash.slice(0, 128) } : {}),
      }
    }
  }
  graph.installs = installs
  return graph
}

/** One tag id that does not collide with an existing tag. */
function newTagId(graph) {
  let id
  do {
    id = `tag_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
  } while (graph.tags.some(tag => tag.id === id))
  return id
}

/** Zero-width and whitespace-only labels would render as a blank tag everywhere. */
const INVISIBLE_LABEL = /^[\s\u200b-\u200d\ufeff]*$/

/** A trimmed, NFC tag label; `''` when the value cannot be a name. */
function tagLabel(value) {
  if (typeof value !== 'string') return ''
  const label = value.normalize('NFC').trim()
  return INVISIBLE_LABEL.test(label) ? '' : label
}

/**
 * Whether another tag already carries this label. Comparison ignores case so
 * "Skills" and "skills" cannot coexist, which would be indistinguishable in the
 * pickers and menus that show names only.
 * @param state - the current tag graph.
 * @param label - the already trimmed candidate label.
 * @param exceptId - the tag being renamed, which may keep its own name.
 */
function tagNameTaken(state, label, exceptId) {
  const folded = label.normalize('NFC').toLowerCase()
  return state.tags.some(tag => tag.id !== exceptId && tag.name.normalize('NFC').toLowerCase() === folded)
}

/**
 * An error with a stable code beside its human text: the page localizes by
 * code, and an older page that only reads `error` still gets a usable sentence.
 */
function codedFailure(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Validate and normalize a tag label for create/rename. Length counts Unicode
 * code points, so 60 emoji are 60 characters rather than 120 UTF-16 units.
 * @param state - the tag graph the name must be unique in.
 * @param value - the raw name from the page.
 * @param exceptId - the tag being renamed, which may keep its own name.
 */
function validateTagLabel(state, value, exceptId) {
  const label = tagLabel(value)
  if (label === '') throw codedFailure('tag-empty', '标签名不能为空')
  if ([...label].length > MAX_TAG_NAME) throw codedFailure('tag-too-long', `标签名最多 ${MAX_TAG_NAME} 个字符`)
  if (tagNameTaken(state, label, exceptId)) throw codedFailure('tag-taken', '同名标签已存在')
  return label
}

/** Write one JSON reply on the raw carrier response. */
function writeJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(JSON.stringify(value))
}

/** Read a bounded JSON request body; `undefined` when it is not JSON. */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 256 * 1024) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * Accept only loopback callers addressed by a loopback hostname: the bridge
 * mutates local state. Checking the Host header as well as the socket defeats
 * DNS rebinding, where a page on the attacker's domain resolves to 127.0.0.1
 * and therefore looks same-origin.
 */
function isLocalRequest(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const host = request.headers.host
  if (typeof host !== 'string' || host.trim() === '') return false
  let hostname
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  if (!LOOPBACK_HOSTS.has(hostname)) return false
  const origin = request.headers.origin
  if (typeof origin === 'string') {
    try {
      if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) return false
    } catch {
      return false
    }
  }
  const address = request.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

// ---- skills.sh catalog ---------------------------------------------------

/** A trimmed catalog label, or `undefined` when it is empty or too long. */
function catalogLabel(value, max) {
  if (typeof value !== 'string') return undefined
  const label = value.trim()
  return label === '' || label.length > max ? undefined : label
}

/** `owner/repo` with both segments validated, or `undefined`. */
function catalogSource(value) {
  if (typeof value !== 'string') return undefined
  const parts = value.split('/')
  if (parts.length !== 2) return undefined
  return parts.every(part => CATALOG_IDENTIFIER.test(part)) ? `${parts[0]}/${parts[1]}` : undefined
}

/**
 * Read one bounded document from a fixed skills.sh address. The URL is built
 * from constants and validated identifiers, never from caller input, and a
 * redirect is refused so the request cannot be steered elsewhere.
 * @param url - the absolute catalog URL to read.
 * @param options - accept header, fetch implementation, timeout, and ceiling.
 * @returns the decoded body, still to be parsed by the caller.
 */
async function fetchCatalogText(url, { accept = 'application/json', fetchImpl, timeoutMs, maxBytes }) {
  let response
  try {
    response = await fetchImpl(url, {
      headers: { accept },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw codedFailure('catalog-upstream', '连不上 skills.sh，请检查网络后重试')
  }
  if (!response.ok) throw codedFailure('catalog-upstream', `skills.sh 暂时不可用（HTTP ${response.status}）`)
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw codedFailure('catalog-response', 'skills.sh 返回的内容过大，已放弃')
  }
  const reader = response.body?.getReader()
  if (reader === undefined) throw codedFailure('catalog-response', 'skills.sh 返回了空响应')
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw codedFailure('catalog-response', 'skills.sh 返回的内容过大，已放弃')
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } catch (error) {
    if (error?.code === 'catalog-response') throw error
    throw codedFailure('catalog-response', '读取 skills.sh 响应时中断，请重试')
  } finally {
    try { reader.releaseLock() } catch { /* already released */ }
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The same read, parsed as JSON: what the catalog's API endpoints answer.
 * @param url - the absolute catalog API URL to read.
 * @param options - fetch implementation, timeout, and byte ceiling.
 */
async function fetchCatalogJson(url, options) {
  const text = await fetchCatalogText(url, options)
  try {
    return JSON.parse(text)
  } catch {
    throw codedFailure('catalog-response', 'skills.sh 返回了无法解析的内容')
  }
}

/** Keep only the search fields the page may show, in upstream order. */
function readCatalogSearch(payload) {
  const raw = payload !== null && typeof payload === 'object' ? payload.skills : undefined
  if (!Array.isArray(raw)) throw codedFailure('catalog-response', 'skills.sh 的搜索结果格式无法识别')
  const skills = []
  const seen = new Set()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const source = catalogSource(entry.source)
    const skillId = typeof entry.skillId === 'string' && CATALOG_IDENTIFIER.test(entry.skillId) ? entry.skillId : undefined
    const name = catalogLabel(entry.name, 200)
    if (source === undefined || skillId === undefined || name === undefined) continue
    const id = `${source}/${skillId}`
    if (seen.has(id)) continue
    seen.add(id)
    skills.push({
      id,
      source,
      skillId,
      name,
      ...(Number.isSafeInteger(entry.installs) && entry.installs >= 0 ? { installs: entry.installs } : {}),
    })
    if (skills.length >= CATALOG_RESULTS_MAX) break
  }
  return skills
}

/**
 * Search the skills.sh catalog.
 * @param query - the user's search term.
 * @param options - test seams: `fetch`, `timeoutMs`.
 * @returns the normalized query and its hits.
 */
export async function searchCatalog(query, options = {}) {
  const fetchImpl = options.fetch ?? fetch
  const normalized = typeof query === 'string' ? query.trim() : ''
  if ([...normalized].length < CATALOG_QUERY_MIN) {
    throw codedFailure('catalog-query', `搜索词至少 ${CATALOG_QUERY_MIN} 个字符`)
  }
  if ([...normalized].length > CATALOG_QUERY_MAX) throw codedFailure('catalog-query', `搜索词最多 ${CATALOG_QUERY_MAX} 个字符`)
  const url = new URL(`${CATALOG_ORIGIN}/api/search`)
  url.searchParams.set('q', normalized)
  const payload = await fetchCatalogJson(url, { fetchImpl, timeoutMs: options.timeoutMs ?? 15_000, maxBytes: CATALOG_SEARCH_BYTES })
  return { query: normalized, skills: readCatalogSearch(payload) }
}

/**
 * Unescape the escaped JSON text a Next.js flight payload carries. Only the
 * escapes a JSON document can contain are honored; anything else is copied
 * through, because this reads a rendered page this plugin does not own.
 * @param text - the raw page body.
 */
function unescapeFlightFragment(text) {
  const escapes = { '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char !== '\\') {
      out += char
      continue
    }
    const next = text[index + 1]
    index += 1
    if (next === 'u') {
      const code = Number.parseInt(text.slice(index + 1, index + 5), 16)
      if (Number.isInteger(code)) out += String.fromCharCode(code)
      index += 4
      continue
    }
    out += Object.prototype.hasOwnProperty.call(escapes, next) ? escapes[next] : next
  }
  return out
}

/**
 * Read the all-time install ranking the catalog homepage renders. There is no
 * JSON endpoint for it: the ranking is part of the page's flight payload, so
 * this looks for the array, unescapes it, and validates every row. A changed
 * page shape surfaces as `catalog-response` rather than as a wrong ranking.
 *
 * Rows whose `source` is not `owner/repo` are dropped: they are not addressed
 * by the catalog's download path, so the page could not install them.
 * @param html - the rendered ranking page.
 */
function readLeaderboardPayload(html) {
  const unescaped = unescapeFlightFragment(html)
  const marker = '"initialSkills":['
  const found = unescaped.indexOf(marker)
  if (found < 0) throw codedFailure('catalog-response', 'skills.sh 的排行榜页面格式无法识别')
  const from = found + marker.length - 1
  let depth = 0
  let inString = false
  let end = -1
  for (let index = from; index < unescaped.length; index += 1) {
    const char = unescaped[index]
    if (inString) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  if (end < 0) throw codedFailure('catalog-response', 'skills.sh 的排行榜数据不完整')
  let rows
  try {
    rows = JSON.parse(unescaped.slice(from, end))
  } catch {
    throw codedFailure('catalog-response', 'skills.sh 的排行榜数据无法解析')
  }
  if (!Array.isArray(rows)) throw codedFailure('catalog-response', 'skills.sh 的排行榜数据无法解析')
  const skills = []
  const seen = new Set()
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const source = catalogSource(row.source)
    const skillId = typeof row.skillId === 'string' && CATALOG_IDENTIFIER.test(row.skillId) ? row.skillId : undefined
    const name = catalogLabel(row.name, 200)
    if (source === undefined || skillId === undefined || name === undefined) continue
    const id = `${source}/${skillId}`
    if (seen.has(id)) continue
    seen.add(id)
    skills.push({
      id,
      source,
      skillId,
      name,
      installs: Number.isSafeInteger(row.installs) && row.installs >= 0 ? row.installs : 0,
    })
  }
  // The page is ordered already; sorting keeps a reordered payload honest.
  skills.sort((a, b) => b.installs - a.installs)
  return skills.slice(0, LEADERBOARD_ROWS_MAX)
}

/**
 * The catalog's all-time install ranking.
 * @param options - test seams: `fetch`, `timeoutMs`.
 */
export async function leaderboardSkills(options = {}) {
  const fetchImpl = options.fetch ?? fetch
  const html = await fetchCatalogText(LEADERBOARD_URL, {
    accept: 'text/html',
    fetchImpl,
    timeoutMs: options.timeoutMs ?? 20_000,
    maxBytes: LEADERBOARD_BYTES,
  })
  return { skills: readLeaderboardPayload(html) }
}

/**
 * Read the two frontmatter fields install needs, from a leading `---` block —
 * the same place DSH takes a skill's name and description from. This is a line
 * reader, not a YAML parser: a block scalar or flow collection is recorded as
 * written, which is harmless because `name` must then pass the kebab-case check
 * and `description` only has to exist.
 * @param text - the SKILL.md document.
 */
function readSkillFrontmatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^\ufeff/, ''))
  if (block === null) return {}
  const fields = {}
  for (const line of block[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (pair === null) continue
    const key = pair[1]
    if (key !== 'name' && key !== 'description') continue
    let value = pair[2].trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1).trim()
    }
    // `name:` with nothing after it is not a name; every other value is kept.
    if (value === '') continue
    fields[key] = value
  }
  return fields
}

/**
 * A path inside one skill directory: relative, harmless on every platform, and
 * unable to escape the directory it is written into.
 * @param value - the upstream `path` field.
 */
function readCatalogPath(value) {
  if (typeof value !== 'string' || !CATALOG_RELATIVE_PATH.test(value)) return undefined
  if (value.startsWith('/') || value.includes('\\')) return undefined
  const segments = value.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return value
}

/** Validate every file of an install payload; everything or nothing. */
function readCatalogFiles(payload) {
  const raw = payload !== null && typeof payload === 'object' ? payload.files : undefined
  if (!Array.isArray(raw) || raw.length === 0) throw codedFailure('catalog-response', 'skills.sh 返回的技能包是空的')
  if (raw.length > CATALOG_FILES_MAX) throw codedFailure('catalog-response', `技能包含的文件超过 ${CATALOG_FILES_MAX} 个，已放弃安装`)
  const files = []
  const seen = new Set()
  let bytes = 0
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') throw codedFailure('catalog-response', '技能包含有无法识别的条目')
    const path = readCatalogPath(entry.path)
    if (path === undefined) {
      const shown = typeof entry.path === 'string' ? entry.path.slice(0, 120) : '（非字符串）'
      throw codedFailure('catalog-path', `技能包里有不安全的文件路径（${shown}），已拒绝安装`)
    }
    if (typeof entry.contents !== 'string') throw codedFailure('catalog-response', `技能包里的 ${path} 没有可读内容`)
    if (seen.has(path)) throw codedFailure('catalog-response', `技能包里重复出现同一个文件（${path}）`)
    seen.add(path)
    bytes += Buffer.byteLength(entry.contents, 'utf8')
    if (bytes > CATALOG_SKILL_BYTES) throw codedFailure('catalog-response', '技能包超过 8 MB，已放弃安装')
    files.push({ path, contents: entry.contents })
  }
  return files
}

/** Whether a path exists at all, of any type. */
async function pathExists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * The directory of a listed skill, but only when it is a direct child of this
 * profile's user skill root. Everything else — project, shared, bundled and
 * custom layers, and anything outside that one directory — is not this
 * plugin's to delete.
 * @param home - the Harness data root.
 * @param skill - one entry of the live skill listing.
 * @returns the absolute directory, or `undefined` when it is not removable.
 */
function userSkillDirectory(home, skill) {
  if (typeof skill?.path !== 'string') return undefined
  const root = resolve(join(home, 'skills'))
  const directory = resolve(dirname(skill.path))
  // The listing points at `<dir>/SKILL.md`, so one level up is the skill itself
  // and two levels up must be the root.
  return dirname(directory) === root && directory !== root ? directory : undefined
}

/**
 * Download one catalog skill into the global skill directory
 * (`$DSH_HOME/skills/<name>`), which this Harness already watches, so no
 * restart is needed for the skill to appear.
 *
 * The skill is staged outside the skills root and published with a rename, so
 * half-written files are never visible to skill discovery. An existing
 * directory is replaced only when `overwrite` is set.
 * @param request - `source` (`owner/repo`), `skillId`, and `overwrite`.
 * @param options - test seams: `fetch`, `home`, `timeoutMs`.
 */
export async function installCatalog(request, options = {}) {
  const fetchImpl = options.fetch ?? fetch
  const home = options.home ?? dshHome()
  const source = catalogSource(request?.source)
  const skillId = typeof request?.skillId === 'string' && CATALOG_IDENTIFIER.test(request.skillId) ? request.skillId : undefined
  if (source === undefined || skillId === undefined) throw codedFailure('catalog-identity', '技能标识无效，请重新搜索后再试')
  const [owner, repo] = source.split('/')
  const url = `${CATALOG_ORIGIN}/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(skillId)}`
  const payload = await fetchCatalogJson(url, { fetchImpl, timeoutMs: options.timeoutMs ?? 60_000, maxBytes: CATALOG_PACKAGE_BYTES })
  const files = readCatalogFiles(payload)
  const document = files.find(file => file.path === 'SKILL.md')
  if (document === undefined) throw codedFailure('catalog-invalid-skill', '这个技能没有 SKILL.md，DSH 无法加载')
  const frontmatter = readSkillFrontmatter(document.contents)
  const name = frontmatter.name ?? ''
  if (!SKILL_NAME.test(name)) {
    const shown = name === '' ? '缺失' : name.slice(0, 60)
    throw codedFailure('catalog-invalid-name', `这个技能的 SKILL.md 里 name 不是 DSH 要求的 kebab-case（当前：${shown}），装上也加载不了`)
  }
  if (frontmatter.description === undefined) {
    throw codedFailure('catalog-invalid-skill', '这个技能的 SKILL.md 缺少 description，装上也加载不了')
  }

  const root = join(home, 'skills')
  const target = join(root, name)
  const stamp = `${process.pid.toString(36)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const staging = join(home, 'skill-tags', 'tmp', `install-${stamp}`)
  const retired = join(home, 'skill-tags', 'tmp', `previous-${stamp}`)
  const existed = await pathExists(target)
  if (existed && request?.overwrite !== true) {
    throw codedFailure('catalog-exists', `全局技能里已经有 ${name}，确认覆盖后再试一次`)
  }
  try {
    for (const file of files) {
      const path = join(staging, ...file.path.split('/'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, file.contents, 'utf8')
    }
    await mkdir(root, { recursive: true })
    if (existed) await rename(target, retired)
    try {
      await rename(staging, target)
    } catch (error) {
      // Put the previous copy back rather than leaving the name missing.
      if (existed) await rename(retired, target).catch(() => undefined)
      throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await rm(retired, { recursive: true, force: true }).catch(() => undefined)
  }
  return {
    name,
    path: target,
    files: files.length,
    updated: existed,
    source,
    skillId,
    ...(typeof payload.hash === 'string' ? { hash: payload.hash.slice(0, 128) } : {}),
  }
}

/**
 * Register the tag store, its HTTP bridge, and per-session enforcement.
 * @param ctx - plugin context on the Host.
 */
export function apply(ctx) {
  const stateFile = join(dshHome(), 'skill-tags', 'state.json')
  /** @type {ReturnType<typeof emptyGraph> | null} */
  let graph = null
  /** In-flight or settled state load, shared by every caller. */
  let loading = null
  /** Serializes writes so two saves cannot interleave. */
  let writing = Promise.resolve()
  /** sessionId → resolved group, so the synchronous tool guard can read it. */
  const groupValues = new Map()
  /** sessionId → in-flight group resolution. */
  const groupPromises = new Map()
  /** Guard disposers, keyed by agent, so plugin unload removes them. */
  const guardDisposers = new Map()
  /** The last ranking page that parsed, so leaving the tab does not refetch it. */
  let leaderboard = null

  async function load() {
    if (graph !== null) return graph
    if (loading !== null) return loading
    loading = (async () => {
      try {
        const text = await readFile(stateFile, 'utf8')
        graph = normalizeGraph(JSON.parse(text))
      } catch (error) {
        if (error?.code !== 'ENOENT') console.warn('[skill-tags] state file unreadable:', String(error))
        graph = emptyGraph()
      }
      // Conversations that froze under 0.0.1 have ids but no allow-set. Freeze
      // it now, or a later tag deletion would empty the ids and read as "all".
      if (backfillAllowSets(graph)) void persist()
      return graph
    })()
    return loading
  }

  function persist() {
    if (graph === null) return
    const snapshot = JSON.stringify(graph, null, 2)
    writing = writing
      .then(async () => {
        await mkdir(dirname(stateFile), { recursive: true })
        const temporary = `${stateFile}.${process.pid}.tmp`
        await writeFile(temporary, snapshot, 'utf8')
        await rename(temporary, stateFile)
      })
      .catch((error) => { console.warn('[skill-tags] state write failed:', String(error)) })
    return writing
  }

  /** Tag names for one id list, in registration order. */
  function tagNames(ids) {
    const wanted = new Set(ids)
    return graph.tags.filter(tag => wanted.has(tag.id)).map(tag => tag.name)
  }

  /** Model-facing allow set for one tag group; `null` means every skill is allowed. */
  function allowedNamesFor(tagIds) {
    if (tagIds.length === 0) return null
    const chosen = new Set(tagIds)
    const allowed = new Set()
    for (const [skill, ids] of Object.entries(graph.skillTags)) {
      if (ids.some(id => chosen.has(id))) allowed.add(skill)
    }
    return allowed
  }

  /**
   * Give every recorded snapshot an explicit allow-set. A conversation frozen
   * when one is missing (an upgrade from 0.0.1) is materialized here.
   * @param state - the loaded tag graph.
   * @returns whether anything was added.
   */
  function backfillAllowSets(state) {
    let added = false
    for (const [sessionId, ids] of Object.entries(state.sessionTags)) {
      if (Object.prototype.hasOwnProperty.call(state.sessionAllow, sessionId)) continue
      const allowed = allowedNamesFor(ids)
      state.sessionAllow[sessionId] = allowed === null ? null : [...allowed]
      added = true
    }
    return added
  }

  /** Refresh the readable tag names already resolved for live conversations. */
  function refreshGroupNames(tagId) {
    for (const [sessionId, value] of groupValues) {
      if (value.tagIds.includes(tagId)) groupValues.set(sessionId, { ...value, names: tagNames(value.tagIds) })
    }
  }

  /**
   * Resolve one conversation's skill group, snapshotting it from its Workspace
   * the first time the conversation is seen. The snapshot never changes
   * afterwards, so an old conversation cannot silently gain skills.
   * @param agent - the live agent whose session owns the snapshot.
   */
  function groupFor(agent) {
    const sessionId = String(agent.session.id)
    const existing = groupPromises.get(sessionId)
    if (existing !== undefined) return existing
    const promise = (async () => {
      const state = await load()
      let dirty = false
      let ids = state.sessionTags[sessionId]
      if (!Array.isArray(ids)) {
        const chosen = state.sessionChoices[sessionId]
        if (Array.isArray(chosen)) {
          ids = [...chosen]
        } else {
          ids = []
          let workspace
          // DSH 0.4: a Session belongs to the Workspace that accounts its id,
          // whatever directory it works in. Workspaces can also share a folder.
          try {
            if (typeof ctx.workspaceRegistry.resolveBySession === 'function') {
              workspace = ctx.workspaceRegistry.resolveBySession(sessionId)
            }
          } catch (error) {
            console.warn('[skill-tags] workspace membership lookup failed:', String(error))
          }
          // DSH 0.3 and drafts not yet accounted: fall back to the directory.
          try {
            if (workspace === undefined) {
              const cwd = ctx.workingDirectory.get(agent.session)
              workspace = cwd === undefined ? undefined : await ctx.workspaceRegistry.resolveByPath(cwd)
            }
            const workspaceId = workspace === undefined ? undefined : String(workspace.id)
            if (workspaceId !== undefined) ids = [...(state.workspaceTags[workspaceId] ?? [])]
          } catch (error) {
            console.warn('[skill-tags] workspace lookup failed:', String(error))
          }
        }
        state.sessionTags[sessionId] = [...ids]
        dirty = true
      }
      // Freeze the allow-set on first resolution. Recomputing it from `ids`
      // later would make a group that a tag deletion emptied look like "no
      // group" (= every skill), silently widening a started conversation.
      let allowed
      if (Object.prototype.hasOwnProperty.call(state.sessionAllow, sessionId)) {
        const frozen = state.sessionAllow[sessionId]
        allowed = frozen === null ? null : new Set(frozen)
      } else {
        allowed = allowedNamesFor(ids)
        state.sessionAllow[sessionId] = allowed === null ? null : [...allowed]
        dirty = true
      }
      if (dirty) void persist()
      const value = { tagIds: [...ids], names: tagNames(ids), allowed }
      groupValues.set(sessionId, value)
      return value
    })().catch((error) => {
      console.warn('[skill-tags] group resolution failed:', String(error))
      // Let the next step retry instead of memoizing "all skills" forever.
      groupPromises.delete(sessionId)
      const value = { tagIds: [], names: [], allowed: null }
      groupValues.set(sessionId, value)
      return value
    })
    groupPromises.set(sessionId, promise)
    return promise
  }

  // ---- per-session enforcement -------------------------------------------

  /**
   * Tool guard: a synchronous, order-independent refusal for a skill outside
   * the group. Idempotent, because a plugin reload must re-arm agents that
   * already existed (their previous guard died with the old plugin instance).
   */
  function installGuard(agent) {
    if (guardDisposers.has(agent)) return
    const sessionId = String(agent.session.id)
    // Deliberately no group warm-up here: a New Session may still pick its own
    // tag group, and the first pre-step resolves the group before any tool call.
    const disposer = agent.ctx.effect(() => agent.ctx.tools.guard((execution) => {
      if (execution.name !== 'skill') return undefined
      const value = groupValues.get(sessionId)
      if (value === undefined || value.allowed === null) return undefined
      const requested = execution.arguments !== null && typeof execution.arguments === 'object'
        ? execution.arguments.name
        : undefined
      if (typeof requested !== 'string' || value.allowed.has(requested)) return undefined
      const group = value.names.length === 0 ? '已固定的技能组' : value.names.join('、')
      return {
        reason: `skill \`${requested}\` 不在本对话的技能标签组（${group}）内，已拒绝加载。若这项任务确实需要它，请让用户在「技能」页把这个技能加入该标签，并在新对话中重试。`,
      }
    }), 'skill-tags: skill guard')
    guardDisposers.set(agent, disposer)
  }

  ctx.on('agent/created', ({ agent }) => installGuard(agent))

  // Re-arm conversations that were already running when this plugin instance
  // loaded (fresh install, or a reload while sessions are open).
  try {
    for (const agent of ctx.agents.list()) installGuard(agent)
  } catch (error) {
    console.warn('[skill-tags] guard re-arm failed:', String(error))
  }

  ctx.on('agent/disposed', ({ agent }) => {
    const disposer = guardDisposers.get(agent)
    if (disposer !== undefined) {
      guardDisposers.delete(agent)
      try { disposer() } catch { /* already disposed */ }
    }
    const sessionId = String(agent.session.id)
    groupValues.delete(sessionId)
    groupPromises.delete(sessionId)
  })

  ctx.effect(() => () => {
    for (const disposer of guardDisposers.values()) {
      try { disposer() } catch { /* already disposed */ }
    }
    guardDisposers.clear()
    groupValues.clear()
    groupPromises.clear()
  }, 'skill-tags: teardown')

  // Catalog filter: the durable session catalog belongs to the `skill` tool's
  // plugin; this listener runs after it, keeps the recorded entry list intact
  // (so its change detection stays stable) and rewrites only the text the model
  // reads, to the skills this conversation's group allows.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const resolved = await groupFor(agent)
    // A tag may be renamed after this conversation resolved its group; prefer
    // the live value so the catalog label quotes the current name.
    const group = groupValues.get(String(agent.session.id)) ?? resolved
    if (group.allowed === null) return decision
    let changed = false
    const nextMessages = decision.messages.map((message) => {
      const rewritten = filterCatalogMessage(message, group)
      if (rewritten === message) return message
      changed = true
      return rewritten
    })
    return changed ? { ...decision, messages: nextMessages } : decision
  }, { prepend: true })

  // ---- HTTP bridge ------------------------------------------------------

  /** Everything the browser half needs to render one page. */
  async function snapshot() {
    const state = await load()
    const home = dshHome()
    // A page that offers to delete a skill must know which ones this plugin is
    // allowed to touch, so the answer comes from the Host, not the page.
    const skills = (await listAllSkills(ctx)).map(skill => ({
      ...skill,
      removable: userSkillDirectory(home, skill) !== undefined,
    }))
    const sessionWorkspace = {}
    const started = {}
    try {
      const workspaces = ctx.workspaceRegistry.list()
      const bySession = new Map()
      const byPath = new Map()
      for (const workspace of workspaces) {
        const workspaceId = String(workspace.id)
        for (const sessionId of workspace.sessionIds ?? []) bySession.set(String(sessionId), workspaceId)
        const directory = workspaceDirectory(ctx, workspace)
        if (directory !== undefined) byPath.set(directory, workspaceId)
      }
      for (const agent of ctx.agents.list()) {
        const sessionId = String(agent.session.id)
        let workspaceId = bySession.get(sessionId)
        if (workspaceId === undefined) {
          let cwd
          try { cwd = ctx.workingDirectory.get(agent.session) } catch { cwd = undefined }
          workspaceId = cwd === undefined ? undefined : byPath.get(cwd)
        }
        if (workspaceId !== undefined) sessionWorkspace[sessionId] = workspaceId
        if (hasUserPrompt(agent.session)) started[sessionId] = true
      }
    } catch (error) {
      console.warn('[skill-tags] workspace mapping failed:', String(error))
    }
    return {
      tags: state.tags.map(tag => ({ ...tag })),
      skillTags: { ...state.skillTags },
      workspaceTags: { ...state.workspaceTags },
      sessionTags: { ...state.sessionTags },
      sessionChoices: { ...state.sessionChoices },
      sessionAllow: { ...state.sessionAllow },
      installs: { ...state.installs },
      sessionWorkspace,
      started,
      skills,
      complete: true,
      home,
    }
  }

  /** Validate an id list against the current tag table. */
  function validTagIds(input) {
    if (!Array.isArray(input)) throw codedFailure('tags-invalid', 'tags 必须是数组')
    const known = new Set(graph.tags.map(tag => tag.id))
    return [...new Set(input.filter(id => typeof id === 'string'))].filter(id => known.has(id))
  }

  /** Add the "already downloaded" mark to catalog rows, matched by identity. */
  async function markInstalled(skills) {
    const state = await load()
    const records = Object.values(state.installs)
    return skills.map((skill) => {
      const known = records.some(record => record.source === skill.source && record.skillId === skill.skillId)
      return known ? { ...skill, installed: true } : skill
    })
  }

  /**
   * The install ranking, reused for a few minutes: fetching it means reading a
   * rendered page, and switching tabs should not pay for that again. A failed
   * refresh keeps the previous ranking rather than blanking the page.
   * @param force - read again even when the cached copy is still fresh.
   */
  async function leaderboardValue(force) {
    if (!force && leaderboard !== null && Date.now() - leaderboard.at < LEADERBOARD_TTL_MS) return leaderboard
    try {
      const ranked = await leaderboardSkills({})
      leaderboard = { at: Date.now(), skills: await markInstalled(ranked.skills) }
    } catch (error) {
      if (leaderboard === null) throw error
      console.warn('[skill-tags] leaderboard refresh failed:', String(error))
    }
    return leaderboard
  }

  /**
   * Delete one skill from the user skill root. The directory is taken from the
   * live listing rather than from the caller, so only a skill this profile
   * really shows can be removed, and only from the one directory this plugin
   * owns (`~/.dsh/skills/<name>`).
   * @param name - the skill name as the listing reports it.
   */
  async function deleteUserSkill(name) {
    const home = dshHome()
    const listed = await listAllSkills(ctx)
    const skill = listed.find(candidate => candidate.name === name)
    if (skill === undefined) throw codedFailure('skill-missing', `找不到技能 ${name}，技能列表可能已经变化`)
    const directory = userSkillDirectory(home, skill)
    if (directory === undefined) {
      throw codedFailure('skill-protected', `只有装在 ${join(home, 'skills')} 里的技能能在这里删除；${name} 来自 ${skill.source}`)
    }
    // A symlinked skill directory is unlinked, not followed: `rm` never walks
    // through it, so the link target is untouched.
    await rm(directory, { recursive: true, force: true })
    return { name, path: directory }
  }

  async function handlePost(path, body) {
    const state = await load()
    /** Filled only by the install route, which reports what it wrote. */
    let installed
    /** Filled only by the delete route, which reports what it removed. */
    let removed
    switch (path) {
      case '/tags': {
        const input = body ?? {}
        if (input.op === 'create') {
          const label = validateTagLabel(state, input.name, undefined)
          state.tags.push({ id: newTagId(state), name: label, createdAt: new Date().toISOString() })
        } else if (input.op === 'rename') {
          // Renaming keeps the id, so every skill↔tag, workspace↔tag and
          // conversation assignment follows the new label automatically and no
          // group is lost.
          const id = typeof input.id === 'string' ? input.id : ''
          const tag = state.tags.find(candidate => candidate.id === id)
          if (tag === undefined) throw codedFailure('tag-missing', '标签不存在，可能已被删除')
          tag.name = validateTagLabel(state, input.name, id)
          // Live conversations keep their resolved group; refresh its readable
          // names so a refusal message never quotes the old label.
          refreshGroupNames(id)
        } else if (input.op === 'delete') {
          const id = typeof input.id === 'string' ? input.id : ''
          if (!state.tags.some(tag => tag.id === id)) throw codedFailure('tag-missing', '标签不存在，可能已被删除')
          state.tags = state.tags.filter(tag => tag.id !== id)
          for (const table of [state.skillTags, state.workspaceTags]) {
            for (const [key, ids] of Object.entries(table)) {
              const kept = ids.filter(candidate => candidate !== id)
              if (kept.length === 0) delete table[key]
              else table[key] = kept
            }
          }
          // Session snapshots stay recorded even when they become empty, and
          // the frozen allow-set in `sessionAllow` is deliberately left alone:
          // a started conversation keeps exactly the skills it started with,
          // while the deleted tag's name drops out of its displayed group.
          for (const [key, ids] of Object.entries(state.sessionTags)) {
            state.sessionTags[key] = ids.filter(candidate => candidate !== id)
          }
          for (const [key, ids] of Object.entries(state.sessionChoices)) {
            const kept = ids.filter(candidate => candidate !== id)
            if (kept.length === 0) delete state.sessionChoices[key]
            else state.sessionChoices[key] = kept
          }
          refreshGroupNames(id)
        } else if (input.op === 'move') {
          // Display order only: assignments are by id, so reordering never
          // changes which skills a group resolves to. `before` names the tag to
          // place this one in front of; an empty/absent/missing target moves it
          // to the end, which also keeps a stale page from failing outright.
          const id = typeof input.id === 'string' ? input.id : ''
          const tag = state.tags.find(candidate => candidate.id === id)
          if (tag === undefined) throw codedFailure('tag-missing', '标签不存在，可能已被删除')
          const before = typeof input.before === 'string' ? input.before : ''
          if (before === id) break
          const rest = state.tags.filter(candidate => candidate.id !== id)
          const index = before === '' ? -1 : rest.findIndex(candidate => candidate.id === before)
          if (index < 0) rest.push(tag)
          else rest.splice(index, 0, tag)
          state.tags = rest
        } else {
          throw codedFailure('tag-unknown-op', '未知的标签操作')
        }
        break
      }
      case '/skill-tags': {
        const skill = typeof body?.skill === 'string' ? body.skill : ''
        if (skill === '') throw new Error('缺少技能名')
        const ids = validTagIds(body?.tags)
        if (ids.length === 0) delete state.skillTags[skill]
        else state.skillTags[skill] = ids
        break
      }
      case '/session-choice': {
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Error('缺少对话')
        let agent
        try { agent = ctx.agents.get(sessionId) } catch { agent = undefined }
        if (agent !== undefined && hasUserPrompt(agent.session)) {
          throw new Error('这个对话已经开始，技能组已固定；请在新对话里选择')
        }
        const ids = validTagIds(body?.tags)
        if (ids.length === 0) delete state.sessionChoices[sessionId]
        else state.sessionChoices[sessionId] = ids
        // The pre-start snapshot is provisional: drop it so the next pre-step
        // resolves from the fresh choice.
        delete state.sessionTags[sessionId]
        delete state.sessionAllow[sessionId]
        groupPromises.delete(sessionId)
        groupValues.delete(sessionId)
        break
      }
      case '/workspace-tags': {
        const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : ''
        if (workspaceId === '') throw new Error('缺少工作区')
        const ids = validTagIds(body?.tags)
        if (ids.length === 0) delete state.workspaceTags[workspaceId]
        else state.workspaceTags[workspaceId] = ids
        break
      }
      case '/catalog/install': {
        // Downloading writes outside the profile's own file, so the identity is
        // validated again here: only a fixed skills.sh path can be reached.
        const result = await installCatalog({
          source: body?.source,
          skillId: body?.skillId,
          overwrite: body?.overwrite === true,
        })
        state.installs[result.name] = {
          source: result.source,
          skillId: result.skillId,
          installedAt: new Date().toISOString(),
          ...(result.hash === undefined ? {} : { hash: result.hash }),
        }
        installed = result
        break
      }
      case '/skills/delete': {
        const name = typeof body?.name === 'string' ? body.name : ''
        if (!SKILL_NAME.test(name)) throw codedFailure('skill-missing', '技能名无效')
        removed = await deleteUserSkill(name)
        // The skill is gone from disk, so its provenance and any tag assignment
        // it still has would only be dangling references.
        delete state.installs[name]
        delete state.skillTags[name]
        break
      }
      default:
        throw Object.assign(new Error('未知接口'), { status: 404 })
    }
    await persist()
    const value = await snapshot()
    if (removed !== undefined) {
      // Skill discovery may still hold the entry for a moment: the page just saw
      // it removed, so report the catalog without it rather than reappearing.
      value.skills = value.skills.filter(skill => skill.name !== removed.name)
    }
    return {
      ...value,
      ...(installed === undefined ? {} : { install: installed }),
      ...(removed === undefined ? {} : { deleted: removed }),
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    // Anonymous at the framework level, because `connection.admit` below is the
    // full admission: source policy plus credential verification, exactly what
    // the host's own `/api` channel gets from `webserver/authorize`. Asking for
    // the framework's `required` as well would turn the directory's disclosure
    // (registers a webServer route without host route admission) into a wrong
    // claim, and a second credential check would be a parallel one that drifts.
    auth: 'anonymous',
    handler: async (request, response) => {
      const refused = admitViaConnection(ctx, request)
      if (refused !== undefined) {
        writeJson(response, refused.status, { ok: false, error: refused.reason })
        return
      }
      if (!isLocalRequest(request)) {
        writeJson(response, 403, { ok: false, error: '只接受本机同源请求' })
        return
      }
      let url
      try {
        url = new URL(request.url ?? '/', 'http://localhost')
      } catch {
        writeJson(response, 400, { ok: false, error: '请求地址无法解析' })
        return
      }
      const path = url.pathname.slice(API_PREFIX.length) || '/'
      try {
        if (request.method === 'GET' && (path === '/state' || path === '/')) {
          writeJson(response, 200, { ok: true, value: await snapshot() })
          return
        }
        if (request.method === 'GET' && path === '/catalog') {
          const found = await searchCatalog(url.searchParams.get('q') ?? '')
          // Mark what this profile already downloaded, matched by both halves of
          // the identity rather than by the displayed name (the directory takes
          // its name from SKILL.md, which the catalog's label may spell
          // differently), so two repositories' `pdf` are never confused either.
          writeJson(response, 200, { ok: true, value: { query: found.query, skills: await markInstalled(found.skills) } })
          return
        }
        if (request.method === 'GET' && path === '/leaderboard') {
          // The whole ranking is handed over once; the page splits it into pages
          // itself, so paging never costs another read of the catalog page.
          const value = await leaderboardValue(url.searchParams.get('refresh') === '1')
          writeJson(response, 200, {
            ok: true,
            value: { skills: value.skills, total: value.skills.length, fetchedAt: new Date(value.at).toISOString() },
          })
          return
        }
        if (request.method === 'POST') {
          const body = await readJsonBody(request)
          writeJson(response, 200, { ok: true, value: await handlePost(path, body) })
          return
        }
        writeJson(response, 405, { ok: false, error: `不支持的方法 ${request.method}` })
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 400
        writeJson(response, status, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...(typeof error?.code === 'string' ? { code: error.code } : {}),
        })
      }
    },
  }), 'skill-tags: bridge route')
}

/**
 * Whether a conversation has taken a real user prompt yet. Until it has, its
 * skill group is still a pre-start choice and may be changed.
 * @param session - live session (or undefined).
 */
function hasUserPrompt(session) {
  if (session === undefined || session === null) return false
  const length = session.seq
  if (typeof length !== 'number' || length <= 0) return false
  for (let index = length - 1; index >= 0; index -= 1) {
    let event
    try {
      event = session.eventAt(index)
    } catch {
      return false
    }
    if (event === undefined || event === null) continue
    if (event.type !== 'user/message') continue
    if (event.data?.source?.kind === 'user') return true
  }
  return false
}

/**
 * Every skill this profile can offer: the context-global layer plus one view per
 * live agent scope, deduplicated by name. A management page must not depend on
 * which layer happens to answer a scope-less read.
 * @param ctx - plugin context.
 */
async function listAllSkills(ctx) {
  const byName = new Map()
  const collect = (listed) => {
    for (const skill of listed) {
      if (byName.has(skill.name)) continue
      byName.set(skill.name, {
        name: skill.name,
        description: skill.description,
        source: skill.source,
        path: skill.path,
        modelInvocable: skill.invocation.modelInvocable,
        userInvocable: skill.invocation.userInvocable,
      })
    }
  }
  try {
    collect(await ctx.skills.list({}))
  } catch (error) {
    console.warn('[skill-tags] global skill listing failed:', String(error))
  }
  let agents = []
  try {
    agents = ctx.agents.list()
  } catch (error) {
    console.warn('[skill-tags] agent listing failed:', String(error))
  }
  const seen = new Set()
  for (const agent of agents) {
    if (seen.has(agent)) continue
    seen.add(agent)
    try {
      collect(await ctx.skills.list({ scope: agent }))
    } catch (error) {
      console.warn('[skill-tags] scoped skill listing failed:', String(error))
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Rewrite one durable skill catalog message to the conversation's group.
 * The recorded entry list is preserved verbatim so the catalog owner's digest
 * is unchanged and it never republishes; only the rendered text is filtered.
 * @param message - one message entering the step.
 * @param group - the resolved group.
 * @returns the original message when it is not a catalog, or a filtered copy.
 */
function filterCatalogMessage(message, group) {
  const source = message.source
  if (source === null || typeof source !== 'object' || source.kind !== 'skill-catalog') return message
  if (!Array.isArray(source.entries)) return message
  const kept = source.entries.filter(entry => group.allowed.has(entry.name))
  if (kept.length === source.entries.length) return message
  const groupLabel = group.names.length === 0 ? '已固定的技能组' : group.names.join('、')
  const text = [
    '<system-reminder>',
    `本对话的技能标签组是「${groupLabel}」，可用技能如下：`,
    '',
    '<available_skills>',
    ...kept.map(entry => `- \`${entry.name}\`: ${entry.description}`),
    '</available_skills>',
    '',
    kept.length === 0
      ? '本对话当前没有可用技能。不要调用 `skill` 工具，也不要猜测其他技能的内容。'
      : "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
    '其他技能属于别的标签组，本对话没有加载它们。若任务确实需要，请告诉用户去「技能」页调整标签组，并在新对话中重试。',
    'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    '</system-reminder>',
  ].join('\n')
  return { ...message, content: [{ type: 'text', text }] }
}
