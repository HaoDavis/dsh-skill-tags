/**
 * Browser-half tests for the page, without a browser.
 *
 * `client.js` is a `window.__ModuleLoader__.load` module that renders through
 * `React.createElement`, so a ~60-line hook shim is enough to mount the page,
 * click through the Discover tab, and read the element tree back. Nothing here
 * asserts on markup details; it asserts the flow a user takes: search, see
 * results, download, and be told when a name is already taken.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const CLIENT_SOURCE = await readFile(new URL('../client.js', import.meta.url), 'utf8')

/** Hook slots, shared across renders of one mount so state survives. */
function createHooks() {
  const store = { slots: [], effects: [] }
  let cursor = 0
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(props ?? {}), children: flat } }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in store.slots)) store.slots[index] = typeof initial === 'function' ? initial() : initial
      return [store.slots[index], (next) => {
        store.slots[index] = typeof next === 'function' ? next(store.slots[index]) : next
      }]
    },
    useRef(value) {
      const index = cursor++
      if (!(index in store.slots)) store.slots[index] = { current: value }
      return store.slots[index]
    },
    useEffect(effect) { cursor += 1; store.effects.push(effect) },
    useLayoutEffect() { cursor += 1 },
    useCallback(callback) { cursor += 1; return callback },
    useMemo(factory) { cursor += 1; return factory() },
    useSyncExternalStore(_subscribe, getSnapshot) { cursor += 1; return getSnapshot() },
  }
  return { React, store, reset: () => { cursor = 0 } }
}

let importCount = 0

/**
 * Mount the Skills page with a fake window, document, and bridge.
 * @param tab - the tab the page starts on.
 * @returns the render function, recorded bridge calls, and reply overrides.
 */
async function mountPage(t, tab) {
  const hooks = createHooks()
  const requests = []
  const replies = {
    state: { ok: true, value: { tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {}, installs: {}, sessionWorkspace: {}, started: {}, skills: [], complete: true, home: '/home/.dsh' } },
    catalog: { ok: true, value: { query: '', skills: [] } },
    install: { ok: true, value: {} },
    leaderboard: { ok: true, value: { skills: [], fetchedAt: '2026-12-14T00:00:00.000Z' } },
    remove: { ok: true, value: {} },
  }

  const originalFetch = globalThis.fetch
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.window = originalWindow
    globalThis.document = originalDocument
  })

  globalThis.fetch = async (url, init) => {
    const target = String(url)
    requests.push({ url: target, init })
    const reply = target.includes('/catalog/install') ? replies.install
      : target.includes('/skills/delete') ? replies.remove
        : target.includes('/leaderboard') ? replies.leaderboard
          : target.includes('/catalog?') ? replies.catalog
            : replies.state
    return new Response(JSON.stringify(reply), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } })
  }

  const moduleHolder = { value: null }
  globalThis.window = {
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load: ({ factory }) => { moduleHolder.value = factory(requireFor(hooks)) } },
  }
  globalThis.document = {
    baseURI: 'http://127.0.0.1:57658/',
    head: { appendChild() {} },
    createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
  }

  // A copy, so a test can start on a tab other than the stored default without
  // touching the shipped file.
  const directory = await mkdtemp(join(tmpdir(), 'skill-tags-client-'))
  const file = join(directory, `client-${importCount++}.mjs`)
  await writeFile(file, tab === 'skills' ? CLIENT_SOURCE : CLIENT_SOURCE.replace("tab: 'skills',", `tab: '${tab}',`), 'utf8')
  await import(file)

  const registered = new Map()
  const t_ = (key, params) => (params === undefined ? key : `${key}|${JSON.stringify(params)}`)
  moduleHolder.value.apply({
    effect(callback) {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    locale: { register() {}, bind: () => t_ },
    slots: {
      inject(_name, run) { run() },
      register(spec, component) {
        registered.set(`${spec.name}:${spec.key ?? spec.id}`, component)
        return () => {}
      },
    },
    contextMenus: { register: () => () => {}, open() {}, active: { getSnapshot: () => null } },
    layout: { selectPanel() {} },
  })

  const page = registered.get('main:skill-tags')
  assert.equal(typeof page, 'function', 'the page component must register on the main slot')
  /** Run the first render's effects once, as mounting would. */
  let mounted = false
  const render = () => {
    hooks.reset()
    const tree = page({ t: t_ })
    if (!mounted) {
      mounted = true
      for (const effect of hooks.store.effects) {
        try { effect() } catch (error) { throw error }
      }
    }
    hooks.store.effects.length = 0
    return tree
  }
  return { render, requests, replies, registered, hooks }
}

