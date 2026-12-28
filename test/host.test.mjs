/**
 * Host-half tests for the tag store and its HTTP bridge.
 *
 * The plugin is applied to a minimal fake Cordis context so the real `apply`,
 * the real validation, and the real state file are exercised without a running
 * Harness. Every test gets its own `$DSH_HOME`, so nothing touches the profile.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { apply, installCatalog, leaderboardSkills, searchCatalog } from '../index.js'

const ORIGINAL_HOME = process.env.DSH_HOME

/** Apply the plugin to a throwaway profile and expose its bridge as `call`. */
async function createHarness(t, reuseHome, liveAgents = [], initialSkills = [], connection, runtime = {}) {
  const home = reuseHome ?? await mkdtemp(join(tmpdir(), 'skill-tags-test-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (ORIGINAL_HOME === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = ORIGINAL_HOME
    if (reuseHome === undefined) await rm(home, { recursive: true, force: true })
  })

  let handler
  const handlers = {}
  /** What `ctx.skills.list` answers; a test may replace it mid-flight. */
  let skills = initialSkills
  let route
  const ctx = {
    on(name, callback) { (handlers[name] ??= []).push(callback) },
    get(name) { return name === 'connection' ? connection : undefined },
    effect(callback) {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    webServer: {
      register(options) {
        route = options
        handler = options.handler
        return () => {}
      },
    },
    skills: { list: async () => skills },
    agents: { list: () => liveAgents, get: () => { throw new Error('no live agent') } },
    workingDirectory: { get: runtime.workingDirectory ?? (() => undefined) },
    workspaceRegistry: runtime.workspaceRegistry ?? { list: () => [], resolveByPath: async () => undefined },
  }
  apply(ctx)
  assert.equal(typeof handler, 'function', 'the bridge route must be registered')
  assert.equal(route.auth, 'anonymous', 'admission is delegated to connection.admit, so the framework auth must not double-check')

  const call = async (method, path, body, headers = {}, remoteAddress = '127.0.0.1') => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const request = {
      method,
      url: `/api/dsh-skill-tags${path}`,
      headers: { host: '127.0.0.1:52402', ...headers },
      socket: { remoteAddress },
      async *[Symbol.asyncIterator]() { yield* chunks },
    }
    let status = 0
    let text = ''
    const response = {
      writeHead(value) { status = value },
      end(value) { text = String(value) },
    }
    await handler(request, response)
    return { status, body: JSON.parse(text) }
  }

  return {
    home,
    call,
    route,
    handlers,
    setSkills(next) { skills = next },
    stateFile: join(home, 'skill-tags', 'state.json'),
  }
}

/**
 * Swap the catalog transport for a fake: the plugin must only ever fetch fixed
 * skills.sh URLs, so the fake also records what it was asked for.
 */
function stubCatalog(t, respond) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    calls.push({ url: target, init })
    return respond(target, init)
  }
  const restore = () => { globalThis.fetch = original }
  t.after(restore)
  return { calls, restore }
}

/** A JSON response body with a content length header, like a real fetch. */
function jsonResponse(value, status = 200) {
  const body = JSON.stringify(value)
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
  })
}

/** The minimal skills.sh package for `name`. */
function skillPackage(name, extra = []) {
  return {
    files: [
      { path: 'SKILL.md', contents: `---\nname: ${name}\ndescription: A skill called ${name}.\n---\n\n# ${name}\n` },
      { path: 'reference/notes.md', contents: 'notes' },
      ...extra,
    ],
    hash: 'abc123',
  }
}

/** Create one tag and return its id. */
async function createTag(call, name) {
  const reply = await call('POST', '/tags', { op: 'create', name })
  assert.equal(reply.status, 200, reply.body.error)
  return reply.body.value.tags.find(tag => tag.name === name).id
}

