/**
 * Skill tags — browser half.
 *
 * The 「技能」 page in the left sidebar (skills → tags, tags → workspaces), the
 * workspace "..." menu that toggles a workspace's tags, the New Session row's
 * skill-group chip, and the read-only group badge in a conversation header.
 */
window.__ModuleLoader__.load({
  id: 'dsh-skill-tags',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const NS = 'skill-tags'
    const API = '/api/dsh-skill-tags'
    const PANEL_ID = 'skill-tags'
    const ALL_TAGS = []
    /** Must match the Host store's limit, in Unicode code points. */
    const TAG_NAME_MAX = 60
    /** `maxLength` counts UTF-16 units, which a surrogate pair uses two of. */
    const TAG_INPUT_MAX = TAG_NAME_MAX * 2
    /** Rows per page in the install ranking. */
    const RANKING_PAGE_SIZE = 20
    /** Server error codes → dictionary keys, shared by the banner and the editor. */
    const ERROR_TEXT_KEYS = {
      'tag-empty': 'nameEmpty',
      'tag-taken': 'nameTaken',
      'tag-too-long': 'nameTooLong',
      'tag-missing': 'nameMissing',
      'tag-unknown-op': 'pluginStale',
      'tags-invalid': 'pluginStale',
      'catalog-query': 'catalogQuery',
      'catalog-upstream': 'catalogUpstream',
      'catalog-response': 'catalogResponse',
      'catalog-identity': 'catalogIdentity',
      'catalog-exists': 'catalogExists',
      'catalog-path': 'catalogUnsafePath',
      'catalog-invalid-skill': 'catalogInvalidSkill',
      'catalog-invalid-name': 'catalogInvalidName',
      'skill-missing': 'skillMissing',
      'skill-protected': 'skillProtected',
    }

    /* ------------------------------------------------------------------ */
    /* locale                                                             */
    /* ------------------------------------------------------------------ */

    const zh = {
      nav: '技能',
      title: '技能标签',
      tabSkills: '技能标签',
      tabWorkspaces: '工作区',
      newTag: '新建标签',
      tagNamePlaceholder: '标签名，回车创建',
      create: '创建',
      cancel: '取消',
      refresh: '刷新',
      loading: '读取中…',
      deleteTag: '删除标签',
      renameTag: '重命名标签',
      renameSave: '保存名称',
      nameEmpty: '标签名不能为空',
      nameTaken: '同名标签已存在',
      deleteConfirmTitle: '删除「{name}」？',
      deleteConfirmBody: '删除后，{skills} 个技能不再属于它，{workspaces} 个工作区也解除关联；技能本身不会被删除。',
      deleteConfirmEmpty: '没有技能或工作区使用这个标签，删除只会移除标签本身。',
      deleteConfirm: '删除',
      nameTooLong: '标签名最多 60 个字符',
      nameMissing: '这个标签已不存在，列表已刷新',
      pluginStale: '插件版本不匹配：请在「插件」页重新加载 dsh-skill-tags，再刷新页面',
      renameHint: '双击可重命名',
      reorderHint: '拖动标签标题可以调整顺序',
      fixedGroup: '已固定的技能组',
      emptyTags: '还没有标签。点右上角「新建标签」，再把左边的技能拖进来。',
      skillsHint: '把左边的技能拖进标签框即可归组，一个技能可以属于多个标签。双击标签名（或点铅笔）重命名；拖动标签标题调整顺序；垃圾桶会先确认，且只删标签、不删技能。',
      emptySkills: '没有找到全局技能。点右上角「刷新」再看一次。',
      dropHere: '把技能拖到这里',
      already: '已包含',
      removeFromTag: '从本标签移除',
      skillCount: '{n} 个技能',
      skillTotal: '{n} 个全局技能',
      incomplete: '部分技能目录未能确认，可以点「刷新」重试。',
      workspacesHint: '把左边的标签拖进工作区即可归组，一个工作区可以挂多个标签。工作区标签只决定它新建对话默认用哪组技能；已经有对话保持建立时的标签组不变。双击标签名或点铅笔可以重命名标签。',
      dropTagHere: '把标签拖到这里',
      wsTagCount: '{n} 个标签',
      wsUseCount: '{n} 个工作区',
      tagTotal: '{n} 个标签',
      heroTitle: '技能',
      heroAll: '全部技能',
      heroFromWorkspace: '同工作区',
      heroHint: '本对话使用的技能组，不选就沿用工作区的标签；对话开始后就固定。',
      heroFixed: '本对话的技能组已固定。',
      noWorkspaces: '还没有工作区。',
      noTagYet: '未分组',
      menuAddTags: '添加标签…',
      menuNoTags: '还没有标签，先在「技能」页新建',
      menuManage: '在「技能」页管理…',
      sessionChipHint: '本对话的技能组：{names}（建立时确定，之后不随工作区改变）',
      loadFailed: '读取失败：{error}',
      sourceUser: '全局',
      sourceProject: '项目',
      allSkills: '全部技能',
      tabDiscover: '发现',
      discoverHint: '从 skills.sh 搜索公开技能，一键下载到全局（~/.dsh/skills）。装好之后回到「技能标签」页，就能把它们拖进标签组。',
      searchPlaceholder: '搜索 skills.sh，例如 pdf、pptx、sql',
      search: '搜索',
      searching: '搜索中…',
      searchEmpty: '没有找到匹配的技能，换个关键词再试一次。',
      installsCount: '{n} 次安装',
      install: '下载',
      installing: '下载中…',
      reinstall: '重新下载',
      overwrite: '确认覆盖',
      installedTag: '已安装',
      installedNote: '已安装 {name}',
      installedHint: '已加入全局技能库；回到「技能标签」页即可给它分组。',
      installStale: '技能列表还没刷新到它，点「刷新」或重启 DSH 后可见。',
      catalogQuery: '搜索词不能为空，且不超过 100 个字符',
      catalogUpstream: '连不上 skills.sh，请检查网络后重试',
      catalogResponse: 'skills.sh 返回的内容无法识别，请稍后重试',
      catalogIdentity: '技能标识无效，请重新搜索后再试',
      catalogExists: '全局技能里已有同名技能，确认覆盖会替换它的文件',
      catalogUnsafePath: '这个技能包里有不安全的文件路径，已拒绝安装',
      catalogInvalidSkill: '这个技能缺少 DSH 需要的 SKILL.md 或 description，装上也加载不了',
      catalogInvalidName: '这个技能的名字不是 DSH 要求的 kebab-case，装上也加载不了',
      sourceShared: '共享',
      sourceBundled: '内置',
      sourceRuntime: '插件',
      sourceOther: '其他',
      leaderboardTitle: '按下载量排名',
      leaderboardLoading: '正在获取排行榜…',
      leaderboardFailed: '排行榜暂时取不到；搜索和下载不受影响。',
      leaderboardRetry: '重试',
      leaderboardEmpty: '排行榜是空的，稍后再试一次。',
      leaderboardCount: '共 {n} 条',
      pagePrev: '上一页',
      pageNext: '下一页',
      pageOf: '第 {page} / {total} 页',
      leaderboardStale: '这个版本还没有排行榜接口：请在「插件」页把 dsh-skill-tags 关掉再打开，然后刷新页面。',
      leaderboardChanged: 'skills.sh 改了页面结构，排行榜暂时解析不了；搜索和下载不受影响。',
      searchResults: '搜索到 {n} 个技能',
      backToRanking: '看排行榜',
      installedTotal: '{n} 个现有技能',
      manageHint: '只有装在 {path} 里的技能能在这里删除；项目、共享和内置技能只显示来源。',
      cannotDelete: '不可在此删除',
      deleteSkill: '删除技能',
      deleteSkillTitle: '删除「{name}」？',
      deleteSkillBody: '会删除 {path} 整个目录，无法恢复；引用它的标签会自动去掉这一项。',
      deleting: '删除中…',
      skillMissing: '找不到这个技能，列表可能已经变化',
      skillProtected: '只有全局技能目录里的技能能在这里删除',
    }

    const en = {
      nav: 'Skills',
      title: 'Skill tags',
      tabSkills: 'Skill tags',
      tabWorkspaces: 'Workspaces',
      newTag: 'New tag',
      tagNamePlaceholder: 'Tag name, Enter to create',
      create: 'Create',
      cancel: 'Cancel',
      refresh: 'Refresh',
      loading: 'Loading…',
      deleteTag: 'Delete tag',
      renameTag: 'Rename tag',
      renameSave: 'Save name',
      nameEmpty: 'Tag name cannot be empty',
      nameTaken: 'A tag with this name already exists',
      deleteConfirmTitle: 'Delete “{name}”?',
      deleteConfirmBody: 'After deletion, {skills} skills leave this tag and {workspaces} workspaces lose it. The skills themselves are not deleted.',
      deleteConfirmEmpty: 'No skills or workspaces use this tag, so only the tag itself is removed.',
      deleteConfirm: 'Delete',
      nameTooLong: 'Tag names can be at most 60 characters',
      nameMissing: 'This tag no longer exists; the list has been refreshed',
      pluginStale: 'Plugin version mismatch: reload dsh-skill-tags on the Plugins page, then refresh the page',
      renameHint: 'Double-click to rename',
      reorderHint: 'Drag a tag header to change its order',
      fixedGroup: 'Fixed skill group',
      emptyTags: 'No tags yet. Create one in the top-right corner, then drag skills here.',
      skillsHint: 'Drag a skill from the left into a tag box. A skill can belong to several tags. Double-click a tag name (or use the pencil) to rename it; drag a tag header to reorder; the trash icon asks for confirmation and deletes only the tag.',
      emptySkills: 'No global skills found. Use Refresh and look again.',
      dropHere: 'Drop a skill here',
      already: 'Already added',
      removeFromTag: 'Remove from this tag',
      skillCount: '{n} skills',
      skillTotal: '{n} global skills',
      incomplete: 'Some skill sources could not be checked. Try Refresh.',
      workspacesHint: 'Drag a tag from the left onto a workspace. A workspace can carry several tags, and they only decide the default group for its new conversations; existing conversations keep the group they started with. Double-click a tag name or use the pencil to rename it.',
      dropTagHere: 'Drop a tag here',
      wsTagCount: '{n} tags',
      wsUseCount: '{n} workspaces',
      tagTotal: '{n} tags',
      heroTitle: 'Skills',
      heroAll: 'All skills',
      heroFromWorkspace: 'From workspace',
      heroHint: 'Skill group for this conversation; leave it empty to inherit the workspace tags. Fixed once the conversation starts.',
      heroFixed: 'This conversation already fixed its skill group.',
      noWorkspaces: 'No workspaces yet.',
      noTagYet: 'No tag',
      menuAddTags: 'Add tags…',
      menuNoTags: 'No tags yet — create one on the Skills page',
      menuManage: 'Manage on the Skills page…',
      sessionChipHint: 'This conversation uses: {names} (fixed when it started)',
      loadFailed: 'Could not load: {error}',
      sourceUser: 'global',
      sourceProject: 'project',
      allSkills: 'All skills',
      tabDiscover: 'Discover',
      discoverHint: 'Search public skills on skills.sh and download one into the global skill directory (~/.dsh/skills). They then show up under Skill tags, ready to group.',
      searchPlaceholder: 'Search skills.sh, e.g. pdf, pptx, sql',
      search: 'Search',
      searching: 'Searching…',
      searchEmpty: 'No skill matched; try another keyword.',
      installsCount: '{n} installs',
      install: 'Download',
      installing: 'Downloading…',
      reinstall: 'Download again',
      overwrite: 'Overwrite',
      installedTag: 'Installed',
      installedNote: 'Installed {name}',
      installedHint: 'Added to the global skill library; group it on the Skill tags tab.',
      installStale: 'The skill list has not picked it up yet; press Refresh or restart DSH.',
      catalogQuery: 'The search term must be 1–100 characters',
      catalogUpstream: 'Could not reach skills.sh; check the network and retry',
      catalogResponse: 'skills.sh returned something unreadable; try again later',
      catalogIdentity: 'Invalid skill identity; search again',
      catalogExists: 'A skill with this name already exists; overwriting replaces its files',
      catalogUnsafePath: 'This skill package contains an unsafe file path, so it was not installed',
      catalogInvalidSkill: 'This skill has no SKILL.md or description that DSH needs, so it could not load',
      catalogInvalidName: 'This skill name is not the kebab-case DSH requires, so it could not load',
      sourceShared: 'shared',
      sourceBundled: 'built-in',
      sourceRuntime: 'plugin',
      sourceOther: 'other',
      leaderboardTitle: 'Ranked by installs',
      leaderboardLoading: 'Loading the ranking…',
      leaderboardFailed: 'The ranking is unavailable right now; search and downloads still work.',
      leaderboardRetry: 'Retry',
      leaderboardEmpty: 'The ranking came back empty; try again later.',
      leaderboardCount: '{n} skills',
      pagePrev: 'Previous',
      pageNext: 'Next',
      pageOf: 'Page {page} of {total}',
      leaderboardStale: 'This build has no ranking endpoint yet: turn dsh-skill-tags off and on again on the Plugins page, then refresh.',
      leaderboardChanged: 'skills.sh changed its page, so the ranking cannot be parsed right now; search and downloads still work.',
      searchResults: '{n} skills found',
      backToRanking: 'Show ranking',
      installedTotal: '{n} installed skills',
      manageHint: 'Only skills in {path} can be deleted here; project, shared and built-in skills just show where they come from.',
      cannotDelete: 'not removable here',
      deleteSkill: 'Delete skill',
      deleteSkillTitle: 'Delete “{name}”?',
      deleteSkillBody: 'This removes the whole {path} directory and cannot be undone; tags referencing it lose that entry.',
      deleting: 'Deleting…',
      skillMissing: 'That skill is gone; the list has changed',
      skillProtected: 'Only skills in the global skill directory can be deleted here',
    }

    /* ------------------------------------------------------------------ */
    /* store                                                              */
    /* ------------------------------------------------------------------ */

    const initialState = {
      status: 'loading',
      error: null,
      notice: null,
      noticeCode: null,
      noticeAttempt: 0,
      complete: true,
      tags: [],
      skillTags: {},
      workspaceTags: {},
      sessionTags: {},
      sessionChoices: {},
      sessionAllow: {},
      sessionWorkspace: {},
      started: {},
      skills: [],
      installs: {},
      tab: 'skills',
    }

    let state = initialState
    /** The most recent rejected mutation, for an inline editor that must explain itself. */
    let lastFailure = null
    /** Bumped per rejected mutation, so a repeated notice still restarts its timer. */
    let noticeAttempt = 0
    const listeners = new Set()
    const subscribe = (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const snapshot = () => state
    const patch = (next) => {
      const merged = { ...state, ...next }
      if (merged === state) return
      state = merged
      for (const listener of [...listeners]) listener()
    }

    function useAppState() {
      return useSyncExternalStore(subscribe, snapshot, snapshot)
    }

    async function request(path, body) {
      const url = new URL(`${API}${path}`, document.baseURI).toString()
      const init = body === undefined
        ? { cache: 'no-store' }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      const response = await fetch(url, init)
      const payload = await response.json().catch(() => null)
      if (!response.ok || payload === null || payload.ok !== true) {
        const failure = new Error(typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`)
        if (typeof payload?.code === 'string') failure.code = payload.code
        failure.status = response.status
        throw failure
      }
      return payload.value
    }

    function adopt(value) {
      patch({
        status: 'ready',
        error: null,
        notice: null,
        noticeCode: null,
        noticeAttempt: 0,
        complete: value.complete !== false,
        tags: value.tags ?? [],
        skillTags: value.skillTags ?? {},
        workspaceTags: value.workspaceTags ?? {},
        sessionTags: value.sessionTags ?? state.sessionTags,
        sessionChoices: value.sessionChoices ?? {},
        sessionAllow: value.sessionAllow ?? {},
        sessionWorkspace: value.sessionWorkspace ?? {},
        started: value.started ?? {},
        skills: value.skills ?? state.skills,
        installs: value.installs ?? state.installs,
      })
    }

    async function refresh() {
      patch({ status: 'loading' })
      try {
        adopt(await request('/state'))
      } catch (error) {
        patch({ status: 'error', error: String(error?.message ?? error) })
      }
    }

    async function mutate(path, body) {
      try {
        adopt(await request(path, body))
        return true
      } catch (error) {
        // A rejected edit is not a load failure: keep the page and its data,
        // and show the reason by code (localized) with the server's own text
        // as the fallback for codes this build does not know.
        noticeAttempt += 1
        lastFailure = {
          notice: String(error?.message ?? error),
          noticeCode: typeof error?.code === 'string' ? error.code : null,
          noticeAttempt,
        }
        patch({ ...lastFailure })
        if (lastFailure.noticeCode === 'tag-missing') {
          // The page is showing a tag that no longer exists; refresh it, then
          // put the explanation back because a successful load clears notices.
          await refresh()
          patch({ ...lastFailure })
        }
        return false
      }
    }

    const createTag = (name) => mutate('/tags', { op: 'create', name })
    const renameTag = (id, name) => mutate('/tags', { op: 'rename', id, name })
    const deleteTag = (id) => mutate('/tags', { op: 'delete', id })
    const moveTag = (id, before) => mutate('/tags', { op: 'move', id, before })
    const setSkillTags = (skill, tags) => mutate('/skill-tags', { skill, tags })
    const setWorkspaceTags = (workspaceId, tags) => mutate('/workspace-tags', { workspaceId, tags })
    const chooseSessionTags = (sessionId, tags) => mutate('/session-choice', { sessionId, tags })

    const tagName = (id) => state.tags.find(tag => tag.id === id)?.name ?? ''
    const namesOf = (ids) => (ids ?? []).map(tagName).filter(Boolean)
    const tagsOfSkill = (skill) => state.skillTags[skill] ?? []
    const workspaceTagIds = (workspaceId) => state.workspaceTags[workspaceId] ?? []

    function toggleWorkspaceTag(workspaceId, tagId) {
      const current = workspaceTagIds(workspaceId)
      const next = current.includes(tagId) ? current.filter(id => id !== tagId) : [...current, tagId]
      void setWorkspaceTags(workspaceId, next)
    }

    /* ------------------------------------------------------------------ */
    /* icons                                                              */
    /* ------------------------------------------------------------------ */

    function IconTag({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      },
      h('path', { d: 'M20.4 13.4 13.4 20.4a2 2 0 0 1-2.8 0L3.6 13.4a2 2 0 0 1-.6-1.4V5a2 2 0 0 1 2-2h6.9a2 2 0 0 1 1.4.6l7.1 7.1a2 2 0 0 1 0 2.7z' }),
      h('circle', { cx: 7.8, cy: 7.8, r: 1.4, fill: 'currentColor', stroke: 'none' }))
    }

    function IconTrash({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M4 7h16M10 4h4M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6' }))
    }

    function IconClose({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M6 6l12 12M18 6L6 18' }))
    }

    function IconRefresh({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6' }))
    }

    function IconCheck({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M4 12.5 9.5 18 20 6.5' }))
    }

    function IconPencil({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z' }), h('path', { d: 'M13.5 6.5 17.5 10.5' }))
    }

    function IconWarning({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M12 4 2.8 20h18.4L12 4z' }), h('path', { d: 'M12 10v4.5M12 17.4v.1' }))
    }

    function IconCaret({ size = 10 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M6 9l6 6 6-6' }))
    }

    function IconPlus({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M12 5v14M5 12h14' }))
    }

    function IconSearch({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('circle', { cx: 11, cy: 11, r: 6.2 }), h('path', { d: 'M15.6 15.6 20 20' }))
    }

    function IconDownload({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      }, h('path', { d: 'M12 4v10M7.5 9.8 12 14.3l4.5-4.5M5 19h14' }))
    }

    /* ------------------------------------------------------------------ */
    /* styles                                                             */
    /* ------------------------------------------------------------------ */

    const STYLE_TEXT = `
.dst-page{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45;-webkit-font-smoothing:antialiased}
.dst-head{display:flex;align-items:center;gap:10px;padding:0 16px;height:44px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dst-title{font-size:14px;font-weight:600;margin:0;white-space:nowrap}
.dst-tabs{display:flex;align-items:center;gap:2px;margin-left:8px}
.dst-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;height:26px;padding:0 10px;border-radius:7px;cursor:pointer;white-space:nowrap}
.dst-tab:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dst-tab[data-active="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600}
.dst-tab:focus-visible,.dst-btn:focus-visible,.dst-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dst-spacer{flex:1;min-width:8px}
.dst-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dst-btn{appearance:none;display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;height:26px;padding:0 9px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.dst-btn:hover{background:var(--dsw-alias-bg-layer-2)}
.dst-btn[data-variant="primary"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
.dst-btn[data-variant="ghost"]{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.dst-btn[data-variant="ghost"]:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dst-btn[data-variant="icon"]{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary);padding:0 5px}
.dst-btn[data-variant="icon"]:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dst-btn:disabled{opacity:.55;cursor:default}
.dst-input{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;height:26px;padding:0 8px;border-radius:7px;min-width:150px}
.dst-banner{flex:none;padding:6px 16px;font-size:11.5px;color:var(--dsw-alias-state-warn-primary);border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dst-banner[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.dst-body{flex:1;min-height:0;display:flex;overflow:hidden}
.dst-skills{width:38%;min-width:236px;max-width:460px;min-height:0;overflow:auto;border-right:1px solid var(--dsw-alias-border-l1);padding:6px 8px 16px;overscroll-behavior:contain}
.dst-tags{flex:1;min-width:0;min-height:0;overflow:auto;padding:14px 16px 24px;display:grid;grid-template-columns:repeat(auto-fill,minmax(212px,1fr));gap:12px;align-content:start;overscroll-behavior:contain}
.dst-section{display:flex;align-items:center;gap:8px;padding:8px 10px 6px;color:var(--dsw-alias-label-secondary);font-size:11px}
.dst-skill{display:flex;align-items:flex-start;gap:9px;padding:7px 9px;border-radius:7px;cursor:grab;user-select:none;transition:background .1s ease}
.dst-skill:hover{background:var(--dsw-alias-bg-layer-1)}
.dst-skill:active{cursor:grabbing}
.dst-skill[data-dragging="true"]{opacity:.45}
.dst-skill-main{min-width:0;flex:1}
.dst-skill-name{font-size:12.5px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-skill-desc{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:1px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.4}
.dst-minirow{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.dst-mini{font-size:10.5px;line-height:16px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis}
.dst-tagbox{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;min-height:120px;position:relative;transition:border-color .12s ease,box-shadow .12s ease,background .12s ease}
.dst-tagbox[data-over="true"]{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in oklab, var(--dsw-alias-brand-primary) 26%, transparent)}
.dst-tagbox[data-dupe="true"]{border-color:var(--dsw-alias-state-error-primary);background:color-mix(in oklab, var(--dsw-alias-state-error-primary) 7%, var(--dsw-alias-bg-layer-1));box-shadow:0 0 0 2px color-mix(in oklab, var(--dsw-alias-state-error-primary) 24%, transparent)}
.dst-tagbox[data-reorder-source="true"]{opacity:.45}
.dst-tagbox[data-insert="before"]::before,.dst-tagbox[data-insert="after"]::after{content:"";position:absolute;top:-2px;bottom:-2px;width:2px;border-radius:2px;background:var(--dsw-alias-brand-primary);pointer-events:none}
.dst-tagbox[data-insert="before"]::before{left:-7px}
.dst-tagbox[data-insert="after"]::after{right:-7px}
.dst-tagbox-head{display:flex;align-items:center;gap:6px;padding:7px 7px 7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:grab;user-select:none}
.dst-tagbox-head:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:8px}
.dst-tagbox-head:active{cursor:grabbing}
.dst-tagbox-head[data-editing="true"]{cursor:default}
.dst-tag-name{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-tag-rename{display:flex;align-items:center;gap:2px;flex:1;min-width:0}
.dst-tag-rename .dst-input{height:26px;min-width:0;width:100%;padding:0 6px;font-size:12px}
.dst-tag-error{font-size:11px;color:var(--dsw-alias-state-error-primary);padding:5px 9px 0;line-height:1.4}
.dst-tagbox-head .dst-btn[data-variant="icon"]{padding:0 4px;min-width:24px;min-height:24px;justify-content:center}
.dst-confirm{display:flex;flex-direction:column;gap:6px;margin:2px;padding:8px 9px;border-radius:8px;border:1px solid color-mix(in oklab, var(--dsw-alias-state-error-primary) 34%, var(--dsw-alias-border-l1));background:color-mix(in oklab, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1))}
.dst-confirm-title{display:flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:var(--dsw-alias-state-error-primary)}
.dst-confirm-note{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.45}
.dst-confirm-actions{display:flex;gap:6px;margin-top:1px}
.dst-confirm-actions .dst-btn{flex:1;justify-content:center}
.dst-btn[data-variant="danger"]{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:#fff}
.dst-btn[data-variant="danger"]:hover{background:color-mix(in oklab, var(--dsw-alias-state-error-primary) 86%, #000)}
.dst-tag-count{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:auto;white-space:nowrap;padding-right:2px}
.dst-tagbox-body{padding:6px;display:flex;flex-direction:column;gap:2px;flex:1}
.dst-tag-skill{display:flex;align-items:center;gap:6px;font-size:11.5px;padding:3px 5px;border-radius:6px}
.dst-tag-skill:hover{background:var(--dsw-alias-bg-layer-2)}
.dst-tag-skill span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dst-tag-skill button{margin-left:auto;opacity:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:2px;border-radius:4px;display:flex}
.dst-tag-skill:hover button,.dst-tag-skill button:focus-visible{opacity:1}
.dst-tag-skill button:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary)}
.dst-row-edit{margin-left:auto;align-self:center;flex:none;opacity:.45;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:2px;border-radius:4px;min-width:24px;min-height:24px;justify-content:center;display:flex}
.dst-row-edit:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dst-skill:hover .dst-row-edit,.dst-row-edit:focus-visible{opacity:1}
.dst-row-edit:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dst-empty{color:var(--dsw-alias-label-secondary);font-size:11.5px;padding:12px 10px;text-align:center;border:1px dashed var(--dsw-alias-border-l1);border-radius:8px;margin:6px}
.dst-hint{grid-column:1/-1;color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.6;padding:0 2px 2px;max-width:760px}
.dst-search{display:flex;align-items:center;gap:6px;margin:10px 2px 0;max-width:900px}
.dst-search .dst-input{flex:1;min-width:0;max-width:520px;height:28px}
.dst-ok{display:flex;flex-direction:column;gap:1px;margin:10px 2px 0;padding:7px 11px;border-radius:8px;font-size:11.5px;line-height:1.5;max-width:900px;color:var(--dsw-alias-label-primary);border:1px solid color-mix(in oklab, var(--dsw-alias-brand-primary) 34%, var(--dsw-alias-border-l1));background:color-mix(in oklab, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-layer-1))}
.dst-ok-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-catlist{display:flex;flex-direction:column;gap:6px;margin-top:10px;max-width:900px}
.dst-catrow{display:flex;align-items:flex-start;gap:10px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}
.dst-catrow[data-installed="true"]{border-color:color-mix(in oklab, var(--dsw-alias-brand-primary) 30%, var(--dsw-alias-border-l1))}
.dst-catrow-main{min-width:0;flex:1}
.dst-catrow-name{font-size:12.5px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-catrow-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dst-catrow-source{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:320px}
.dst-catrow-actions{display:flex;align-items:center;gap:6px;flex:none;align-self:center}
.dst-catrow .dst-tag-error{padding:4px 0 0}
.dst-pill{font-size:10.5px;line-height:17px;padding:0 7px;border-radius:999px;white-space:nowrap;color:var(--dsw-alias-label-primary);background:color-mix(in oklab, var(--dsw-alias-brand-primary) 14%, transparent)}
.dst-discover-error{margin-top:10px;max-width:900px;padding:7px 11px;border-radius:8px;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-state-error-primary);border:1px solid color-mix(in oklab, var(--dsw-alias-state-error-primary) 34%, var(--dsw-alias-border-l1));background:color-mix(in oklab, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1))}
.dst-discover-error .dst-btn{margin-left:8px}
.dst-discover{flex:1;min-height:0;display:flex;overflow:hidden}
.dst-pager{display:flex;align-items:center;justify-content:center;gap:10px;margin:12px 2px 4px}
.dst-pager-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;font-variant-numeric:tabular-nums}
.dst-discover-left{flex:1;min-width:0;min-height:0;overflow:auto;padding:12px 16px 24px;overscroll-behavior:contain}
.dst-discover-right{width:34%;min-width:220px;max-width:400px;min-height:0;overflow:auto;border-left:1px solid var(--dsw-alias-border-l1);padding:6px 10px 20px;overscroll-behavior:contain}
.dst-discover-left>.dst-hint{max-width:640px}
.dst-manage-hint{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5;padding:0 10px 6px}
.dst-manage{display:flex;flex-direction:column;gap:4px;padding:6px 9px;border-radius:7px}
.dst-manage:hover{background:var(--dsw-alias-bg-layer-1)}
.dst-manage[data-confirming="true"]{background:var(--dsw-alias-bg-layer-1)}
.dst-manage-head{display:flex;align-items:flex-start;gap:8px}
.dst-manage .dst-minirow{margin-top:3px}
.dst-manage .dst-confirm{margin-top:4px}
.dst-wslist{flex:1;min-height:0;overflow:auto;padding:12px 16px 24px;overscroll-behavior:contain}
.dst-wscol{display:flex;flex-direction:column;gap:10px;max-width:900px}
.dst-ws{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px}
.dst-ws-main{min-width:0}
.dst-ws-title{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-ws-path{font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
.dst-ws-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.dst-toggle{appearance:none;font:inherit;font-size:11px;line-height:20px;height:22px;padding:0 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.dst-toggle:hover{border-color:var(--dsw-alias-label-secondary);color:var(--dsw-alias-label-primary)}
.dst-toggle[data-on="true"]{border-color:var(--dsw-alias-brand-primary);background:color-mix(in oklab, var(--dsw-alias-brand-primary) 14%, transparent);color:var(--dsw-alias-label-primary);font-weight:600}
.dst-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dst-seat-anchor{display:inline-flex;min-width:54px;max-width:100%}
.dst-seat{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:min(100%,240px);min-height:28px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer}
.dst-seat[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.dst-seat:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dst-seat:disabled{cursor:default;color:var(--dsw-alias-label-quaternary)}
.dst-seat:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dst-seat-icon{flex:none;color:var(--dsw-alias-label-primary)}
.dst-seat-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dst-seat-chevron{flex:none;display:flex;color:var(--dsw-alias-label-caption)}
.dst-header-chip{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;max-width:210px}
.dst-header-chip:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dst-header-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`

    /* ------------------------------------------------------------------ */
    /* page pieces                                                        */
    /* ------------------------------------------------------------------ */

    function SkillRow({ skill, dragging, onDragStart, onDragEnd, t }) {
      const chips = namesOf(tagsOfSkill(skill.name))
      return h('div', {
        className: 'dst-skill',
        draggable: true,
        'data-dragging': dragging === skill.name,
        title: skill.description,
        onDragStart: event => onDragStart(event, skill.name),
        onDragEnd: () => onDragEnd(),
      },
      h('div', { className: 'dst-skill-main' },
        h('div', { className: 'dst-skill-name' }, skill.name),
        skill.description ? h('div', { className: 'dst-skill-desc' }, skill.description) : null,
        chips.length > 0
          ? h('div', { className: 'dst-minirow' }, chips.map(name => h('span', { key: name, className: 'dst-mini', title: name }, name)))
          : null))
    }

    /**
     * Inline rename shared by the tag box and the workspace page's tag row.
     * The page owns which tag is being edited, so opening one editor closes the
     * previous one. Enter or blur saves, Escape cancels; the name is validated
     * locally before the Host is asked, so a typo never costs a round trip.
     */
    function useTagRename(tag, t, { active, onRename, onStart, onEnd }) {
      const [draft, setDraft] = useState('')
      const [errorKey, setErrorKey] = useState('')
      const inputRef = useRef(null)
      /** Set when the user dismissed the field, so a late blur cannot save. */
      const cancelled = useRef(false)
      /** Blocks a second submit while the first request is in flight. */
      const saving = useRef(false)

      useEffect(() => {
        if (!active) return
        const input = inputRef.current
        if (input !== null) {
          input.focus()
          input.select()
        }
      }, [active])

      const begin = useCallback(() => {
        cancelled.current = false
        saving.current = false
        setDraft(tag.name)
        setErrorKey('')
        onStart()
      }, [onStart, tag.name])

      const cancel = useCallback(() => {
        // While a save is in flight the request will land anyway; refusing the
        // cancel is honest, whereas closing now would look like it was undone.
        if (saving.current) return
        cancelled.current = true
        setDraft('')
        setErrorKey('')
        onEnd()
      }, [onEnd])

      const commit = useCallback(async () => {
        if (!active || cancelled.current || saving.current) return
        const label = draft.trim()
        if (label === '') {
          setErrorKey('tag-empty')
          return
        }
        if (label === tag.name) {
          cancel()
          return
        }
        if ([...label].length > TAG_NAME_MAX) {
          setErrorKey('tag-too-long')
          return
        }
        const folded = label.normalize('NFC').toLowerCase()
        if (state.tags.some(other => other.id !== tag.id && other.name.normalize('NFC').toLowerCase() === folded)) {
          setErrorKey('tag-taken')
          return
        }
        setErrorKey('')
        saving.current = true
        let saved = false
        try {
          saved = await onRename(tag.id, label)
        } finally {
          saving.current = false
        }
        if (saved) {
          onEnd()
          return
        }
        // The Host refused the change: keep the editor open, quote its reason
        // inline when it is about the name, and put the caret back.
        if (lastFailure !== null && ERROR_TEXT_KEYS[lastFailure.noticeCode] !== undefined && lastFailure.noticeCode !== 'tag-missing' && lastFailure.noticeCode !== 'tag-unknown-op') {
          setErrorKey(lastFailure.noticeCode)
          // The editor already shows this sentence; drop the duplicate banner.
          patch({ notice: null, noticeCode: null })
        }
        const input = inputRef.current
        if (input !== null) input.focus()
      }, [active, cancel, draft, onEnd, onRename, tag.id, tag.name])

      return {
        active,
        errorKey,
        begin,
        cancel,
        commit,
        inputProps: {
          className: 'dst-input',
          ref: inputRef,
          value: draft,
          maxLength: TAG_INPUT_MAX,
          'aria-label': `${t('renameTag')} ${tag.name}`,
          placeholder: t('tagNamePlaceholder'),
          onChange: event => setDraft(event.target.value),
          onKeyDown: (event) => {
            // Never submit while an IME is composing (common for Chinese input).
            if (event.nativeEvent?.isComposing === true || event.isComposing === true) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void commit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              cancel()
            }
          },
          onBlur: () => { void commit() },
        },
        saveButton: h('button', {
          type: 'button',
          className: 'dst-btn',
          'data-variant': 'icon',
          title: t('renameSave'),
          'aria-label': t('renameSave'),
          onMouseDown: event => event.preventDefault(),
          onClick: () => { void commit() },
        }, h(IconCheck, { size: 12 })),
        cancelButton: h('button', {
          type: 'button',
          className: 'dst-btn',
          'data-variant': 'icon',
          title: t('cancel'),
          'aria-label': t('cancel'),
          onMouseDown: event => event.preventDefault(),
          onClick: cancel,
        }, h(IconClose, { size: 11 })),
      }
    }

    /** Localized text for a server error code, or `fallback` when unmapped. */
    function errorTextFor(code, fallback, t) {
      const key = ERROR_TEXT_KEYS[code]
      return key === undefined ? fallback : t(key)
    }

    /**
     * Why the ranking could not be read. A 404 means the Host half is older than
     * the page — reloading the plugin is the fix — while everything else is the
     * catalog or the network, which reloading the plugin would not change.
     */
    function rankingErrorText(t, failure) {
      if (failure === null) return t('leaderboardFailed')
      if (failure.status === 404) return t('leaderboardStale')
      if (failure.code === 'catalog-upstream') return t('catalogUpstream')
      if (failure.code === 'catalog-response') return t('leaderboardChanged')
      return t('leaderboardFailed')
    }

    /** Localized inline rename error, or `''` when the draft is fine. */
    function renameErrorText(rename, t) {
      return errorTextFor(rename.errorKey, '', t)
    }

    /** Whether a drag press started on a control, which must stay a click. */
    function hitsControl(target) {
      return target !== null && typeof target?.closest === 'function' && target.closest('button, input') !== null
    }

    function TagBox({ tag, dragging, reorderId, editing, confirming, onDrop, onRemoveSkill, onRename, onDelete, onEditStart, onEditEnd, onConfirmStart, onConfirmEnd, onReorderStart, onReorderEnd, onReorder, onNudge, t }) {
      const members = useMemo(
        () => Object.entries(state.skillTags)
          .filter(([, ids]) => ids.includes(tag.id))
          .map(([name]) => name)
          .sort((a, b) => a.localeCompare(b)),
        [state.skillTags, tag.id],
      )
      const workspaceCount = useMemo(
        () => Object.values(state.workspaceTags).filter(ids => ids.includes(tag.id)).length,
        [state.workspaceTags, tag.id],
      )
      const dupe = dragging !== null && members.includes(dragging)
      const [over, setOver] = useState(false)
      const [insert, setInsert] = useState(null)
      const headRef = useRef(null)
      const wasEditing = useRef(false)
      const startEdit = useCallback(() => onEditStart(tag.id), [onEditStart, tag.id])
      const stopEdit = useCallback(() => onEditEnd(tag.id), [onEditEnd, tag.id])
      const rename = useTagRename(tag, t, { active: editing, onRename, onStart: startEdit, onEnd: stopEdit })
      const source = reorderId === tag.id
      const inserting = reorderId !== null && !source ? insert : null
      const errorText = renameErrorText(rename, t)

      // A cancelled drag fires dragend without dragleave; drop the leftover
      // highlight so the next drag does not start with a stale indicator.
      useEffect(() => {
        if (reorderId === null) setInsert(null)
      }, [reorderId])
      useEffect(() => {
        if (dragging === null) setOver(false)
      }, [dragging])
      // Return keyboard focus to the header after the editor closes.
      useEffect(() => {
        if (wasEditing.current && !rename.active && headRef.current !== null) headRef.current.focus()
        wasEditing.current = rename.active
      }, [rename.active])

      const beginDelete = () => onConfirmStart(tag.id)
      const confirmDelete = () => {
        onConfirmEnd(tag.id)
        onDelete(tag.id)
      }

      return h('div', {
        className: 'dst-tagbox',
        'data-over': over && !dupe,
        'data-dupe': dupe && over,
        'data-reorder-source': source,
        'data-insert': inserting,
        onDragOver: (event) => {
          if (reorderId !== null) {
            if (source) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            const rect = event.currentTarget.getBoundingClientRect()
            setInsert(event.clientX > rect.left + rect.width / 2 ? 'after' : 'before')
            return
          }
          if (dragging === null) return
          if (dupe) {
            event.dataTransfer.dropEffect = 'none'
            setOver(true)
            return
          }
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setOver(true)
        },
        onDragLeave: (event) => {
          // Moving between the box's own children is not leaving the box.
          if (event.currentTarget.contains(event.relatedTarget)) return
          setOver(false)
          setInsert(null)
        },
        onDrop: (event) => {
          if (reorderId !== null) {
            const side = insert ?? 'before'
            setInsert(null)
            if (source) return
            event.preventDefault()
            onReorder(reorderId, tag.id, side)
            return
          }
          setOver(false)
          if (dragging === null || dupe) return
          event.preventDefault()
          onDrop(tag.id, dragging)
        },
      },
      h('div', {
        ref: headRef,
        className: 'dst-tagbox-head',
        'data-editing': rename.active,
        draggable: !rename.active,
        tabIndex: 0,
        title: rename.active ? undefined : t('reorderHint'),
        'aria-label': `${tag.name} — ${t('reorderHint')}`,
        onKeyDown: (event) => {
          if (event.target !== event.currentTarget || !event.altKey) return
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          onNudge(tag.id, event.key === 'ArrowLeft' ? -1 : 1)
        },
        onDragStart: (event) => {
          if (rename.active || hitsControl(event.target)) {
            event.preventDefault()
            return
          }
          onReorderStart(event, tag.id)
        },
        onDragEnd: () => onReorderEnd(),
      },
        h(IconTag, { size: 13 }),
        rename.active
          ? h('div', { className: 'dst-tag-rename' },
              h('input', rename.inputProps),
              rename.saveButton,
              rename.cancelButton)
          : h('span', {
              className: 'dst-tag-name',
              title: `${tag.name} — ${t('renameHint')}`,
              onDoubleClick: rename.begin,
            }, tag.name),
        rename.active
          ? null
          : h('span', { className: 'dst-tag-count' }, dupe ? t('already') : t('skillCount', { n: members.length })),
        rename.active
          ? null
          : h('button', {
              type: 'button',
              className: 'dst-btn',
              'data-variant': 'icon',
              title: t('renameTag'),
              'aria-label': `${t('renameTag')} ${tag.name}`,
              onClick: rename.begin,
            }, h(IconPencil, { size: 12 })),
        rename.active
          ? null
          : h('button', {
              type: 'button',
              className: 'dst-btn',
              'data-variant': 'icon',
              title: t('deleteTag'),
              'aria-label': `${t('deleteTag')} ${tag.name}`,
              onClick: beginDelete,
            }, h(IconTrash, { size: 13 }))),
      errorText !== ''
        ? h('div', { className: 'dst-tag-error', role: 'alert' }, errorText)
        : null,
      h('div', { className: 'dst-tagbox-body' },
        confirming
          ? h('div', {
              className: 'dst-confirm',
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                onConfirmEnd(tag.id)
              },
            },
            h('div', { className: 'dst-confirm-title' }, h(IconWarning, { size: 13 }), h('span', null, t('deleteConfirmTitle', { name: tag.name }))),
            h('div', { className: 'dst-confirm-note' }, members.length === 0 && workspaceCount === 0
              ? t('deleteConfirmEmpty')
              : t('deleteConfirmBody', { skills: members.length, workspaces: workspaceCount })),
            h('div', { className: 'dst-confirm-actions' },
              h('button', {
                type: 'button',
                className: 'dst-btn',
                'data-variant': 'danger',
                onClick: confirmDelete,
              }, t('deleteConfirm')),
              h('button', {
                type: 'button',
                className: 'dst-btn',
                autoFocus: true,
                onClick: () => onConfirmEnd(tag.id),
              }, t('cancel'))))
          : (members.length === 0
              ? h('div', { className: 'dst-empty' }, dupe ? t('already') : t('dropHere'))
              : members.map(name => h('div', { key: name, className: 'dst-tag-skill' },
                  h(IconTag, { size: 11 }),
                  h('span', { title: name }, name),
                  h('button', {
                    type: 'button',
                    title: t('removeFromTag'),
                    'aria-label': `${t('removeFromTag')} ${name}`,
                    onClick: () => onRemoveSkill(name, tag.id),
                  }, h(IconClose, { size: 10 })))))))
    }

    function TagRow({ tag, dragging, editing, onDragStart, onDragEnd, onEditStart, onEditEnd, onRename, t }) {
      const count = Object.entries(state.workspaceTags).filter(([, ids]) => ids.includes(tag.id)).length
      const pencilRef = useRef(null)
      const wasEditing = useRef(false)
      const startEdit = useCallback(() => onEditStart(tag.id), [onEditStart, tag.id])
      const stopEdit = useCallback(() => onEditEnd(tag.id), [onEditEnd, tag.id])
      const rename = useTagRename(tag, t, { active: editing, onRename, onStart: startEdit, onEnd: stopEdit })
      const errorText = renameErrorText(rename, t)

      useEffect(() => {
        if (wasEditing.current && !rename.active && pencilRef.current !== null) pencilRef.current.focus()
        wasEditing.current = rename.active
      }, [rename.active])

      return h('div', {
        className: 'dst-skill',
        draggable: !rename.active,
        'data-dragging': dragging === tag.id,
        onDragStart: (event) => {
          if (rename.active || hitsControl(event.target)) {
            event.preventDefault()
            return
          }
          onDragStart(event, tag.id)
        },
        onDragEnd: () => onDragEnd(),
      },
      h(IconTag, { size: 13 }),
      h('div', { className: 'dst-skill-main' },
        rename.active
          ? h('div', { className: 'dst-tag-rename' },
              h('input', rename.inputProps),
              rename.saveButton,
              rename.cancelButton)
          : h('div', {
              className: 'dst-skill-name',
              style: { fontFamily: 'inherit' },
              title: `${tag.name} — ${t('renameHint')}`,
              onDoubleClick: rename.begin,
            }, tag.name),
        errorText !== ''
          ? h('div', { className: 'dst-tag-error', role: 'alert' }, errorText)
          : h('div', { className: 'dst-skill-desc' }, t('wsUseCount', { n: count }))),
      rename.active
        ? null
        : h('button', {
            ref: pencilRef,
            type: 'button',
            className: 'dst-row-edit',
            title: t('renameTag'),
            'aria-label': `${t('renameTag')} ${tag.name}`,
            onClick: rename.begin,
          }, h(IconPencil, { size: 12 })))
    }

    /**
     * One skills.sh hit. The identity is the upstream `owner/repo` plus its
     * `skillId`; the displayed name is only a label, so an overwrite names both
     * halves rather than trusting what the row shows.
     */
    function CatalogRow({ row, t, installed, busy, confirming, errorText, onInstall, onOverwrite, onCancel }) {
      const action = busy
        ? h('button', { type: 'button', className: 'dst-btn', disabled: true, 'aria-busy': true }, t('installing'))
        : confirming
          ? [
              h('button', {
                key: 'overwrite',
                type: 'button',
                className: 'dst-btn',
                'data-variant': 'danger',
                onClick: onOverwrite,
              }, t('overwrite')),
              h('button', {
                key: 'cancel',
                type: 'button',
                className: 'dst-btn',
                'data-variant': 'ghost',
                onClick: onCancel,
              }, t('cancel')),
            ]
          : h('button', {
              type: 'button',
              className: 'dst-btn',
              'data-variant': installed ? 'ghost' : 'primary',
              onClick: onInstall,
            }, h(IconDownload, {}), installed ? t('reinstall') : t('install'))
      return h('div', { className: 'dst-catrow', 'data-installed': installed },
        h('div', { className: 'dst-catrow-main' },
          h('div', { className: 'dst-catrow-name', title: row.name }, row.name),
          h('div', { className: 'dst-catrow-meta' },
            h('span', { className: 'dst-catrow-source', title: row.source }, row.source),
            typeof row.installs === 'number' ? h('span', null, t('installsCount', { n: row.installs.toLocaleString() })) : null,
            installed ? h('span', { className: 'dst-pill' }, t('installedTag')) : null),
          errorText === null ? null : h('div', { className: 'dst-tag-error', role: 'alert' }, errorText)),
        h('div', { className: 'dst-catrow-actions' }, action))
    }

    /** Which layer a skill comes from, as a dictionary key. */
    function skillSourceKey(skill) {
      if (skill.removable === true) return 'sourceUser'
      const source = typeof skill.source === 'string' ? skill.source : ''
      if (source.startsWith('project')) return 'sourceProject'
      if (source === 'user-agents') return 'sourceShared'
      if (source === 'bundled') return 'sourceBundled'
      if (source === 'runtime') return 'sourceRuntime'
      return 'sourceOther'
    }

    /**
     * One skill that already exists in this profile, in the Discover tab's right
     * pane. Delete is offered only for a skill the Host marked removable, and it
     * always asks first: the directory is removed for good.
     */
    function ManagedSkillRow({ skill, t, confirming, busy, errorText, onAskDelete, onCancel, onConfirm }) {
      return h('div', { className: 'dst-manage', 'data-confirming': confirming },
        h('div', { className: 'dst-manage-head' },
          h('div', { className: 'dst-skill-main' },
            h('div', { className: 'dst-skill-name' }, skill.name),
            h('div', { className: 'dst-minirow' },
              h('span', { className: 'dst-mini', title: skill.path ?? '' }, t(skillSourceKey(skill))),
              skill.removable === true ? null : h('span', { className: 'dst-mini' }, t('cannotDelete')))),
          skill.removable === true
            ? h('button', {
                type: 'button',
                className: 'dst-btn',
                'data-variant': 'icon',
                title: t('deleteSkill'),
                'aria-label': `${t('deleteSkill')} ${skill.name}`,
                disabled: busy,
                onClick: onAskDelete,
              }, h(IconTrash, { size: 13 }))
            : null),
        errorText === null ? null : h('div', { className: 'dst-tag-error', role: 'alert' }, errorText),
        confirming
          ? h('div', { className: 'dst-confirm' },
              h('div', { className: 'dst-confirm-title' }, h(IconWarning, { size: 13 }), h('span', null, t('deleteSkillTitle', { name: skill.name }))),
              h('div', { className: 'dst-confirm-note' }, t('deleteSkillBody', { path: skill.path ?? '' })),
              h('div', { className: 'dst-confirm-actions' },
                h('button', {
                  type: 'button',
                  className: 'dst-btn',
                  'data-variant': 'danger',
                  disabled: busy,
                  onClick: onConfirm,
                }, busy ? t('deleting') : t('deleteConfirm')),
                h('button', {
                  type: 'button',
                  className: 'dst-btn',
                  disabled: busy,
                  onClick: onCancel,
                }, t('cancel'))))
          : null)
    }

    function WorkspaceBox({ workspace, draggingTag, onDropTag, onRemoveTag, t }) {
      const ids = workspaceTagIds(workspace.workspaceId)
      const dupe = draggingTag !== null && ids.includes(draggingTag)
      const [over, setOver] = useState(false)
      return h('div', {
        className: 'dst-tagbox',
        'data-over': over && !dupe,
        'data-dupe': dupe && over,
        onDragOver: (event) => {
          if (draggingTag === null) return
          if (dupe) {
            event.dataTransfer.dropEffect = 'none'
            setOver(true)
            return
          }
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setOver(true)
        },
        onDragLeave: (event) => {
          // Moving across the box's own children is not leaving the box.
          if (event.currentTarget.contains(event.relatedTarget)) return
          setOver(false)
        },
        onDrop: (event) => {
          setOver(false)
          if (draggingTag === null || dupe) return
          event.preventDefault()
          onDropTag(workspace.workspaceId, draggingTag)
        },
      },
      h('div', { className: 'dst-tagbox-head' },
        h('span', { className: 'dst-tag-name', title: workspace.path }, workspace.title || workspace.path),
        h('span', { className: 'dst-tag-count' }, dupe ? t('already') : t('wsTagCount', { n: ids.length }))),
      h('div', { className: 'dst-tagbox-body' },
        h('div', { className: 'dst-ws-path', style: { padding: '0 5px 5px' } }, workspace.path),
        ids.length === 0
          ? h('div', { className: 'dst-empty' }, dupe ? t('already') : t('dropTagHere'))
          : namesOf(ids).map(name => {
              const tag = state.tags.find(candidate => candidate.name === name)
              return h('div', { key: name, className: 'dst-tag-skill' },
                h(IconTag, { size: 11 }),
                h('span', { title: name }, name),
                h('button', {
                  type: 'button',
                  title: t('removeFromTag'),
                  'aria-label': `${t('removeFromTag')} ${name}`,
                  onClick: () => { if (tag !== undefined) onRemoveTag(workspace.workspaceId, tag.id) },
                }, h(IconClose, { size: 10 })))
            })))
    }

    function SkillTagsPage(props) {
      const t = props.t ?? ((key) => key)
      const app = useAppState()
      const useWs = props.useWorkspaces ?? (selector => selector({ items: [] }))
      const selectItems = useCallback(value => value.items, [])
      const workspaceItems = useWs(selectItems) ?? []
      const useInfo = props.usePanelInfo ?? (selector => selector({ activePanelId: null }))
      const activePanel = useInfo(value => value.activePanelId)

      const [dragging, setDragging] = useState(null)
      const [draggingTag, setDraggingTag] = useState(null)
      /** Tag being dragged by its header to reorder the grid; null when idle. */
      const [reordering, setReordering] = useState(null)
      /** Tag whose name is being edited; only one editor may be open. */
      const [editingId, setEditingId] = useState(null)
      /** Tag whose delete confirmation is open; only one may be open. */
      const [confirmingId, setConfirmingId] = useState(null)
      const [creating, setCreating] = useState(false)
      const [draft, setDraft] = useState('')
      const inputRef = useRef(null)
      /* ---- skills.sh catalog (the Discover tab) ------------------------- */
      const [query, setQuery] = useState('')
      /** `null` until a search ran; `[]` is a real "nothing matched". */
      const [results, setResults] = useState(null)
      const [searching, setSearching] = useState(false)
      const [searchError, setSearchError] = useState(null)
      /** Row whose download is in flight; its button reports progress. */
      const [installingId, setInstallingId] = useState(null)
      /** Row that answered "the name is taken" and now waits for an overwrite. */
      const [overwriteId, setOverwriteId] = useState(null)
      const [rowFailure, setRowFailure] = useState(null)
      /** The last successful download, reported above the results. */
      const [installedNote, setInstalledNote] = useState(null)
      /** The all-time install ranking shown before a search. */
      const [ranking, setRanking] = useState(null)
      const [rankingState, setRankingState] = useState('idle')
      const [rankingError, setRankingError] = useState(null)
      /** Zero-based page of the ranking; reset whenever it is read again. */
      const [rankPage, setRankPage] = useState(0)
      /** Skill whose delete confirmation is open, and whether it is running. */
      const [removingId, setRemovingId] = useState(null)
      const [removingBusy, setRemovingBusy] = useState(false)
      const [removeFailure, setRemoveFailure] = useState(null)

      useEffect(() => { void refresh() }, [])
      useEffect(() => {
        if (activePanel === PANEL_ID) void refresh()
      }, [activePanel])
      useEffect(() => {
        if (creating && inputRef.current) inputRef.current.focus()
      }, [creating])
      // A server-reported notice is a reply to one rejected edit; retire it so
      // an old reason cannot linger over later, successful work.
      useEffect(() => {
        if (app.notice === null) return undefined
        const timer = window.setTimeout(() => { patch({ notice: null, noticeCode: null }) }, 6000)
        return () => window.clearTimeout(timer)
      }, [app.notice, app.noticeAttempt])
      // One confirmation surface at a time, dismissed by a click elsewhere.
      useEffect(() => {
        if (confirmingId === null) return undefined
        const close = (event) => {
          if (event.target instanceof Element && event.target.closest('.dst-confirm') !== null) return
          setConfirmingId(null)
        }
        window.addEventListener('pointerdown', close, true)
        return () => window.removeEventListener('pointerdown', close, true)
      }, [confirmingId])

      const startDrag = useCallback((event, name) => {
        setDragging(name)
        event.dataTransfer.effectAllowed = 'copy'
        try { event.dataTransfer.setData('text/plain', name) } catch { /* Safari */ }
      }, [])
      const endDrag = useCallback(() => setDragging(null), [])
      const startTagDrag = useCallback((event, tagId) => {
        setDraggingTag(tagId)
        event.dataTransfer.effectAllowed = 'copy'
        try { event.dataTransfer.setData('text/plain', tagId) } catch { /* Safari */ }
      }, [])
      const endTagDrag = useCallback(() => setDraggingTag(null), [])
      const startReorder = useCallback((event, tagId) => {
        setReordering(tagId)
        event.dataTransfer.effectAllowed = 'move'
        try { event.dataTransfer.setData('text/plain', tagId) } catch { /* Safari */ }
      }, [])
      const endReorder = useCallback(() => setReordering(null), [])
      const startEdit = useCallback((tagId) => {
        setConfirmingId(null)
        setEditingId(tagId)
      }, [])
      const finishEdit = useCallback((tagId) => {
        setEditingId(current => current === tagId ? null : current)
      }, [])
      const startConfirm = useCallback((tagId) => {
        setEditingId(null)
        setConfirmingId(tagId)
      }, [])
      const finishConfirm = useCallback((tagId) => {
        setConfirmingId(current => current === tagId ? null : current)
      }, [])
      /** Keyboard reorder: Alt+Left/Right moves the focused tag one slot. */
      const nudgeTag = useCallback((tagId, delta) => {
        const ids = state.tags.map(tag => tag.id)
        const index = ids.indexOf(tagId)
        const target = index + delta
        if (index < 0 || target < 0 || target >= ids.length) return
        const before = delta < 0 ? ids[index - 1] : (ids[index + 2] ?? '')
        void moveTag(tagId, before)
      }, [])
      /**
       * Place the dragged tag before/after the tag it was dropped on. The Host
       * receives "place this tag in front of that id", so a concurrent edit
       * cannot produce an out-of-range index.
       */
      const moveTagTo = useCallback((sourceId, targetId, side) => {
        setReordering(null)
        if (sourceId === targetId) return
        const rest = state.tags.map(tag => tag.id).filter(id => id !== sourceId)
        const index = rest.indexOf(targetId)
        if (index < 0) return
        const before = side === 'after' ? (rest[index + 1] ?? '') : targetId
        void moveTag(sourceId, before)
      }, [])
      const dropTagOnWorkspace = useCallback((workspaceId, tagId) => {
        const current = workspaceTagIds(workspaceId)
        if (current.includes(tagId)) return
        void setWorkspaceTags(workspaceId, [...current, tagId])
      }, [])
      const removeTagFromWorkspace = useCallback((workspaceId, tagId) => {
        void setWorkspaceTags(workspaceId, workspaceTagIds(workspaceId).filter(id => id !== tagId))
      }, [])

      const addToTag = useCallback((tagId, skill) => {
        const ids = tagsOfSkill(skill)
        if (ids.includes(tagId)) return
        void setSkillTags(skill, [...ids, tagId])
      }, [])
      const removeFromTag = useCallback((skill, tagId) => {
        void setSkillTags(skill, tagsOfSkill(skill).filter(id => id !== tagId))
      }, [])

      const runSearch = useCallback(async (raw) => {
        const text = raw.trim()
        // The catalog itself rejects shorter queries, so never send them.
        if (text.length < 2) return
        setSearching(true)
        setSearchError(null)
        setRowFailure(null)
        setOverwriteId(null)
        try {
          const value = await request(`/catalog?q=${encodeURIComponent(text)}`)
          setResults(Array.isArray(value.skills) ? value.skills : [])
        } catch (error) {
          setSearchError(errorTextFor(error?.code, String(error?.message ?? error), t))
          setResults([])
        } finally {
          setSearching(false)
        }
      }, [t])

      const installRow = useCallback(async (row, overwrite) => {
        setInstallingId(row.id)
        setOverwriteId(null)
        setRowFailure(null)
        try {
          const value = await request('/catalog/install', {
            source: row.source,
            skillId: row.skillId,
            overwrite: overwrite === true,
          })
          adopt(value)
          const install = value.install ?? {}
          setInstalledNote({ name: install.name ?? row.name, path: install.path ?? '' })
          setResults(current => (current ?? []).map(item => (item.id === row.id ? { ...item, installed: true } : item)))
          // Skill discovery invalidates asynchronously after the directory
          // changes; one more read shortly after is what makes the new skill
          // appear without the user pressing Refresh.
          window.setTimeout(() => { void refresh() }, 900)
        } catch (error) {
          const code = typeof error?.code === 'string' ? error.code : null
          if (code === 'catalog-exists') setOverwriteId(row.id)
          setRowFailure({ id: row.id, text: errorTextFor(code, String(error?.message ?? error), t) })
        } finally {
          setInstallingId(null)
        }
      }, [t])

      /** Whether this profile already downloaded this exact catalog entry. */
      const isInstalled = useCallback((row) => {
        if (row.installed === true) return true
        return Object.values(app.installs ?? {}).some(record => record.source === row.source && record.skillId === row.skillId)
      }, [app.installs])

      const loadRanking = useCallback(async (force) => {
        setRankingState('loading')
        setRankingError(null)
        try {
          const value = await request(`/leaderboard${force === true ? '?refresh=1' : ''}`)
          setRanking(Array.isArray(value.skills) ? value.skills : [])
          setRankPage(0)
          setRankingState('ready')
        } catch (error) {
          // Say which failure it was: a Host too old for this route and a
          // catalog that cannot be read need different actions.
          setRankingError({
            code: typeof error?.code === 'string' ? error.code : null,
            status: typeof error?.status === 'number' ? error.status : null,
            message: String(error?.message ?? error),
          })
          setRankingState('error')
        }
      }, [])

      const removeSkill = useCallback(async (skill) => {
        setRemovingBusy(true)
        setRemoveFailure(null)
        try {
          const value = await request('/skills/delete', { name: skill.name })
          adopt(value)
          setRemovingId(null)
          // A download note about the skill just removed would be stale.
          setInstalledNote(current => (current !== null && current.name === skill.name ? null : current))
          // Skill discovery invalidates asynchronously; confirm with one more read.
          window.setTimeout(() => { void refresh() }, 900)
        } catch (error) {
          setRemoveFailure({ id: skill.name, text: errorTextFor(error?.code, String(error?.message ?? error), t) })
        } finally {
          setRemovingBusy(false)
        }
      }, [t])

      const submitDraft = useCallback(async () => {
        const name = draft.trim()
        if (name === '') { setCreating(false); return }
        if (state.tags.some(tag => tag.name.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase())) {
          patch({ notice: t('nameTaken') })
          return
        }
        if (await createTag(name)) {
          setDraft('')
          setCreating(false)
        }
      }, [draft, t])

      const tab = app.tab === 'workspaces' || app.tab === 'discover' ? app.tab : 'skills'
      const setTab = (next) => patch({ tab: next })
      // The ranking is one page fetch, so it is read when the tab is first
      // opened rather than with every snapshot.
      useEffect(() => {
        if (tab !== 'discover' || rankingState !== 'idle') return
        void loadRanking(false)
      }, [tab, rankingState, loadRanking])
      const skills = app.skills
      const busy = app.status === 'loading'
      const noticeText = errorTextFor(app.noticeCode, app.notice, t)

      const controls = creating
        ? [
                h('input', {
                  key: 'draft',
                  ref: inputRef,
                  className: 'dst-input',
                  value: draft,
                  maxLength: TAG_INPUT_MAX,
                  placeholder: t('tagNamePlaceholder'),
                  onChange: event => setDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.nativeEvent?.isComposing === true || event.isComposing === true) return
                    if (event.key === 'Enter') { event.preventDefault(); void submitDraft() }
                    if (event.key === 'Escape') { event.preventDefault(); setCreating(false); setDraft('') }
                  },
                }),
                h('button', {
                  key: 'create',
                  type: 'button',
                  className: 'dst-btn',
                  'data-variant': 'primary',
                  onClick: () => { void submitDraft() },
                }, t('create')),
                h('button', {
                  key: 'cancel',
                  type: 'button',
                  className: 'dst-btn',
                  'data-variant': 'ghost',
                  onClick: () => { setCreating(false); setDraft('') },
                }, t('cancel')),
              ]
        : h('button', {
            key: 'new',
            type: 'button',
            className: 'dst-btn',
            'data-variant': 'primary',
            onClick: () => setCreating(true),
          }, h(IconPlus, {}), t('newTag'))

      const refreshButton = h('button', {
        key: 'refresh',
        type: 'button',
        className: 'dst-btn',
        'data-variant': 'ghost',
        disabled: busy,
        title: t('refresh'),
        onClick: () => { void refresh() },
      }, h(IconRefresh, {}), busy ? t('loading') : t('refresh'))

      const skillColumn = h('div', { className: 'dst-skills', key: 'skills' },
        h('div', { className: 'dst-section' },
          h(IconTag, { size: 12 }),
          h('span', null, t('skillTotal', { n: skills.length }))),
        skills.length === 0
          ? h('div', { className: 'dst-empty' }, t('emptySkills'))
          : skills.map(skill => h(SkillRow, {
              key: skill.name,
              skill,
              t,
              dragging,
              onDragStart: startDrag,
              onDragEnd: endDrag,
            })))

      const tagColumn = h('div', { className: 'dst-tags', key: 'tags' },
        h('div', { className: 'dst-hint' }, t('skillsHint')),
        app.tags.length === 0
          ? h('div', { className: 'dst-empty', style: { gridColumn: '1/-1' } }, t('emptyTags'))
          : app.tags.map(tag => h(TagBox, {
              key: tag.id,
              tag,
              t,
              dragging,
              reorderId: reordering,
              editing: editingId === tag.id,
              confirming: confirmingId === tag.id,
              onDrop: addToTag,
              onRemoveSkill: removeFromTag,
              onRename: renameTag,
              onDelete: id => { void deleteTag(id) },
              onEditStart: startEdit,
              onEditEnd: finishEdit,
              onConfirmStart: startConfirm,
              onConfirmEnd: finishConfirm,
              onReorderStart: startReorder,
              onReorderEnd: endReorder,
              onReorder: moveTagTo,
              onNudge: nudgeTag,
            })))

      const tagColumnForWorkspaces = h('div', { className: 'dst-skills', key: 'tags' },
        h('div', { className: 'dst-section' },
          h(IconTag, { size: 12 }),
          h('span', null, t('tagTotal', { n: app.tags.length }))),
        app.tags.length === 0
          ? h('div', { className: 'dst-empty' }, t('emptyTags'))
          : app.tags.map(tag => h(TagRow, {
              key: tag.id,
              tag,
              t,
              dragging: draggingTag,
              editing: editingId === tag.id,
              onDragStart: startTagDrag,
              onDragEnd: endTagDrag,
              onRename: renameTag,
              onEditStart: startEdit,
              onEditEnd: finishEdit,
            })))

      const workspaceGrid = h('div', { className: 'dst-tags', key: 'workspaces' },
        h('div', { className: 'dst-hint' }, t('workspacesHint')),
        workspaceItems.length === 0
          ? h('div', { className: 'dst-empty', style: { gridColumn: '1/-1' } }, t('noWorkspaces'))
          : workspaceItems.map(workspace => h(WorkspaceBox, {
              key: workspace.workspaceId,
              workspace,
              t,
              draggingTag,
              onDropTag: dropTagOnWorkspace,
              onRemoveTag: removeTagFromWorkspace,
            })))

      const workspaceColumn = h('div', { className: 'dst-body' }, [tagColumnForWorkspaces, workspaceGrid])

      /** The download already shows up in the refreshed catalog. */
      const installedVisible = installedNote === null
        || app.skills.some(skill => skill.name === installedNote.name)

      /**
       * One catalog row, shared by the search results and the ranking, so a
       * row's download state is the same whichever list it came from.
       */
      const catalogRow = (row) => {
        const installed = isInstalled(row)
        const failure = rowFailure !== null && rowFailure.id === row.id ? rowFailure.text : null
        return h(CatalogRow, {
          key: row.id,
          row,
          t,
          installed,
          busy: installingId === row.id,
          confirming: overwriteId === row.id,
          errorText: failure,
          // A row we know is installed can still have been edited locally, so
          // re-downloading asks first instead of replacing files on one click.
          onInstall: () => {
            if (!installed) {
              void installRow(row, false)
              return
            }
            setRowFailure({ id: row.id, text: t('catalogExists') })
            setOverwriteId(row.id)
          },
          onOverwrite: () => { void installRow(row, true) },
          onCancel: () => { setOverwriteId(null); setRowFailure(null) },
        })
      }

      /** The left pane, so paging can return the list to its first row. */
      const rankPaneRef = useRef(null)
      /** Ranking page count; at least one, so the pager arithmetic stays simple. */
      const rankPages = ranking === null ? 1 : Math.max(1, Math.ceil(ranking.length / RANKING_PAGE_SIZE))
      const rankShown = Math.min(rankPage, rankPages - 1)
      const rankRows = ranking === null
        ? []
        : ranking.slice(rankShown * RANKING_PAGE_SIZE, (rankShown + 1) * RANKING_PAGE_SIZE)

      const goToRankPage = (next) => {
        const clamped = Math.min(Math.max(next, 0), rankPages - 1)
        if (clamped === rankShown) return
        setRankPage(clamped)
        // The list is above the pager, so bring the top of the pane back.
        if (rankPaneRef.current !== null) rankPaneRef.current.scrollTop = 0
      }

      const rankingPager = rankPages <= 1
        ? null
        : h('div', { className: 'dst-pager' },
            h('button', {
              type: 'button',
              className: 'dst-btn',
              'data-variant': 'ghost',
              disabled: rankShown === 0,
              onClick: () => goToRankPage(rankShown - 1),
            }, t('pagePrev')),
            h('span', { className: 'dst-pager-label' }, t('pageOf', { page: rankShown + 1, total: rankPages })),
            h('button', {
              type: 'button',
              className: 'dst-btn',
              'data-variant': 'ghost',
              disabled: rankShown >= rankPages - 1,
              onClick: () => goToRankPage(rankShown + 1),
            }, t('pageNext')))

      const rankingBody = (rankingState === 'idle' || rankingState === 'loading') && ranking === null
        ? h('div', { className: 'dst-empty' }, t('leaderboardLoading'))
        : rankingState === 'error'
          ? h('div', { className: 'dst-discover-error', role: 'alert' },
              h('span', null, rankingErrorText(t, rankingError)),
              h('button', {
                type: 'button',
                className: 'dst-btn',
                'data-variant': 'ghost',
                onClick: () => { void loadRanking(true) },
              }, t('leaderboardRetry')))
          : (ranking === null || ranking.length === 0
              ? h('div', { className: 'dst-empty' }, t('leaderboardEmpty'))
              : h(React.Fragment, null,
                  h('div', { className: 'dst-catlist' }, rankRows.map(catalogRow)),
                  rankingPager))

      const leftPane = h('div', { className: 'dst-discover-left', key: 'left', ref: rankPaneRef },
        h('div', { className: 'dst-hint' }, t('discoverHint')),
        h('div', { className: 'dst-search' },
          h('input', {
            className: 'dst-input',
            type: 'search',
            value: query,
            maxLength: 100,
            placeholder: t('searchPlaceholder'),
            'aria-label': t('searchPlaceholder'),
            onChange: event => setQuery(event.target.value),
            onKeyDown: (event) => {
              // Never search while an IME is composing (common for Chinese input).
              if (event.nativeEvent?.isComposing === true || event.isComposing === true) return
              if (event.key !== 'Enter') return
              event.preventDefault()
              void runSearch(query)
            },
          }),
          h('button', {
            type: 'button',
            className: 'dst-btn',
            'data-variant': 'primary',
            disabled: searching || query.trim().length < 2,
            onClick: () => { void runSearch(query) },
          }, h(IconSearch, {}), searching ? t('searching') : t('search'))),
        installedNote === null
          ? null
          : h('div', { className: 'dst-ok', role: 'status' },
              h('span', null, t('installedNote', { name: installedNote.name })),
              // Skill discovery invalidates asynchronously: say so plainly when
              // the refreshed list still does not show what was just written.
              h('span', null, installedVisible ? t('installedHint') : t('installStale')),
              installedNote.path === '' ? null : h('span', { className: 'dst-ok-path', title: installedNote.path }, installedNote.path)),
        searchError === null
          ? null
          : h('div', { className: 'dst-discover-error', role: 'alert' }, searchError),
        results === null
          ? h(React.Fragment, null,
              h('div', { className: 'dst-section' },
                h(IconDownload, { size: 12 }),
                h('span', null, t('leaderboardTitle')),
                ranking === null || ranking.length === 0 ? null : h('span', { className: 'dst-meta' }, t('leaderboardCount', { n: ranking.length })),
                h('div', { className: 'dst-spacer' }),
                h('button', {
                  type: 'button',
                  className: 'dst-btn',
                  'data-variant': 'ghost',
                  disabled: rankingState === 'loading',
                  title: t('leaderboardTitle'),
                  onClick: () => { void loadRanking(true) },
                }, h(IconRefresh, {}), rankingState === 'loading' ? t('loading') : t('refresh'))),
              rankingBody)
          : h(React.Fragment, null,
              h('div', { className: 'dst-section' },
                h('span', null, t('searchResults', { n: results.length })),
                h('div', { className: 'dst-spacer' }),
                h('button', {
                  type: 'button',
                  className: 'dst-btn',
                  'data-variant': 'ghost',
                  onClick: () => {
                    setResults(null)
                    setRowFailure(null)
                    setOverwriteId(null)
                  },
                }, t('backToRanking'))),
              results.length === 0
                ? (searching ? null : h('div', { className: 'dst-empty' }, t('searchEmpty')))
                : h('div', { className: 'dst-catlist' }, results.map(catalogRow))))

      const managePane = h('div', { className: 'dst-discover-right', key: 'right' },
        h('div', { className: 'dst-section' },
          h(IconTag, { size: 12 }),
          h('span', null, t('installedTotal', { n: app.skills.length }))),
        h('div', { className: 'dst-manage-hint' }, t('manageHint', { path: `${app.home ?? '~/.dsh'}/skills` })),
        app.skills.length === 0
          ? h('div', { className: 'dst-empty' }, t('emptySkills'))
          : app.skills.map(skill => h(ManagedSkillRow, {
              key: skill.name,
              skill,
              t,
              confirming: removingId === skill.name,
              busy: removingBusy && removingId === skill.name,
              errorText: removeFailure !== null && removeFailure.id === skill.name ? removeFailure.text : null,
              onAskDelete: () => {
                setRemoveFailure(null)
                setRemovingId(skill.name)
              },
              onCancel: () => {
                setRemovingId(null)
                setRemoveFailure(null)
              },
              onConfirm: () => { void removeSkill(skill) },
            })))

      const discoverColumn = h('div', { className: 'dst-discover', key: 'discover' }, [leftPane, managePane])

      return h('div', { className: 'dst-page' },
        h('div', { className: 'dst-head', key: 'head' },
          h('h1', { className: 'dst-title' }, t('nav')),
          h('div', { className: 'dst-tabs' },
            h('button', {
              type: 'button',
              className: 'dst-tab',
              'data-active': tab === 'skills',
              onClick: () => setTab('skills'),
            }, t('tabSkills')),
            h('button', {
              type: 'button',
              className: 'dst-tab',
              'data-active': tab === 'workspaces',
              onClick: () => setTab('workspaces'),
            }, t('tabWorkspaces')),
            h('button', {
              type: 'button',
              className: 'dst-tab',
              'data-active': tab === 'discover',
              onClick: () => setTab('discover'),
            }, t('tabDiscover'))),
          h('div', { className: 'dst-spacer' }),
          refreshButton,
          // The tag editor only belongs to the two tag tabs.
          tab === 'discover' ? null : controls),
        app.error !== null
          ? h('div', { className: 'dst-banner', 'data-tone': 'error', key: 'error' }, t('loadFailed', { error: app.error }))
          : app.notice !== null
            ? h('div', { className: 'dst-banner', 'data-tone': 'error', key: 'notice' }, noticeText)
            : (app.complete === false ? h('div', { className: 'dst-banner', key: 'incomplete' }, t('incomplete')) : null),
        tab === 'discover'
          ? discoverColumn
          : (tab === 'skills' ? h('div', { className: 'dst-body' }, [skillColumn, tagColumn]) : workspaceColumn))
    }

    /* ------------------------------------------------------------------ */
    /* new-session skill group picker                                     */
    /* ------------------------------------------------------------------ */

    function SessionSkillPicker(props) {
      const t = props.t ?? ((key) => key)
      const app = useAppState()
      const sessionId = props.sessionId
      const [open, setOpen] = useState(false)
      const anchorRef = useRef(null)
      // The plugin's own /state snapshot only maps sessions that were live when
      // the page fetched it. A session created since then (or a draft moved to
      // another workspace) is missing there, so read the host's live workspace
      // list the same way the New Session workspace chip does.
      const workspaces = typeof props.useWorkspaces === 'function'
        ? props.useWorkspaces(snapshot => snapshot)
        : undefined

      useEffect(() => { if (state.status !== 'ready') void refresh() }, [])
      useEffect(() => {
        if (!open) return undefined
        const closeOnPointer = (event) => {
          // Pressing the chip itself toggles the menu; leave that to its click.
          if (anchorRef.current !== null && anchorRef.current.contains(event.target)) return
          setOpen(false)
        }
        const closeOnKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        window.addEventListener('pointerdown', closeOnPointer, true)
        window.addEventListener('keydown', closeOnKey)
        return () => {
          // Remove both: a leaked keydown listener would accumulate one handler
          // per menu opening and keep firing against a stale component.
          window.removeEventListener('pointerdown', closeOnPointer, true)
          window.removeEventListener('keydown', closeOnKey)
        }
      }, [open])

      if (sessionId === undefined) return null
      // Only a blank New Session offers the pre-start picker.
      if (app.started[sessionId] === true) return null

      const choice = app.sessionChoices[sessionId]
      const workspaceId = workspaces?.items?.find(workspace => workspace.sessionIds.includes(sessionId))?.workspaceId
        ?? app.sessionWorkspace[sessionId]
      const inherited = workspaceId === undefined ? [] : namesOf(app.workspaceTags[workspaceId] ?? [])
      const chosen = choice === undefined ? inherited : namesOf(choice)
      // Keep the chip as short as the official preset chip: the tag names only,
      // and the menu's first row says whether they are inherited.
      const summary = chosen.length === 0 ? t('heroAll') : chosen.join(' · ')

      return h('span', { className: 'dst-seat-anchor', ref: anchorRef, 'data-seat': 'skill-tags' },
        h('button', {
          type: 'button',
          className: 'dst-seat',
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          title: t('heroHint'),
          onClick: (event) => {
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            setOpen(true)
            props.openMenu?.(sessionId, { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) })
          },
        },
        h(IconTag, { size: 16 }),
        h('span', { className: 'dst-seat-label' }, summary),
        h('span', { className: 'dst-seat-chevron' }, h(IconCaret, { size: 14 }))))
    }

    /* ------------------------------------------------------------------ */
    /* conversation header chip                                           */
    /* ------------------------------------------------------------------ */

    function SessionGroupChip(props) {
      const t = props.t ?? ((key) => key)
      const app = useAppState()
      const sessionId = props.sessionId
      useEffect(() => { if (state.status === 'loading' || state.tags.length === 0) void refresh() }, [])
      if (sessionId === undefined) return null
      const names = namesOf(app.sessionTags[sessionId] ?? app.sessionChoices[sessionId] ?? ALL_TAGS)
      const frozen = app.sessionAllow?.[sessionId]
      const fixed = names.length === 0 && Array.isArray(frozen)
      if (names.length === 0 && !fixed) return null
      const shown = fixed
        ? t('fixedGroup')
        : (names.length > 2 ? `${names.slice(0, 2).join(' · ')} +${names.length - 2}` : names.join(' · '))
      return h('button', {
        type: 'button',
        className: 'dst-header-chip',
        title: t('sessionChipHint', { names: fixed ? t('fixedGroup') : names.join('、') }),
        onClick: () => { try { props.openPanel?.('skills') } catch { /* panel gone */ } },
      },
      h(IconTag, { size: 12 }),
      h('span', null, shown))
    }

    /* ------------------------------------------------------------------ */
    /* registration                                                       */
    /* ------------------------------------------------------------------ */

    return {
      inject: ['slots', 'locale', 'contextMenus', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-tags: dictionaries')
        ctx.effect(() => {
          const element = document.createElement('style')
          element.setAttribute('data-skill-tags', '1')
          element.textContent = STYLE_TEXT
          document.head.appendChild(element)
          return () => { element.remove() }
        }, 'skill-tags: stylesheet')
        const t = ctx.locale.bind(NS)
        const pageFace = () => ({ t })
        const openPanel = (tab = 'workspaces') => {
          try { ctx.layout.selectPanel(PANEL_ID) } catch { /* panel gone */ }
          patch({ tab })
        }

        /* the sidebar row beside the Plugins and Automation entries */
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => t('nav'),
          locale: NS,
          inject: pageFace,
        }, ({ size }) => h(IconTag, { size: size ?? 16 })))

        /* the page */
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: pageFace,
        }, SkillTagsPage))

        /* the workspace "..." menu: native submenu of this workspace's tags */
        ctx.effect(() => ctx.contextMenus.register({
          id: 'skill-tags.workspace-tags',
          target: 'workspace',
          order: 150,
          resolve: (target) => {
            if (state.status !== 'ready') void refresh()
            const assigned = new Set(workspaceTagIds(target.workspaceId))
            const children = state.tags.length === 0
              ? [{ id: 'empty', label: t('menuNoTags'), disabled: true }]
              : [
                  ...state.tags.map(tag => ({
                    id: `tag:${tag.id}`,
                    label: assigned.has(tag.id) ? `✓ ${tag.name}` : tag.name,
                    run: () => { toggleWorkspaceTag(target.workspaceId, tag.id) },
                  })),
                  {
                    id: 'manage',
                    label: t('menuManage'),
                    separatorBefore: true,
                    run: () => { openPanel() },
                  },
                ]
            return [{
              id: 'workspace-tags',
              label: t('menuAddTags'),
              icon: { key: 'skill-tags.tag' },
              children,
            }]
          },
        }), 'skill-tags: workspace menu')

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: 'skill-tags.tag',
        }, IconTag))

        /* the New Session row's skill-group chip: the official additive seat
           beside the workspace and preset controls, opening the shared menu */
        const openSessionMenu = (sessionId, point) => {
          try {
            ctx.contextMenus.open({ kind: 'skill-tags-session', value: { sessionId } }, point)
            // Self-check: the shared menu is the only surface here, so report
            // to the console when it never became active.
            window.setTimeout(() => {
              const active = ctx.contextMenus.active?.getSnapshot?.()
              if (active === null || active === undefined) {
                console.warn('[skill-tags] shared menu did not open')
              }
            }, 400)
          } catch (error) {
            console.warn('[skill-tags] open picker failed', error)
          }
        }

        ctx.effect(() => ctx.contextMenus.register({
          id: 'skill-tags.session-picker',
          target: 'skill-tags-session',
          order: 100,
          resolve: (target) => {
            const sessionId = String(target.sessionId)
            const choice = state.sessionChoices[sessionId]
            const rows = [{
              id: 'follow-workspace',
              label: t('heroFromWorkspace'),
              ...(choice === undefined ? { icon: { key: 'skill-tags.check' } } : {}),
              run: () => { void chooseSessionTags(sessionId, []) },
            }]
            for (const tag of state.tags) {
              const on = choice !== undefined && choice.includes(tag.id)
              rows.push({
                id: `tag:${tag.id}`,
                label: tag.name,
                ...(on ? { icon: { key: 'skill-tags.check' } } : {}),
                run: () => {
                  const current = state.sessionChoices[sessionId] ?? []
                  const next = current.includes(tag.id)
                    ? current.filter(id => id !== tag.id)
                    : [...current, tag.id]
                  void chooseSessionTags(sessionId, next)
                },
              })
            }
            if (state.tags.length === 0) {
              rows.push({ id: 'no-tags', label: t('menuNoTags'), disabled: true })
            }
            rows.push({
              id: 'manage',
              label: t('menuManage'),
              separatorBefore: true,
              run: () => { openPanel() },
            })
            return rows
          },
        }), 'skill-tags: session picker menu')

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: 'skill-tags.check',
        }, ({ icon }) => (icon?.key === 'skill-tags.check'
          ? h(IconCheck, { size: 14 })
          : null)))

        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'skill-tags.session',
          order: 20,
          locale: NS,
          inject: () => ({ t, openMenu: openSessionMenu }),
        }, (props) => {
          try {
            return SessionSkillPicker(props)
          } catch (error) {
            console.error('[skill-tags] picker crashed', error)
            return null
          }
        }))

        /* read-only group chip in a conversation header */
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'skill-tags.group',
          order: 25,
          locale: NS,
          inject: () => ({ t, openPanel }),
        }, SessionGroupChip))

        void refresh()
      },
    }
  },
})
