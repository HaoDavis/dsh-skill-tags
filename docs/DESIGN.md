# 设计记录

这份文档记的是“为什么这样做”，行为说明在 `DETAIL.md` / `README.md`。

## 目标

DSH 的技能是**全局**的（`~/.dsh/skills`、`~/.agents/skills`、项目根、自定义目录），装多了以后：

1. 每个会话的技能目录都很长，占 token，还容易让模型挑错技能；
2. 不同工作需要的技能子集完全不同。

所以要的是“技能组”：一次维护标签，按工作区/会话决定用哪一组。

## 关键约束（都是从运行中的 DSH 里核对出来的）

| 约束 | 影响 |
| --- | --- |
| 技能目录是 `skill` 工具插件的**持久化消息**，由它自己按注册表快照发布，并按条目摘要做去重 | 没有公开的“按会话过滤技能”入口 |
| `skills` 注册表按层合并（全局层 + 查看作用域的链），**只会增不会减** | 不能靠在会话作用域里注册 provider 来“过滤掉”技能 |
| 同名的**作用域工具会遮蔽**全局工具；被遮蔽时 `skill` 工具插件会发布一条“没有可用技能”的替换目录 | 所以**不能**遮蔽 `skill` 工具：会和原插件的目录发布互相打架（每步一条空目录） |
| `agent/pre-step` 是瀑布流，能替换进入这一步的消息；后注册的监听器先处理返回值 | 用 `prepend: true` 注册，就能在 `skill` 工具插件**之后**处理它刚加进来的目录消息 |
| 工作区行是 `ui-workspace` 的私有结构，没有按行挂载的插槽 | 侧栏工作区行上放不了徽章 |
| 新会话那一行只有 `conversation.hero.options` 这一个可追加的座位，且宿主 CSS 写了 `margin-left:auto` | 芯片只能在这一行右端 |

## 采用的方案

### 1. 目录过滤 = 改写正文，保留条目

`agent/pre-step` 里（`prepend`）拿到最终决策后，把 `source.kind === 'skill-catalog'` 的消息**换成只含组内技能的正文**，但**不动 `source.entries`**。

- 宿主的去重摘要基于 `source.entries`，不动它就永远不会触发重发，也不会出现目录反复刷；
- 模型看到的是过滤后的正文；
- 与宿主的耦合只有“消息形状 + 正文模板”，失效时最多是不过滤。

### 2. 拦截 = 会话作用域的同步 guard

- 插件重载会销毁旧 guard，所以 `apply` 时也会为 `ctx.agents.list()` 里已存在的对话重新挂一遍（幂等）；否则重载后已开始的对话只剩目录过滤、没有工具层拦截。

`agent.ctx.tools.guard()` 只拦 `skill` 调用且名字不在组内，返回可读原因。guard 是同步、单调的，顺序无关，比 `pre-execute` 便宜且不会把别人的允许改回来。

### 3. 标签组何时确定

- 对话**第一次 pre-step** 时解析：优先 `sessionChoices`（新会话芯片里选的），否则找会话所属的工作区，取其标签。DSH 0.4 起先问 `workspaceRegistry.resolveBySession(sessionId)`——会话按 id 归属工作区，与目录无关，多个工作区还可以共用一个目录；拿不到再按 `workingDirectory` → `workspaceRegistry.resolveByPath(cwd)` 回退（DSH 0.3 没有 `resolveBySession`，以及尚未归属的草稿）；
- 解析结果写进 `sessionTags` 冻结，之后不变；同时把技能允许集写进 `sessionAllow`（第 4 节）；
- “是否已开始”用**会话日志里有没有真实用户消息**判断（`session.seq` + `eventAt`），不用“有没有冻结快照”——早期版本在 `agent/created` 就写快照，导致新会话的芯片被误判为已开始而隐藏。

### 4. 标签管理：重命名、排序、删除确认