/** `require` substitute for the module factory. */
function requireFor(hooks) {
  return (name) => {
    if (name === 'react') return hooks.React
    if (name === 'react-dom') return {}
    throw new Error(`unexpected require(${name})`)
  }
}

/** Every element in the tree, depth first, expanding function components. */
function walk(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(node)
    return out
  }
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out)
    return out
  }
  out.push(node)
  if (typeof node.type === 'function') walk(node.type(node.props), out)
  walk(node.props?.children, out)
  return out
}

/** The text of a tree, joined for substring assertions. */
const textOf = (node) => walk(node).filter(child => typeof child === 'string').join(' | ')

/** The first element matching `predicate`. */
const find = (node, predicate) => walk(node).find(element => typeof element === 'object' && predicate(element))

/** The row whose name cell shows `name`. */
function rowFor(tree, name) {
  return find(tree, element => element.props?.className === 'dst-catrow'
    && find(element, child => child.props?.className === 'dst-catrow-name')?.props?.children === name)
}

/** Let the bridge promise chain settle. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('the Discover tab opens on the install ranking', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  replies.leaderboard = {
    ok: true,
    value: {
      skills: [
        { id: 'vercel-labs/skills/find-skills', source: 'vercel-labs/skills', skillId: 'find-skills', name: 'find-skills', installs: 4803082 },
        { id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 },
      ],
      fetchedAt: '2026-12-14T00:00:00.000Z',
    },
  }
  render()
  await settle()
  const tree = render()
  const text = textOf(tree)
  assert.match(text, /discoverHint/, 'the tab explains where downloads go')
  assert.match(text, /leaderboardTitle/, 'the ranking is the default list')
  assert.equal(rows(tree).length, 2, 'ranking rows render like search hits')
  assert.match(text, /installsCount\|\{"n":"4,803,082"\}/)
  const input = find(tree, element => element.type === 'input')
  assert.equal(input.props.placeholder, 'searchPlaceholder')
})

test('a ranking row downloads without searching first', async (t) => {
  const { render, requests, replies } = await mountPage(t, 'discover')
  replies.leaderboard = {
    ok: true,
    value: { skills: [{ id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 }], fetchedAt: 'x' },
  }
  replies.install = {
    ok: true,
    value: {
      tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {},
      installs: {}, sessionWorkspace: {}, started: {}, skills: [], complete: true, home: '/home/.dsh',
      install: { name: 'pdf', path: '/home/.dsh/skills/pdf', files: 12, updated: false },
    },
  }
  render()
  await settle()
  find(rowFor(render(), 'pdf'), element => element.type === 'button' && element.props.className === 'dst-btn').props.onClick()
  await settle()
  const post = requests.filter(request => request.url.includes('/catalog/install')).at(-1)
  assert.deepEqual(JSON.parse(post.init.body), { source: 'anthropics/skills', skillId: 'pdf', overwrite: false })
})

test('a search replaces the ranking, and the ranking comes back on request', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  replies.catalog = { ok: true, value: { query: 'pdf', skills: [{ id: 'a/b/c', source: 'a/b', skillId: 'c', name: 'c' }] } }
  render()
  await settle()
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  let tree = render()
  assert.match(textOf(tree), /searchResults\|\{"n":1\}/)
  assert.doesNotMatch(textOf(tree), /leaderboardTitle/, 'results take the pane over')
  assert.equal(rows(tree).length, 1)
  find(tree, element => element.type === 'button' && element.props.children === 'backToRanking').props.onClick()
  tree = render()
  assert.match(textOf(tree), /leaderboardTitle/)
})

test('typing a term and pressing Enter searches the fixed bridge route', async (t) => {
  const { render, requests, replies } = await mountPage(t, 'discover')
  replies.catalog = {
    ok: true,
    value: {
      query: 'pdf',
      skills: [
        { id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 250991 },
        { id: 'openai/skills/pdf', source: 'openai/skills', skillId: 'pdf', name: 'pdf', installs: 14415 },
      ],
    },
  }
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  const tree = render()
  assert.equal(requests.at(-1).url, 'http://127.0.0.1:57658/api/dsh-skill-tags/catalog?q=pdf')
  assert.equal(rows(tree).length, 2)
  assert.match(textOf(tree), /installsCount\|\{"n":"250,991"\}/, 'popularity is shown in the reader\'s locale format')

  // An IME composition must not submit the search.
  const before = requests.length
  find(tree, element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: true } })
  await settle()
  assert.equal(requests.length, before, 'Enter during IME composition is ignored')
})

test('downloading a hit posts its identity and reports where it landed', async (t) => {
  const { render, requests, replies } = await mountPage(t, 'discover')
  replies.catalog = { ok: true, value: { query: 'pdf', skills: [{ id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf' }] } }
  replies.install = {
    ok: true,
    value: {
      tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {},
      installs: { pdf: { source: 'anthropics/skills', skillId: 'pdf', installedAt: 'now' } },
      sessionWorkspace: {}, started: {}, skills: [{ name: 'pdf', description: 'd', source: 'user-dsh' }],
      complete: true, home: '/home/.dsh',
      install: { name: 'pdf', path: '/home/.dsh/skills/pdf', files: 12, updated: false, source: 'anthropics/skills', skillId: 'pdf' },
    },
  }
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  const row = rowFor(render(), 'pdf')
  find(row, element => element.type === 'button' && element.props.className === 'dst-btn').props.onClick()
  await settle()

  const post = requests.filter(request => request.url.includes('/catalog/install')).at(-1)
  assert.deepEqual(JSON.parse(post.init.body), { source: 'anthropics/skills', skillId: 'pdf', overwrite: false })
  const tree = render()
  assert.match(textOf(tree), /installedNote\|\{"name":"pdf"\}/)
  assert.equal(find(tree, element => element.props?.className === 'dst-ok-path').props.children, '/home/.dsh/skills/pdf')
  assert.equal(find(tree, element => element.props?.className === 'dst-pill').props.children, 'installedTag', 'the row is marked installed')
  // The downloaded skill is already in the refreshed list, so no stale warning.
  assert.doesNotMatch(textOf(tree), /installStale/)

  // Downloading it again must not replace files on the first click.
  const before = requests.length
  find(rowFor(tree, 'pdf'), element => element.type === 'button' && element.props.className === 'dst-btn').props.onClick()
  await settle()
  assert.equal(requests.length, before, 'an installed row asks before it re-downloads')
  const asked = render()
  assert.match(textOf(asked), /catalogExists/, 'and says what overwriting would do')
  assert.ok(find(asked, element => element.type === 'button' && element.props.children === 'overwrite'))
})

test('a download the skill list has not picked up yet says so', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  replies.catalog = { ok: true, value: { query: 'pdf', skills: [{ id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf' }] } }
  replies.install = {
    ok: true,
    value: {
      tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {},
      installs: {}, sessionWorkspace: {}, started: {}, skills: [], complete: true, home: '/home/.dsh',
      install: { name: 'pdf', path: '/home/.dsh/skills/pdf', files: 12, updated: false },
    },
  }
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  find(rowFor(render(), 'pdf'), element => element.type === 'button' && element.props.className === 'dst-btn').props.onClick()
  await settle()
  assert.match(textOf(render()), /installStale/, 'an invisible download is reported instead of claiming success')
})

test('a name clash asks for an overwrite instead of replacing silently', async (t) => {
  const { render, requests, replies } = await mountPage(t, 'discover')
  replies.catalog = { ok: true, value: { query: 'pdf', skills: [{ id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf' }] } }
  replies.install = { ok: false, status: 400, error: '全局技能里已经有 pdf，确认覆盖后再试一次', code: 'catalog-exists' }
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  find(rowFor(render(), 'pdf'), element => element.type === 'button' && element.props.className === 'dst-btn').props.onClick()
  await settle()

  const tree = render()
  assert.match(textOf(tree), /catalogExists/, 'the reason is localized by code')
  const confirm = find(tree, element => element.type === 'button' && element.props.children === 'overwrite')
  assert.ok(confirm, 'the row offers 覆盖')
  replies.install = {
    ok: true,
    value: { tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {}, installs: {}, sessionWorkspace: {}, started: {}, skills: [], complete: true, home: '/home/.dsh', install: { name: 'pdf', path: '/home/.dsh/skills/pdf', files: 3, updated: true } },
  }
  confirm.props.onClick()
  await settle()
  const post = requests.filter(request => request.url.includes('/catalog/install')).at(-1)
  assert.equal(JSON.parse(post.init.body).overwrite, true, 'only an explicit confirmation overwrites')
})

test('a failed search explains itself by code', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  replies.catalog = { ok: false, status: 400, error: '搜索词不能为空', code: 'catalog-query' }
  find(render(), element => element.type === 'input').props.onChange({ target: { value: 'pdf' } })
  find(render(), element => element.type === 'input').props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } })
  await settle()
  assert.match(textOf(render()), /catalogQuery/)
})

test('the tag tabs still render their columns', async (t) => {
  const { render } = await mountPage(t, 'skills')
  const text = textOf(render())
  for (const label of ['tabSkills', 'tabWorkspaces', 'tabDiscover']) assert.match(text, new RegExp(label))
  assert.match(text, /emptyTags/, 'the tag column keeps its empty state')
  assert.doesNotMatch(text, /discoverHint/, 'the tag tab does not show the catalog')
})

/** Every catalog row in a tree. */
function rows(tree) {
  return walk(tree).filter(element => element?.props?.className === 'dst-catrow')
}