test('rename keeps every assignment and is validated', async (t) => {
  const { call, stateFile } = await createHarness(t)
  const id = await createTag(call, '前端')
  const other = await createTag(call, 'Backend')
  await call('POST', '/skill-tags', { skill: 'review', tags: [id] })
  await call('POST', '/workspace-tags', { workspaceId: 'ws-1', tags: [id] })

  const reply = await call('POST', '/tags', { op: 'rename', id, name: '  Frontend  ' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.equal(reply.body.value.tags.find(tag => tag.id === id).name, 'Frontend')
  assert.deepEqual(reply.body.value.skillTags.review, [id], 'skill grouping survives a rename')
  assert.deepEqual(reply.body.value.workspaceTags['ws-1'], [id], 'workspace grouping survives a rename')

  const stored = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(stored.tags.find(tag => tag.id === id).name, 'Frontend', 'the rename is persisted')

  const duplicate = await call('POST', '/tags', { op: 'rename', id, name: 'backend' })
  assert.equal(duplicate.status, 400)
  assert.equal(duplicate.body.code, 'tag-taken', 'the page localizes by this code')
  assert.match(duplicate.body.error, /同名标签/)

  // A tag may change the case of its own name; only another tag's label collides.
  const ownCase = await call('POST', '/tags', { op: 'rename', id: other, name: 'BACKEND' })
  assert.equal(ownCase.status, 200, ownCase.body.error)
  assert.equal(ownCase.body.value.tags.find(tag => tag.id === other).name, 'BACKEND')

  const empty = await call('POST', '/tags', { op: 'rename', id, name: '   ' })
  assert.equal(empty.status, 400)
  assert.match(empty.body.error, /不能为空/)

  const missing = await call('POST', '/tags', { op: 'rename', id: 'tag_nope', name: 'x' })
  assert.equal(missing.status, 400)
  assert.match(missing.body.error, /不存在/)

  const tooLong = await call('POST', '/tags', { op: 'rename', id, name: 'a'.repeat(61) })
  assert.equal(tooLong.status, 400)
  assert.match(tooLong.body.error, /最多 60/)

  const unchanged = await call('GET', '/state')
  assert.equal(unchanged.body.value.tags.find(tag => tag.id === id).name, 'Frontend', 'a rejected rename must not change the name')
})

test('tag labels are unique ignoring case', async (t) => {
  const { call } = await createHarness(t)
  await createTag(call, 'Skills')
  const duplicate = await call('POST', '/tags', { op: 'create', name: 'skills' })
  assert.equal(duplicate.status, 400)
  assert.match(duplicate.body.error, /同名标签/)

  // NFC-equal spellings must collide too, or the page shows two identical tags.
  await createTag(call, 'é')
  const composed = await call('POST', '/tags', { op: 'create', name: 'e\u0301' })
  assert.equal(composed.status, 400)
  assert.equal(composed.body.code, 'tag-taken')
})

test('create rejects empty, invisible, and over-long names', async (t) => {
  const { call } = await createHarness(t)
  const empty = await call('POST', '/tags', { op: 'create', name: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'tag-empty')

  const invisible = await call('POST', '/tags', { op: 'create', name: '\u200b\u200d' })
  assert.equal(invisible.status, 400)
  assert.equal(invisible.body.code, 'tag-empty')

  const long = await call('POST', '/tags', { op: 'create', name: 'a'.repeat(61) })
  assert.equal(long.status, 400)
  assert.equal(long.body.code, 'tag-too-long')

  // Length is counted in characters, not UTF-16 units: 60 emoji are 60 chars.
  const emoji = await call('POST', '/tags', { op: 'create', name: '😀'.repeat(60) })
  assert.equal(emoji.status, 200, emoji.body.error)
  const emojiLong = await call('POST', '/tags', { op: 'create', name: '😀'.repeat(61) })
  assert.equal(emojiLong.status, 400)
  assert.equal(emojiLong.body.code, 'tag-too-long')
})

test('move reorders tags and persists the order', async (t) => {
  const { call, stateFile } = await createHarness(t)
  const a = await createTag(call, 'A')
  const b = await createTag(call, 'B')
  const c = await createTag(call, 'C')

  let reply = await call('POST', '/tags', { op: 'move', id: c, before: a })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.name), ['C', 'A', 'B'])

  reply = await call('POST', '/tags', { op: 'move', id: a, before: '' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.name), ['C', 'B', 'A'], 'an empty target moves a tag to the end')

  reply = await call('POST', '/tags', { op: 'move', id: c, before: a })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.name), ['B', 'C', 'A'])

  const stored = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.deepEqual(stored.tags.map(tag => tag.id), [b, c, a], 'order is persisted by id')

  // A stale page may name a target that no longer exists; that moves to the end
  // instead of failing the whole drag.
  reply = await call('POST', '/tags', { op: 'move', id: b, before: 'tag_gone' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.name), ['C', 'A', 'B'])

  // Dropping a tag before itself is a no-op.
  reply = await call('POST', '/tags', { op: 'move', id: c, before: c })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.name), ['C', 'A', 'B'])

  const missing = await call('POST', '/tags', { op: 'move', id: 'tag_nope', before: a })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'tag-missing')
  assert.match(missing.body.error, /不存在/)
})

test('delete removes the tag from every assignment table', async (t) => {
  const { call } = await createHarness(t)
  const a = await createTag(call, 'A')
  const b = await createTag(call, 'B')
  await call('POST', '/skill-tags', { skill: 'review', tags: [a, b] })
  await call('POST', '/workspace-tags', { workspaceId: 'ws-1', tags: [a, b] })
  await call('POST', '/session-choice', { sessionId: 'session-1', tags: [a, b] })

  const missing = await call('POST', '/tags', { op: 'delete', id: 'tag_gone' })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'tag-missing')

  const reply = await call('POST', '/tags', { op: 'delete', id: a })
  assert.equal(reply.status, 200, reply.body.error)
  assert.deepEqual(reply.body.value.tags.map(tag => tag.id), [b])
  assert.deepEqual(reply.body.value.skillTags.review, [b])
  assert.deepEqual(reply.body.value.workspaceTags['ws-1'], [b])
  assert.deepEqual(reply.body.value.sessionChoices['session-1'], [b])
})