- **重命名保留 id**，不新建标签：`skillTags`、`workspaceTags`、`sessionTags`、`sessionChoices` 全部存 id，改完名字所有归组关系自动跟随。标签名去掉首尾空白、按 NFC 归一后拒绝不可见名字；同名判断按 NFC 归一并忽略大小写（菜单和芯片只显示名字，`Skills` / `skills` 并存会分不清），最长 60 字符。
- **排序只改数组顺序**，接口是 `{op:'move', id, before}`：把 `id` 放到 `before` 这个标签前面，空 `before` 表示移到末尾。不用“目标下标”是因为并发修改时下标会越界；找不到目标时退化为移到末尾，而不是让整次拖拽失败。顺序只影响展示，技能组按 id 解析。
- **删除先确认**：删除会清掉工作区标签、开始前的选择，以及冻结快照里的标签 id；垃圾桶先展开一条确认，写明技能与工作区各有多少引用、技能本身不会被删。
- **冻结技能允许集，而不只冻结标签 id**：`sessionAllow` 在对话第一次解析时写入（数组 = 允许的技能名，`null` = 全部）。删除标签时故意不动它，否则快照被清空后会落回“空标签组 = 全部技能”，让一个已开始的对话在重启后悄悄扩权。0.0.1 留下的、只有 `sessionTags` 没有允许集的对话，在 `load()` 时按当前归组补齐一次。标签全部删掉后，模型提示与头部徽章都显示为「已固定的技能组」。
- **错误带稳定 code**：Host 的标签错误同时返回 `code`（`tag-empty` / `tag-taken` / `tag-too-long` / `tag-missing` / `tag-unknown-op` / `tags-invalid`），页面用一张共享映射本地化；旧页面读 `error` 仍可用，新页面遇到 `tag-unknown-op` 会提示重新加载插件。删除不存在的标签也返回 `tag-missing`，不再静默成功。
- **校验失败与读取失败分开**：编辑被拒（重名、空名）只显示一条可自动消失的提示，不把整页打成错误态，也不丢当前数据；只有 `/state` 读取失败才显示“读取失败”。
- 浏览器侧的排序、重命名都用原生 HTML5 拖拽与内联输入，不引入宿主 private 组件；重命名输入框在 IME 组字期间不提交。标签长度按 Unicode 码点计（emoji 算一个），输入框的 `maxLength` 只是 UTF-16 硬上限。

### 5. 持久化

自带一个 JSON 文件（`$DSH_HOME/skill-tags/state.json`），写盘串行 + 原子重命名。没走 `storageDomain`，避免额外依赖 zod / 存储后端假设；也没走配置编辑器，因为标签会频繁改，而改配置会重启插件。

### 6. 浏览器侧

- 页面、菜单、芯片全部用**宿主槽位**（`sidebar.panellist`、`main`、`contextMenus`、`conversation.hero.options`、`conversation.session.header.actions`）；
- 新会话芯片解析“当前会话属于哪个工作区”时，用宿主给槽位的标准属性 `useWorkspaces` 读取实时 Workspace 列表（和宿主 New Session 的工作区芯片同源），`/state` 里的 `sessionWorkspace` 只作回退。后者是插件页面读取时的在线会话映射：新建的会话或刚换过工作区的草稿不在其中，会让芯片误显示「全部技能」。DSH 0.4 的 `Workspace` 已没有 `path`，主目录改从 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 读取（0.3 仍读 `path`）；映射优先看 `Workspace.sessionIds` 的会话归属，其次才用工作目录匹配。
- 外观尽量抄宿主：芯片几何来自 `AgentPresetSeat`，列表/卡片沿用 `--dsw-alias-*` token；
- 样式表在插件加载时注入一次（`ctx.effect` + `<style>`）。早期版本把样式放在页面组件里，导致页面没打开时芯片完全无样式（浏览器默认按钮）；
- 不做跨站请求：HTTP 桥接只接受本机回环 socket、回环 Host（`127.0.0.1` / `localhost` / `::1`）与同源 Origin。校验 Host 是为了挡 DNS rebinding：攻击域名解析到 127.0.0.1 时，Origin 与 Host 仍然相等。
- 准入交给宿主：0.0.9 起桥接路由声明为 `auth: 'anonymous'`，每个请求先过宿主的 `connection.admit`——来源策略（Host、Origin、`Sec-Fetch-Site`、回环与绑定地址）和身份校验都由宿主一处负责——被拒绝就按宿主给的状态码原样回应；上面那条本机校验只在宿主没有 `connection` 服务时兜底。这样接入宿主的准入，又不会和宿主各维护一套会漂移的判断。
- 交给 `admit` 的必须是**事实对象**（`{ headers, method, url, transport, signal, socket }`），不能是 node 的 `IncomingMessage`：宿主的 `admit` 会把收到的对象展开成 `ConnectionTrustRequest`，而 `IncomingMessage` 的 body getter 在原型上，展开即抛错，监听器随后一律回 400——0.0.8 就是这样让所有接口失效的。`admit` 本身抛错时按「宿主没有可用的准入」处理，继续走本机校验，绝不把异常变成整页不可用。

### 7. skills.sh 目录：搜索与下载

技能是全局的，但“从哪来”一直要手工：去 skills.sh 找到仓库、下载、手抄到 `~/.dsh/skills`。这一版把它做成「发现」页签，实现上有四条约束：