test('existing skills sit in the right pane, and deleting asks before it removes', async (t) => {
  const { render, requests, replies } = await mountPage(t, 'discover')
  const snapshot = (skills) => ({
    ok: true,
    value: {
      tags: [], skillTags: {}, workspaceTags: {}, sessionTags: {}, sessionChoices: {}, sessionAllow: {},
      installs: {}, sessionWorkspace: {}, started: {}, skills, complete: true, home: '/home/.dsh',
    },
  })
  replies.state = snapshot([
    { name: 'pdf', description: 'd', source: 'user-dsh', path: '/home/.dsh/skills/pdf/SKILL.md', removable: true },
    { name: 'brand', description: 'b', source: 'bundled', path: '/app/skills/brand/SKILL.md', removable: false },
  ])
  render()
  await settle()
  let tree = render()
  assert.match(textOf(tree), /installedTotal\|\{"n":2\}/)
  assert.match(textOf(tree), /manageHint/)
  assert.match(textOf(tree), /cannotDelete/, 'a skill the Host will not remove says so')

  const trash = walk(tree).filter(element => element.type === 'button' && element.props.title === 'deleteSkill')
  assert.equal(trash.length, 1, 'only the removable skill offers delete')

  const before = requests.length
  trash[0].props.onClick()
  await settle()
  assert.equal(requests.length, before, 'asking for confirmation is local')
  tree = render()
  assert.match(textOf(tree), /deleteSkillTitle\|\{"name":"pdf"\}/)
  assert.match(textOf(tree), /deleteSkillBody/)

  find(tree, element => element.type === 'button' && element.props.children === 'cancel').props.onClick()
  assert.doesNotMatch(textOf(render()), /deleteSkillTitle/, 'cancel closes the confirmation')

  find(render(), element => element.type === 'button' && element.props.title === 'deleteSkill').props.onClick()
  replies.remove = snapshot([
    { name: 'brand', description: 'b', source: 'bundled', path: '/app/skills/brand/SKILL.md', removable: false },
  ])
  find(render(), element => element.type === 'button' && element.props.children === 'deleteConfirm').props.onClick()
  await settle()
  const post = requests.filter(request => request.url.includes('/skills/delete')).at(-1)
  assert.deepEqual(JSON.parse(post.init.body), { name: 'pdf' })
  assert.match(textOf(render()), /installedTotal\|\{"n":1\}/, 'the row is gone once the Host reports it')
})