test('deleting a tag cannot widen a started conversation', async (t) => {
  const { call, home, stateFile } = await createHarness(t)
  await mkdir(join(home, 'skill-tags'), { recursive: true })
  await writeFile(stateFile, JSON.stringify({
    version: 1,
    tags: [{ id: 'tag_a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
    skillTags: { review: ['tag_a'] },
    workspaceTags: { 'ws-1': ['tag_a'] },
    sessionTags: { 'session-1': ['tag_a'] },
    sessionChoices: {},
    sessionAllow: { 'session-1': ['review'] },
  }), 'utf8')

  const reply = await call('POST', '/tags', { op: 'delete', id: 'tag_a' })
  assert.equal(reply.status, 200, reply.body.error)

  const stored = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.deepEqual(stored.sessionTags['session-1'], [], 'the snapshot stays recorded, now empty')
  assert.deepEqual(stored.sessionAllow['session-1'], ['review'], 'the frozen allow-set survives the delete')
  assert.deepEqual(stored.sessionChoices, {}, 'pre-start choices lose the tag')
  assert.deepEqual(stored.workspaceTags, {}, 'workspaces lose the tag')
})

test('an older or hand-edited state file is normalized before use', async (t) => {
  const { call, home, stateFile } = await createHarness(t)
  await mkdir(join(home, 'skill-tags'), { recursive: true })
  await writeFile(stateFile, JSON.stringify({
    version: 1,
    tags: [
      { id: 'tag_a', name: '  Legacy  ', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'tag_a', name: 'Duplicate id', createdAt: 'x' },
      { id: 'tag_c', name: 'legacy', createdAt: 'x' },
      { id: 'tag_b', name: '', createdAt: 'x' },
      { id: 7, name: 'bad' },
    ],
    skillTags: { review: ['tag_a', 'tag_a', 'ghost', 3] },
    workspaceTags: null,
    sessionTags: {},
    sessionChoices: {},
    sessionAllow: { 'session-all': null, 'session-bad': 'nope' },
    extra: 'ignored',
  }), 'utf8')

  const state = await call('GET', '/state')
  assert.equal(state.status, 200)
  assert.deepEqual(state.body.value.tags.map(tag => tag.name), ['Legacy'])
  // Normalization deduplicates and drops non-strings; resolving unknown ids is
  // the read path's job, so a stale id in an old file is harmless here.
  assert.deepEqual(state.body.value.skillTags.review, ['tag_a', 'ghost'])

  const stored = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(stored.sessionAllow['session-all'], null, 'the original file is only normalized in memory')

  const reply = await call('POST', '/tags', { op: 'rename', id: 'tag_a', name: 'Legacy 2' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.equal(reply.body.value.tags[0].name, 'Legacy 2')

  const persisted = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(persisted.sessionAllow['session-all'], null, 'an explicit "all skills" stays meaningful')
  assert.equal('session-bad' in persisted.sessionAllow, false, 'a malformed entry is dropped on the next write')
})

test('a frozen group stays frozen through a delete and a restart', async (t) => {
  const first = await createHarness(t)
  await mkdir(join(first.home, 'skill-tags'), { recursive: true })
  await writeFile(first.stateFile, JSON.stringify({
    version: 1,
    tags: [{ id: 'tag_a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
    skillTags: { review: ['tag_a'], test: [] },
    workspaceTags: {},
    sessionTags: { 'session-1': ['tag_a'] },
    sessionChoices: {},
  }), 'utf8')

  const agent = { session: { id: 'session-1', seq: 0, eventAt: () => undefined } }
  const catalog = {
    source: {
      kind: 'skill-catalog',
      entries: [{ name: 'review', description: 'r' }, { name: 'test', description: 't' }],
    },
    content: [{ type: 'text', text: 'catalog' }],
  }
  const next = async () => ({ kind: 'continue', messages: [catalog] })
  const runStep = async (harness) => {
    const handler = harness.handlers['agent/pre-step']?.[0]
    assert.equal(typeof handler, 'function', 'the catalog filter is registered')
    return handler({ agent }, next)
  }

  // 1) First step freezes the allow-set to the tag's skills.
  const started = await runStep(first)
  const startedText = started.messages[0].content[0].text
  assert.match(startedText, /`review`/)
  assert.doesNotMatch(startedText, /`test`/)
  // The allow-set is persisted on resolution; wait out the serialized write.
  const firstState = async () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const parsed = JSON.parse(await readFile(first.stateFile, 'utf8'))
      if (parsed.sessionAllow !== undefined) return parsed
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('sessionAllow was never persisted')
  }
  const frozen = await firstState()
  assert.deepEqual(frozen.sessionAllow['session-1'], ['review'])

  // 2) Delete the tag and restart the Host: the conversation must not widen.
  const deleted = await first.call('POST', '/tags', { op: 'delete', id: 'tag_a' })
  assert.equal(deleted.status, 200, deleted.body.error)

  // The live conversation's displayed label no longer names the deleted tag.
  const liveAfter = await runStep(first)
  assert.match(liveAfter.messages[0].content[0].text, /已固定的技能组/)

  const restarted = await createHarness(t, first.home)
  const after = await runStep(restarted)
  const afterText = after.messages[0].content[0].text
  assert.match(afterText, /`review`/, 'the frozen skill is still allowed')
  assert.doesNotMatch(afterText, /`test`/, 'deleting the tag does not widen the group to all skills')
})

test('a conversation frozen under 0.0.1 gets an explicit allow-set on load', async (t) => {
  const harness = await createHarness(t)
  await mkdir(join(harness.home, 'skill-tags'), { recursive: true })
  await writeFile(harness.stateFile, JSON.stringify({
    version: 1,
    tags: [{ id: 'tag_a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
    skillTags: { review: ['tag_a'], test: [] },
    workspaceTags: {},
    sessionTags: { 'session-1': ['tag_a'] },
    sessionChoices: {},
  }), 'utf8')

  const state = await harness.call('GET', '/state')
  assert.equal(state.status, 200, state.body.error)
  assert.deepEqual(state.body.value.sessionAllow['session-1'], ['review'], '0.0.1 snapshots are materialized on load')

  // A delete after the backfill can no longer widen that conversation.
  const deleted = await harness.call('POST', '/tags', { op: 'delete', id: 'tag_a' })
  assert.equal(deleted.status, 200, deleted.body.error)
  assert.deepEqual(deleted.body.value.sessionAllow['session-1'], ['review'])
})

test('the bridge refuses cross-origin and non-loopback callers', async (t) => {
  const { call } = await createHarness(t)
  const crossSite = await call('POST', '/tags', { op: 'create', name: 'x' }, { origin: 'http://evil.test' })
  assert.equal(crossSite.status, 403)

  const foreign = await call('GET', '/state', undefined, { 'sec-fetch-site': 'cross-site' })
  assert.equal(foreign.status, 403)

  const remote = await call('GET', '/state', undefined, {}, '::ffff:10.1.2.3')
  assert.equal(remote.status, 403, 'a non-loopback peer is refused even with clean headers')

  // DNS rebinding: the page is same-origin with its own hostname, and that name
  // resolves to 127.0.0.1, so only the Host header reveals the attack.
  const rebound = await call('POST', '/tags', { op: 'create', name: 'x' }, {
    host: 'evil.test:52402',
    origin: 'http://evil.test:52402',
  })
  assert.equal(rebound.status, 403, 'a non-loopback Host header is refused')

  const localhost = await call('GET', '/state', undefined, { host: 'localhost:52402' })
  assert.equal(localhost.status, 200, 'plain localhost still works')
})

test('the bridge defers to connection.admit for host route admission', async (t) => {
  const seen = []
  const connection = {
    admit(request) {
      seen.push(request)
      // A foreign Host is exactly what the host source policy refuses.
      return request.headers.host === 'evil.test:52402' ? { rejection: 403 } : { peer: { id: 'peer-1' } }
    },
  }
  const { call } = await createHarness(t, undefined, [], [], connection)

  const denied = await call('GET', '/state', undefined, { host: 'evil.test:52402' })
  assert.equal(denied.status, 403, 'the presence of connection.admit alone is not an admission')
  assert.match(denied.body.error, /受信|来源/)

  const allowed = await call('GET', '/state')
  assert.equal(allowed.status, 200, allowed.body.error)
  assert.equal(seen.length, 2, 'every bridge request asks the host, admitted or refused')
  assert.equal(typeof seen[0].headers.host, 'string', 'the host gets the raw request facts')
})

test('a re-authentication refusal maps to its own status and reason', async (t) => {
  const connection = { admit: () => ({ rejection: 401 }) }
  const { call } = await createHarness(t, undefined, [], [], connection)
  const refused = await call('GET', '/state')
  assert.equal(refused.status, 401)
  assert.match(refused.body.error, /身份/)
})

test('the host is handed connection facts, not the raw node request', async (t) => {
  // The shipped `connection.admit` spreads what it receives into
  // `ConnectionTrustRequest` facts. A node `IncomingMessage` carries its body
  // getter on the prototype, so spreading it throws: passing the raw request
  // would make every call from the page fail. Assert the shape the host
  // documents instead, on a request whose own body getter would throw.
  let seen
  const connection = { admit: (facts) => { seen = facts; return { peer: { id: 'peer-1' } } } }
  const { call } = await createHarness(t, undefined, [], [], connection)
  const ok = await call('GET', '/state')
  assert.equal(ok.status, 200, ok.body.error)
  assert.equal(typeof seen, 'object')
  // `{...request}` is exactly what `admit` does internally; it must not throw.
  assert.doesNotThrow(() => ({ ...seen }), 'the host must receive spreadable facts')
  assert.equal(seen.headers.host, '127.0.0.1:52402')
  assert.equal(seen.method, 'GET')
  assert.equal(seen.transport, 'http')
  assert.ok(seen.socket !== undefined, 'the source policy reads the socket')
  // The webserver hands the handler a `URL`; the source policy only normalizes it.
  assert.doesNotThrow(() => new URL(String(seen.url), 'http://x'))
})

test('a throwing host admission falls back to the bridge’s own source checks', async (t) => {
  // A host whose admission API throws must not turn the page into 400s: the
  // bridge keeps working, and its own loopback check still refuses outsiders.
  const connection = { admit: () => { throw new TypeError('Illegal invocation') } }
  const { call } = await createHarness(t, undefined, [], [], connection)
  const ok = await call('GET', '/state')
  assert.equal(ok.status, 200, ok.body.error)
  const remote = await call('GET', '/state', undefined, {}, '10.0.0.7')
  assert.equal(remote.status, 403)
})

test('without a connection service the bridge keeps its own source checks', async (t) => {
  const { call } = await createHarness(t)
  const ok = await call('GET', '/state')
  assert.equal(ok.status, 200, ok.body.error)
  const crossSite = await call('GET', '/state', undefined, { 'sec-fetch-site': 'cross-site' })
  assert.equal(crossSite.status, 403)
})

test('a reload re-arms the skill guard for running conversations', async (t) => {
  const guards = []
  const agent = {
    session: { id: 'session-1', seq: 0, eventAt: () => undefined },
    ctx: {
      effect(callback) {
        const disposer = callback()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      tools: {
        guard(callback) {
          guards.push(callback)
          return () => {}
        },
      },
    },
  }
  const harness = await createHarness(t, undefined, [agent])
  assert.equal(guards.length, 1, 'an agent that already existed gets a guard when the plugin loads')

  await mkdir(join(harness.home, 'skill-tags'), { recursive: true })
  await writeFile(harness.stateFile, JSON.stringify({
    version: 1,
    tags: [{ id: 'tag_a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
    skillTags: { review: ['tag_a'], test: [] },
    workspaceTags: {},
    sessionTags: { 'session-1': ['tag_a'] },
    sessionChoices: {},
    sessionAllow: { 'session-1': ['review'] },
  }), 'utf8')

  const catalog = { source: { kind: 'skill-catalog', entries: [{ name: 'review', description: 'r' }] }, content: [] }
  const handler = harness.handlers['agent/pre-step']?.[0]
  await handler({ agent }, async () => ({ kind: 'continue', messages: [catalog] }))

  const refusal = guards[0]({ name: 'skill', arguments: { name: 'test' } })
  assert.match(refusal.reason, /不在本对话的技能标签组/)
  assert.equal(guards[0]({ name: 'skill', arguments: { name: 'review' } }), undefined, 'an allowed skill passes')
  assert.equal(guards[0]({ name: 'bash', arguments: {} }), undefined, 'other tools are untouched')
})

test('a conversation is mapped to its workspace on DSH 0.4', async (t) => {
  const agent = { session: { id: 'session-1', seq: 0, eventAt: () => undefined } }
  const draft = { session: { id: 'session-2', seq: 0, eventAt: () => undefined } }
  // DSH 0.4 removed `Workspace.path`: a workspace owns an environment, and a
  // session belongs to the workspace that accounts its id, whatever directory
  // it works in. Both routes must still end at the same workspace id.
  const workspace = {
    id: 'ws-1',
    title: 'Project',
    defaultEnvironmentId: 'env-1',
    sessionIds: ['session-1'],
  }
  const harness = await createHarness(t, undefined, [agent, draft], [], undefined, {
    workingDirectory: session => (session.id === 'session-1' ? '/work/secondary' : '/work/main'),
    workspaceRegistry: {
      list: () => [workspace],
      environments: { mainDirectory: id => (id === 'env-1' ? '/work/main' : undefined) },
      resolveByPath: async () => workspace,
    },
  })
  const state = await harness.call('GET', '/state')
  assert.equal(state.status, 200, state.body.error)
  assert.equal(state.body.value.sessionWorkspace['session-1'], 'ws-1', 'the accounted session follows its membership')
  assert.equal(state.body.value.sessionWorkspace['session-2'], 'ws-1', 'a draft falls back to the default environment directory')
})

test('a workspace tag applies through the session account on DSH 0.4', async (t) => {
  const agent = { session: { id: 'session-1', seq: 0, eventAt: () => undefined } }
  const workspace = {
    id: 'ws-1',
    title: 'Project',
    defaultEnvironmentId: 'env-1',
    sessionIds: ['session-1'],
  }
  const harness = await createHarness(t, undefined, [agent], [], undefined, {
    workingDirectory: () => '/work/secondary',
    workspaceRegistry: {
      list: () => [workspace],
      environments: { mainDirectory: () => '/work/main' },
      resolveBySession: sessionId => (sessionId === 'session-1' ? workspace : undefined),
      resolveByPath: async () => undefined,
    },
  })
  await mkdir(join(harness.home, 'skill-tags'), { recursive: true })
  await writeFile(harness.stateFile, JSON.stringify({
    version: 1,
    tags: [{ id: 'tag_a', name: 'A', createdAt: '2026-01-01T00:00:00.000Z' }],
    skillTags: { review: ['tag_a'], test: [] },
    workspaceTags: { 'ws-1': ['tag_a'] },
    sessionTags: {},
    sessionChoices: {},
  }), 'utf8')
  const catalog = {
    source: {
      kind: 'skill-catalog',
      entries: [{ name: 'review', description: 'r' }, { name: 'test', description: 't' }],
    },
    content: [{ type: 'text', text: 'catalog' }],
  }
  const handler = harness.handlers['agent/pre-step']?.[0]
  assert.equal(typeof handler, 'function')
  const decision = await handler({ agent }, async () => ({ kind: 'enter', messages: [catalog] }))
  const text = decision.messages[0].content[0].text
  assert.match(text, /`review`/, 'the workspace tag is inherited before the session has its own choice')
  assert.doesNotMatch(text, /`test`/)
})

test('DSH 0.3 workspaces with a path still resolve', async (t) => {
  const agent = { session: { id: 'session-1', seq: 0, eventAt: () => undefined } }
  const workspace = { id: 'ws-old', title: 'Old', path: '/work/old', sessionIds: [] }
  const harness = await createHarness(t, undefined, [agent], [], undefined, {
    workingDirectory: () => '/work/old',
    workspaceRegistry: { list: () => [workspace], resolveByPath: async () => undefined },
  })
  const state = await harness.call('GET', '/state')
  assert.equal(state.status, 200, state.body.error)
  assert.equal(state.body.value.sessionWorkspace['session-1'], 'ws-old')
})

test('the DSH requirement is declared where the host reads it', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(typeof manifest.engines?.dsh, 'string', 'DSH reads top-level engines.dsh, not dsh.engines')
  assert.match(manifest.engines.dsh, /\^0\.3\.0-rc\.1/)
  assert.match(manifest.engines.dsh, /\^0\.4\.0-rc\.1/)
  assert.equal(manifest.dsh?.engines, undefined, 'the nested copy would be silently ignored')
})

test('catalog search normalizes hits and rejects unusable queries', async (t) => {
  const { calls } = stubCatalog(t, () => jsonResponse({
    skills: [
      { id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 },
      { id: 'dup', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf again', installs: 1 },
      { id: 'evil', source: '../etc', skillId: 'passwd', name: 'escape' },
      { id: 'noid', source: 'owner/repo', skillId: 'has space', name: 'bad id' },
      { id: 'noname', source: 'owner/repo', skillId: 'ok', name: '   ' },
      'not an object',
    ],
  }))

  const found = await searchCatalog('  pdf  ')
  assert.equal(found.query, 'pdf')
  assert.deepEqual(found.skills, [
    { id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 },
  ], 'unusable and duplicate upstream entries are dropped')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://skills.sh/api/search?q=pdf', 'only the fixed catalog endpoint is fetched')
  assert.equal(calls[0].init.redirect, 'error', 'a redirect could move the request elsewhere and is refused')

  await assert.rejects(() => searchCatalog('   '), { code: 'catalog-query' })
  await assert.rejects(() => searchCatalog('a'.repeat(101)), { code: 'catalog-query' })
  assert.equal(calls.length, 1, 'a rejected query never reaches the network')
})

test('catalog failures are reported by code, not by crashing the bridge', async (t) => {
  stubCatalog(t, () => jsonResponse({ unexpected: true }))
  await assert.rejects(() => searchCatalog('pdf'), { code: 'catalog-response' })

  stubCatalog(t, () => new Response('nope', { status: 503 }))
  await assert.rejects(() => searchCatalog('pdf'), { code: 'catalog-upstream' })

  stubCatalog(t, () => { throw new Error('offline') })
  await assert.rejects(() => searchCatalog('pdf'), { code: 'catalog-upstream' })
})

test('install writes a skill into the global directory and records where it came from', async (t) => {
  const harness = await createHarness(t)
  const { calls } = stubCatalog(t, () => jsonResponse(skillPackage('pdf')))

  const reply = await harness.call('POST', '/catalog/install', { source: 'anthropics/skills', skillId: 'pdf' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.equal(reply.body.value.install.name, 'pdf')
  assert.equal(reply.body.value.install.updated, false)
  assert.equal(reply.body.value.install.files, 2)
  assert.equal(reply.body.value.install.hash, 'abc123')
  assert.equal(calls[0].url, 'https://skills.sh/api/download/anthropics/skills/pdf')

  const installed = join(harness.home, 'skills')
  assert.match(await readFile(join(installed, 'pdf', 'SKILL.md'), 'utf8'), /^---\nname: pdf/)
  assert.equal(await readFile(join(installed, 'pdf', 'reference', 'notes.md'), 'utf8'), 'notes', 'subdirectories are created')
  assert.deepEqual(await staged(harness.home), [], 'the staging area is cleaned up')

  const state = JSON.parse(await readFile(harness.stateFile, 'utf8'))
  assert.equal(state.installs.pdf.source, 'anthropics/skills')
  assert.equal(state.installs.pdf.skillId, 'pdf')
  assert.equal(state.installs.pdf.hash, 'abc123')

  // The page reads the same provenance back, and a second search marks the hit.
  const snapshot = await harness.call('GET', '/state')
  assert.equal(snapshot.body.value.installs.pdf.skillId, 'pdf')
})

test('install refuses to clobber an existing skill until it is told to overwrite', async (t) => {
  const harness = await createHarness(t)
  const target = join(harness.home, 'skills', 'pdf')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'SKILL.md'), 'hand written', 'utf8')
  stubCatalog(t, () => jsonResponse(skillPackage('pdf')))

  const refused = await harness.call('POST', '/catalog/install', { source: 'anthropics/skills', skillId: 'pdf' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.code, 'catalog-exists', 'the page localizes this and offers 覆盖')
  assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'hand written', 'the existing copy is untouched')

  const replaced = await harness.call('POST', '/catalog/install', { source: 'anthropics/skills', skillId: 'pdf', overwrite: true })
  assert.equal(replaced.status, 200, replaced.body.error)
  assert.equal(replaced.body.value.install.updated, true)
  assert.match(await readFile(join(target, 'SKILL.md'), 'utf8'), /^---\nname: pdf/)
  assert.deepEqual(await staged(harness.home), [], 'the replaced copy does not linger')
  assert.deepEqual(await readdir(join(harness.home, 'skills')), ['pdf'], 'only the published skill remains')
})

test('a search marks what was downloaded, matching the identity rather than the label', async (t) => {
  const harness = await createHarness(t)
  // The catalog calls it "pdf"; the skill's own frontmatter names it otherwise.
  stubCatalog(t, () => jsonResponse(skillPackage('pdf-tools')))
  const installed = await harness.call('POST', '/catalog/install', { source: 'anthropics/skills', skillId: 'pdf' })
  assert.equal(installed.status, 200, installed.body.error)
  assert.equal(installed.body.value.install.name, 'pdf-tools', 'the directory takes the SKILL.md name')
  assert.deepEqual(await readdir(join(harness.home, 'skills')), ['pdf-tools'])

  stubCatalog(t, () => jsonResponse({
    skills: [
      { id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf' },
      { id: 'openai/skills/pdf', source: 'openai/skills', skillId: 'pdf', name: 'pdf' },
    ],
  }))
  const found = await harness.call('GET', '/catalog?q=pdf')
  assert.equal(found.status, 200, found.body.error)
  assert.equal(found.body.value.skills[0].installed, true, 'the same source and skillId is the same skill')
  assert.equal(found.body.value.skills[1].installed, undefined, 'another repository with the same label is not')
})

test('install refuses packages DSH could not load, and writes nothing', async (t) => {
  const harness = await createHarness(t)

  stubCatalog(t, () => jsonResponse({ files: [{ path: '../escape/SKILL.md', contents: 'x' }] }))
  const traversal = await harness.call('POST', '/catalog/install', { source: 'a/b', skillId: 'c' })
  assert.equal(traversal.body.code, 'catalog-path')

  stubCatalog(t, () => jsonResponse({ files: [{ path: 'README.md', contents: 'no skill here' }] }))
  const missing = await harness.call('POST', '/catalog/install', { source: 'a/b', skillId: 'c' })
  assert.equal(missing.body.code, 'catalog-invalid-skill')

  stubCatalog(t, () => jsonResponse({ files: [{ path: 'SKILL.md', contents: '---\nname: Not_Kebab\ndescription: d\n---\n' }] }))
  const badName = await harness.call('POST', '/catalog/install', { source: 'a/b', skillId: 'c' })
  assert.equal(badName.body.code, 'catalog-invalid-name')

  stubCatalog(t, () => jsonResponse({ files: [{ path: 'SKILL.md', contents: '---\nname: ok\n---\n' }] }))
  const noDescription = await harness.call('POST', '/catalog/install', { source: 'a/b', skillId: 'c' })
  assert.equal(noDescription.body.code, 'catalog-invalid-skill', 'DSH requires a description')

  const badIdentity = await harness.call('POST', '/catalog/install', { source: 'noslash', skillId: 'c' })
  assert.equal(badIdentity.body.code, 'catalog-identity')
  await assert.rejects(() => installCatalog({ source: 'a/b', skillId: 'has space' }), { code: 'catalog-identity' })

  assert.equal(await exists(join(harness.home, 'skills')), false, 'a refused install creates no skills directory')
  assert.deepEqual(await staged(harness.home), [], 'a refused install leaves no staging garbage')
})

/** Names left in the plugin's own staging directory (absent counts as empty). */
async function staged(home) {
  try {
    return await readdir(join(home, 'skill-tags', 'tmp'))
  } catch {
    return []
  }
}

/** Whether a path exists. */
async function exists(path) {
  try {
    await readFile(path)
    return true
  } catch {
    try {
      await readdir(path)
      return true
    } catch {
      return false
    }
  }
}

test('the ranking is read from the catalog page and filtered to installable rows', async (t) => {
  const rows = [
    { source: 'a/b', skillId: 'small', name: 'small', installs: 10 },
    { source: 'a/b', skillId: 'big', name: 'big', installs: 900 },
    // Not addressable by the download path, so the page could not install it.
    { source: 'open.feishu.cn', skillId: 'lark-doc', name: 'lark-doc', installs: 5000 },
    { source: 'a/b', skillId: 'bad id', name: 'bad name', installs: 7000 },
    { source: 'a/b', skillId: 'big', name: 'big again', installs: 800 },
    null,
  ]
  // The page embeds its first render as an escaped string literal, quotes and all.
  const escaped = JSON.stringify({ initialSkills: rows, unrelated: true }).replace(/"/g, '\\"')
  const page = `<html><script>self.__next_f.push([1,"53:${escaped}"])</script></html>`
  stubCatalog(t, () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } }))

  const { skills } = await leaderboardSkills()
  assert.deepEqual(skills.map(skill => skill.name), ['big', 'small'], 'sorted by installs, deduplicated, uninstallable dropped')
  assert.equal(skills[0].installs, 900)
})

test('the ranking route caches one page read and marks what is installed', async (t) => {
  const harness = await createHarness(t)
  const escaped = JSON.stringify({
    initialSkills: [
      { source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 },
      { source: 'a/b', skillId: 'c', name: 'c', installs: 10 },
    ],
  }).replace(/"/g, '\\"')
  const page = `<script>self.__next_f.push([1,"53:${escaped}"])</script>`
  const { calls } = stubCatalog(t, () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } }))

  const first = await harness.call('GET', '/leaderboard')
  assert.equal(first.status, 200, first.body.error)
  assert.deepEqual(first.body.value.skills.map(skill => skill.name), ['pdf', 'c'])
  assert.equal(first.body.value.total, 2, 'the page learns how many rows it can page through')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://www.skills.sh/', 'the ranking is the site page, not an API route')

  // Within the cache window the page is not read again, and a refresh=1 is.
  await harness.call('GET', '/leaderboard')
  assert.equal(calls.length, 1, 'the cached ranking serves the next request')
  await harness.call('GET', '/leaderboard?refresh=1')
  assert.equal(calls.length, 2)

  // A downloaded skill is marked in the ranking, by identity.
  stubCatalog(t, () => jsonResponse(skillPackage('pdf')))
  await harness.call('POST', '/catalog/install', { source: 'anthropics/skills', skillId: 'pdf' })
  stubCatalog(t, () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } }))
  const ranked = await harness.call('GET', '/leaderboard?refresh=1')
  assert.equal(ranked.body.value.skills[0].installed, true)
  assert.equal(ranked.body.value.skills[1].installed, undefined)
})

test('a ranking page that changed shape fails by code instead of guessing', async (t) => {
  stubCatalog(t, () => new Response('<html>no ranking here</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  await assert.rejects(() => leaderboardSkills(), { code: 'catalog-response' })

  const harness = await createHarness(t)
  stubCatalog(t, () => new Response('<html>no ranking here</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  const reply = await harness.call('GET', '/leaderboard')
  assert.equal(reply.status, 400)
  assert.equal(reply.body.code, 'catalog-response')
})

test('deleting a skill removes only this profile\'s own skill directory', async (t) => {
  const harness = await createHarness(t)
  const root = join(harness.home, 'skills')
  await mkdir(join(root, 'demo'), { recursive: true })
  await writeFile(join(root, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n', 'utf8')
  harness.setSkills([{ name: 'demo', description: 'd', source: 'user-dsh', path: join(root, 'demo', 'SKILL.md'), invocation: { modelInvocable: true, userInvocable: true } }])
  // The tag map and the provenance table both reference it.
  await harness.call('POST', '/tags', { op: 'create', name: 'A' })
  const listed = await harness.call('GET', '/state')
  const tagId = listed.body.value.tags[0].id
  await harness.call('POST', '/skill-tags', { skill: 'demo', tags: [tagId] })
  await mkdir(join(harness.home, 'skill-tags'), { recursive: true })
  await writeFile(harness.stateFile, JSON.stringify({
    ...JSON.parse(await readFile(harness.stateFile, 'utf8')),
    installs: { demo: { source: 'anthropics/skills', skillId: 'pdf', installedAt: 'x' } },
  }), 'utf8')

  const before = await harness.call('GET', '/state')
  assert.equal(before.body.value.skills[0].removable, true, 'the Host decides what may be deleted')

  const reply = await harness.call('POST', '/skills/delete', { name: 'demo' })
  assert.equal(reply.status, 200, reply.body.error)
  assert.equal(reply.body.value.deleted.name, 'demo')
  assert.equal(await exists(join(root, 'demo')), false, 'the directory is gone')
  assert.deepEqual(reply.body.value.skillTags, {}, 'the tag assignment is dropped with it')
  assert.equal(reply.body.value.installs.demo, undefined, 'and so is its catalog provenance')
  assert.equal(reply.body.value.tags.length, 1, 'the tag itself stays')
})

test('deleting refuses skills outside the user skill root, and unknown names', async (t) => {
  const harness = await createHarness(t)
  harness.setSkills([
    { name: 'core', description: 'c', source: 'bundled', path: '/Applications/Harness/skills/core/SKILL.md', invocation: { modelInvocable: true, userInvocable: true } },
    // A skill under the root's own subdirectory is not a direct child either.
    { name: 'nested', description: 'n', source: 'user-dsh', path: join(harness.home, 'skills', 'group', 'nested', 'SKILL.md'), invocation: { modelInvocable: true, userInvocable: true } },
  ])
  const snapshot = await harness.call('GET', '/state')
  assert.deepEqual(snapshot.body.value.skills.map(skill => [skill.name, skill.removable]), [['core', false], ['nested', false]])

  const bundled = await harness.call('POST', '/skills/delete', { name: 'core' })
  assert.equal(bundled.status, 400)
  assert.equal(bundled.body.code, 'skill-protected')

  const nested = await harness.call('POST', '/skills/delete', { name: 'nested' })
  assert.equal(nested.body.code, 'skill-protected')

  const unknown = await harness.call('POST', '/skills/delete', { name: 'ghost' })
  assert.equal(unknown.body.code, 'skill-missing')

  const invalid = await harness.call('POST', '/skills/delete', { name: '../../etc' })
  assert.equal(invalid.body.code, 'skill-missing', 'a name that is not a skill name never reaches the filesystem')
})