1. **只走固定地址**。搜索是 `https://skills.sh/api/search?q=`，下载是 `https://skills.sh/api/download/<owner>/<repo>/<skillId>`；`owner`／`repo`／`skillId` 先按 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` 校验再拼进 URL，页面无法让插件请求任意地址（避免把桥接变成 SSRF 跳板），`redirect: 'error'` 挡住被重定向到别处。响应有长度上限（搜索 1 MB、技能包 16 MB），并按字节计数中断读取，不信任 `Content-Length`。
2. **安装 = 落到它已经在监听的地方**。目标是 `$DSH_HOME/skills/<name>`：DSH 的 `skill-filesystem` 本来就监听用户技能根（`watch` 默认开，文件变化后调用 provider 的 `invalidate()`），所以装完不需要重启，也不需要插件去“注册”技能——注册表是只读合并的，插件不该也不能伪造技能来源。
3. **目录名取 `SKILL.md` 的 `name`，而不是搜索结果里的显示名**。DSH 用前置字段的 `name` 当技能名，用目录名只为了找到 `<dir>/SKILL.md`；两者一致才不会出现“搜到的名字”和“加载出来的名字”对不上。因此安装前先读那个前置块，名字不合 kebab-case、或缺 `description`，就直接拒装：这类技能 DSH 加载时会报 `SKILL_INVALID_DEFINITION`，装上也用不了。
4. **发布是原子的，覆盖要二次确认**。先在 `$DSH_HOME/skill-tags/tmp/` 拼好整份技能（含 `scripts/` 之类的子目录），再整体 `rename` 到 `skills/<name>`；同名目录已存在时返回 `catalog-exists`，页面把它变成「确认覆盖」，再点一次才带 `overwrite: true`。覆盖时旧目录先挪到 tmp，新目录改名成功后才删旧的，失败则把旧的挪回去。文件路径逐段校验（拒绝绝对路径、`..`、反斜杠），所以技能包不能写到目录之外。

顺带记一条取舍：**没有版本跟踪**。上游 hash 只作为来源记录存进 `installs`，不做“有新版本”提示，也不做一键回退——那是另一个量级的功能（需要保存旧版本、比较本地改动），而这里的目标只是“缺技能时能装上”。

### 8. 排行榜与删除

**排行榜**：skills.sh 的 API 只有搜索和下载两个端点，**没有排行榜接口**；排名只出现在站点首页的渲染数据里（`/` 是 All Time，`/trending` 是 24h，`/hot` 按小时）。所以这一页要抓 `https://www.skills.sh/`，从 flight payload 里取出 `initialSkills`。

- 解析只做一件事：把整页反转义，找到 `"initialSkills":[`，按括号配对（带字符串感知）切出数组，`JSON.parse`，然后逐个校验。**任何一个环节不对就报 `catalog-response`**，页面显示「排行榜暂时取不到」——宁可没有榜，也不显示错的排名。
- 只保留 `owner/repo` 形态的来源：这是下载路径能寻址的唯一形态，`open.feishu.cn` 这类单段来源列出来也装不上。
- 这一页 ~0.9 MB，所以插件实例内缓存 10 分钟；「刷新」带 `refresh=1` 强制重读。首次读取失败且没有旧副本时才报错，否则继续用旧榜。
- 已知弱点写在这里：**这是对别人 HTML 的软依赖**。站点改版会让排行榜失效（搜索、下载仍然可用）。把它做成“锦上添花”的旁路功能，而不是核心路径，就是为了这个。

**删除**：删技能是不可逆操作，所以约束压在 Host 上，而不是页面上：

- 要删的路径**取自实时的 `ctx.skills.list()`**，不接受页面传路径。名字对不上 → `skill-missing`。
- 目录必须是 `$DSH_HOME/skills` 的**直接子目录**（`dirname(dirname(path)) === root`），其他层（项目、`~/.agents`、内置、自定义）一律 `skill-protected`。这样插件永远只碰它自己安装的那个目录。
- 快照里给每个技能带一个 `removable`，由 Host 判定；页面据此决定是否显示垃圾桶。页面不自己猜来源，避免两边判断不一致。
- 删除**先确认再执行**；确认条写的是将被删除的完整目录。删除同时清掉 `installs` 里的来源记录和 `skillTags` 里对它的引用，避免留下悬挂引用；`sessionAllow` 里已冻结的允许集不动（那是已开始对话的快照）。
- 符号链接技能目录用 `rm` 删除时只移除链接本身，不会顺着链接删到目录外面去。

## 走过的弯路（留给以后的自己）

1. **遮蔽 `skill` 工具**来改目录 → 与原插件的目录去重逻辑互相触发，每步追加一条“没有可用技能”。
2. **只做工具拦截**不改目录 → 目录依然很长，没解决核心问题。
3. **自绘弹窗（portal）** 替菜单 → 面板样式没生效时看起来“点了没反应”；后来改用官方共享菜单（`contextMenus`）。
4. **样式写在页面组件里** → 芯片没有样式，被当成“丑”的根源。
5. **用快照存在与否当“已开始”** → 新会话芯片自我隐藏。
6. **把版本范围写在 `dsh.engines.dsh`** → DSH 的兼容性检查只读顶层 `engines.dsh`（没有时才看顶层 `peerDependencies`），嵌套写法等于没有声明，0.4 一路放行；0.0.10 起改到顶层并放宽为 `^0.3.0-rc.1 || ^0.4.0-rc.1`。