test('the ranking is paged, twenty rows at a time', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  const skills = Array.from({ length: 45 }, (_, index) => ({
    id: `owner/repo/skill-${index}`,
    source: 'owner/repo',
    skillId: `skill-${index}`,
    name: `skill-${index}`,
    installs: 1000 - index,
  }))
  replies.leaderboard = { ok: true, value: { skills, total: skills.length, fetchedAt: 'x' } }
  render()
  await settle()

  let tree = render()
  assert.match(textOf(tree), /leaderboardCount\|\{"n":45\}/, 'the header carries the total')
  assert.equal(rows(tree).length, 20, 'one page of rows')
  assert.match(textOf(tree), /pageOf\|\{"page":1,"total":3\}/)
  const firstNames = walk(tree).filter(el => el.props?.className === 'dst-catrow-name').map(el => el.props.children)
  assert.equal(firstNames[0], 'skill-0')

  const next = find(tree, element => element.type === 'button' && element.props.children === 'pageNext')
  next.props.onClick()
  tree = render()
  assert.match(textOf(tree), /pageOf\|\{"page":2,"total":3\}/)
  assert.equal(rows(tree).length, 20)
  assert.equal(walk(tree).filter(el => el.props?.className === 'dst-catrow-name')[0].props.children, 'skill-20')

  find(render(), element => element.type === 'button' && element.props.children === 'pageNext').props.onClick()
  tree = render()
  assert.match(textOf(tree), /pageOf\|\{"page":3,"total":3\}/)
  assert.equal(rows(tree).length, 5, 'the last page holds the remainder')
  assert.equal(find(tree, element => element.type === 'button' && element.props.children === 'pageNext').props.disabled, true)
  assert.equal(find(tree, element => element.type === 'button' && element.props.children === 'pagePrev').props.disabled, false)

  find(render(), element => element.type === 'button' && element.props.children === 'pagePrev').props.onClick()
  assert.match(textOf(render()), /pageOf\|\{"page":2,"total":3\}/)
})

test('a short ranking has no pager', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  replies.leaderboard = {
    ok: true,
    value: { skills: [{ id: 'a/b/c', source: 'a/b', skillId: 'c', name: 'c', installs: 5 }], total: 1, fetchedAt: 'x' },
  }
  render()
  await settle()
  assert.doesNotMatch(textOf(render()), /pageOf/)
})

test('a ranking failure says whether reloading the plugin would help', async (t) => {
  const { render, replies } = await mountPage(t, 'discover')
  // A Host without the route answers 404 with its generic "unknown route" body.
  replies.leaderboard = { ok: false, status: 404, error: '未知接口' }
  render()
  await settle()
  assert.match(textOf(render()), /leaderboardStale/, 'a 404 points at the plugin reload')

  replies.leaderboard = { ok: false, status: 400, error: '连不上 skills.sh', code: 'catalog-upstream' }
  find(render(), element => element.type === 'button' && element.props.children === 'leaderboardRetry').props.onClick()
  await settle()
  assert.match(textOf(render()), /catalogUpstream/, 'a network failure is named as such')
})

test('a new-session chip inherits the live workspace group when the plugin snapshot is stale', async (t) => {
  const { render, replies, registered, hooks } = await mountPage(t, 'skills')
  replies.state = {
    ok: true,
    value: {
      tags: [{ id: 'tag_flow', name: '开发' }],
      skillTags: {},
      workspaceTags: { 'ws-1': ['tag_flow'] },
      sessionTags: {},
      sessionChoices: {},
      sessionAllow: {},
      installs: {},
      // The plugin fetched this before the user opened a new session: it has
      // no entry for the session that now belongs to ws-1.
      sessionWorkspace: {},
      started: {},
      skills: [],
      complete: true,
      home: '/home/.dsh',
    },
  }
  render()
  await settle()

  const Picker = registered.get('conversation.hero.options:skill-tags.session')
  assert.equal(typeof Picker, 'function', 'the new-session picker must be registered')
  hooks.reset()
  const tree = Picker({
    sessionId: 'session-new',
    t: key => key,
    useWorkspaces: selector => selector({
      phase: 'ready',
      items: [{ workspaceId: 'ws-1', sessionIds: ['session-new'] }],
    }),
  })
  const text = textOf(tree)
  assert.match(text, /开发/, 'the chip shows the workspace group that will apply to the new session')
  assert.doesNotMatch(text, /heroAll/, 'it must not fall back to 全部技能 while the plugin snapshot lags behind')
})
