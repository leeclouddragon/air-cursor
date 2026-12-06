// Reactive EN / ZH localization store (defaults to English, persisted in localStorage).

export type Locale = 'en' | 'zh';

const LOCALE_STORAGE_KEY = 'aircursor-locale-v1';

const en = {
  // Window & chrome
  pendingTitle: (n: number) => `(${n} pending) AirCursor`,
  collapseSidebar: 'Collapse sidebar (⌘B)',
  expandSidebar: 'Expand sidebar (⌘B)',
  searchTooltip: 'Search tasks, projects & commands (⌘K)',
  searchAria: 'Search',
  prevTask: 'Previous task',
  nextTask: 'Next task',

  // Sidebar nav & sections
  newTask: 'New Task',
  waitingApprovalBanner: (n: number) =>
    n === 1 ? '1 task awaiting approval' : `${n} tasks awaiting approval`,
  sectionAgents: 'Agents',
  activeCount: (n: number) => `${n} active`,
  sectionProjects: 'Projects',
  pickProjectFolder: 'Select local project folder',
  notInstalled: 'Not installed',
  draftTitle: 'New task (draft)',
  doubleClickRename: 'Double-click to rename',
  closeTaskTitle: 'Close task and terminate its CLI process',
  closeTaskAria: 'Close task',
  showLess: 'Show less',
  moreFolders: (n: number) => `${n} more folders…`,
  startWithAgent: (agent: string) => `New task with ${agent}`,
  agentTaskCount: (agent: string, n: number) =>
    `${agent} · ${n} ${n === 1 ? 'task' : 'tasks'} (click to toggle)`,
  agentNotInstalled: (agent: string) => `${agent} is not installed`,
  toggleProject: (dir: string) => `${dir} (click to toggle)`,
  newTaskInProject: (name: string) => `New task in ${name}`,

  // Status labels
  statusRunning: 'Running',
  statusWaiting: 'Awaiting approval',
  statusError: 'Error',
  statusUnread: 'Finished in background',
  statusIdle: 'Ready',

  // Memory footer & popover
  memPopoverTitle: 'Physical Memory',
  memShellCli: (n: number) => `Shell / CLIs (${n})`,
  memVsCodex: 'vs Codex 1503M',
  memSavedPct: (n: number) => `${n}% less`,
  memSavedShort: (n: number) => `-${n}%`,
  memDomRows: 'Mounted DOM rows',
  memDisplayRate: 'Display cadence',
  memStatusTitle: 'Click to inspect live physical memory & mounted DOM rows',
  switchToDark: 'Switch to Dark mode',
  switchToLight: 'Switch to Light mode',
  toggleThemeAria: 'Toggle theme',
  switchLangLabel: '切换到中文',
  langBadge: 'EN',
  langToggleTitle: 'Switch language (EN / 中文)',

  // Topbar & overflow menu
  rollback: 'Rollback',
  rollbackTooltip: 'Rollback to previous snapshot (⌘⇧Z)',
  openPreview: 'Preview ↗',
  openPreviewTooltip: 'Open preview in browser',
  moreActions: 'More actions',
  openInFinder: 'Open project in Finder',
  commandPalette: 'Command Palette',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  zoomCurrent: (pct: number) => `Zoom In (${pct}%)`,
  closeError: 'Dismiss',

  // Draft stage
  selectFolder: 'Select project folder',
  draftHeadline: 'What should the agent work on?',
  selectCliAria: 'Select CLI engine',
  draftChips: [
    {
      label: 'Summarize this project ↗',
      prompt: 'Give me a plain-language overview of what this project does and flag any obvious issues.',
    },
    {
      label: 'Find & fix errors ↗',
      prompt: 'Check the project for errors or build issues, fix them directly, and verify.',
    },
    {
      label: 'Start local preview ↗',
      prompt: 'Start the local dev server and send me a clickable preview URL.',
    },
  ],

  // Composer
  composerPlaceholderReady: 'Describe what to build or fix (Cmd+V to paste screenshots, / for commands)…',
  composerPlaceholderNoDir: 'Select a project folder first, then describe what to do…',
  attachTitle: 'Attach files or paste screenshots (Cmd+V)',
  attachAria: 'Attach files',
  removeAria: 'Remove',
  chooseDir: 'Choose folder',
  openDirInFinder: 'Open project folder in Finder',
  switchProjectFolder: 'Change project folder',
  switchEngineNewTask: 'Configure model, effort, or switch Coding Agent',
  switchEngineDraft: 'Configure model, effort, or Coding Agent',
  popFast: 'Fast',
  popEffort: 'Effort',
  popModel: 'Model',
  popAgent: 'Agent',
  popBack: 'Back',
  popDefault: 'Default',
  errUpdateConfig: 'Failed to update model config',
  stopTitle: 'Stop',
  sendStarting: 'Starting…',
  sendTitle: 'Send (Enter)',

  // Slash commands
  slashNew: 'Start a new task in current project',
  slashRollback: 'Rollback to previous snapshot',
  slashOpen: 'Open project folder in Finder',
  slashThemeDark: 'Switch to Dark mode',
  slashThemeLight: 'Switch to Light mode',
  slashLang: 'Switch UI language (EN / 中文)',
  slashFolder: 'Select local project folder',

  // Command palette
  paletteAria: 'Quick switch and command palette',
  palettePlaceholder: 'Search tasks, projects, or actions…',
  paletteEmpty: 'No matching results',
  paletteGroupActions: 'Actions',
  paletteGroupTasks: 'Active Tasks',
  paletteGroupProjects: 'Projects',
  paletteNewTask: 'New Agent Task',
  palettePickFolder: 'Select local project folder…',
  paletteSwitchLang: 'Switch language to 中文',

  // Time & errors
  justNow: 'now',
  errDefault: 'Action failed',
  errInit: 'Initialization failed',
  errLoadHistory: 'Failed to load message history',
  errLoadOlder: 'Failed to load earlier messages',
  errPickFolder: 'Failed to open folder picker',
  errCloseTask: 'Failed to close task',
  errSend: 'Failed to send message',
  errApproval: 'Failed to send approval decision',
  errStop: 'Failed to stop task',
  errRollback: 'Failed to rollback',
  errOpenPreview: 'Failed to open preview URL',
  errOpenPath: 'Failed to open local path',
  errRename: 'Failed to rename task',
  errSaveAttach: 'Failed to save attachment',
  errPasteAttach: 'Failed to paste screenshot',
  errExecPrefix: 'Execution error: ',
  errNoActiveTask: 'No active task',

  // VirtualMessageList & LiteMarkdown
  loadEarlier: 'Load earlier messages',
  welcomeLead: 'Tell the agent what you want changed in plain language. It can:',
  welcomeBullets: [
    'Explore the codebase, diagnose errors, and apply verified fixes',
    'Accept dragged files or pasted screenshots (Cmd+V) for UI edits',
    'Auto-snapshot every turn so you can roll back in one click',
  ],
  welcomeChips: [
    {
      label: 'Explain project structure ↗',
      prompt: 'Walk me through this project structure and explain its main features in plain language.',
    },
    {
      label: 'Diagnose & fix errors ↗',
      prompt: 'Check for any errors or failing builds and fix them.',
    },
    {
      label: 'Start local preview ↗',
      prompt: 'Start the local dev preview and share the clickable URL.',
    },
  ],
  copy: 'Copy',
  copied: '✓ Copied',
  copiedShort: 'Copied',
  copyReply: 'Copy reply',
  reuse: 'Reuse',
  quoteToComposer: 'Quote into input',
  thinkingActive: 'Thinking…',
  thinkingDone: 'Thought process',
  stepsRunning: (n: number, failed: number) =>
    failed > 0 ? `Ran ${n} steps (${failed} failed)` : `Completed ${n} steps`,
  collapse: 'Hide',
  tailLines: (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`,
  openFullLog: 'Open full log file',
  logLink: 'Log ↗',
  workingHint: 'Thinking & working…',
  approvalBadge: 'Approval Required',
  allowBtn: 'Allow',
  denyBtn: 'Deny',
  approvedMsg: '✓ Allowed',
  deniedMsg: '× Denied',
  modifiedFiles: (n: number) =>
    n === 1 ? 'Modified 1 file' : `Modified ${n} files`,
  rollbackTurn: 'Rollback turn',
  clickDiffTitle: (path: string) => `Click to inspect diff for ${path}`,
  loadingDiff: 'Loading diff…',
  noTextDiff: '(No text diff)',
  failedDiff: 'Failed to load diff',
  jumpBottom: '↓ Jump to bottom',
};

const zh: typeof en = {
  // Window & chrome
  pendingTitle: (n: number) => `(${n} 待确认) AirCursor`,
  collapseSidebar: '收起侧栏 (⌘B)',
  expandSidebar: '展开侧栏 (⌘B)',
  searchTooltip: '搜索任务、项目与命令 (⌘K)',
  searchAria: '搜索',
  prevTask: '上一个任务',
  nextTask: '下一个任务',

  // Sidebar nav & sections
  newTask: '新建任务',
  waitingApprovalBanner: (n: number) => `${n} 个任务等你点允许`,
  sectionAgents: '按引擎',
  activeCount: (n: number) => `${n} 活跃`,
  sectionProjects: '按项目',
  pickProjectFolder: '选择本地项目文件夹',
  notInstalled: '未装',
  draftTitle: '新任务（草稿）',
  doubleClickRename: '双击改名',
  closeTaskTitle: '关闭任务并立即销毁对应 CLI 进程',
  closeTaskAria: '关闭任务',
  showLess: '收起',
  moreFolders: (n: number) => `还有 ${n} 个目录…`,
  startWithAgent: (agent: string) => `用 ${agent} 新建任务`,
  agentTaskCount: (agent: string, n: number) => `${agent} · ${n} 个任务（点击展开/收起）`,
  agentNotInstalled: (agent: string) => `${agent} 未安装`,
  toggleProject: (dir: string) => `${dir}（点击展开/收起）`,
  newTaskInProject: (name: string) => `在 ${name} 新建任务`,

  // Status labels
  statusRunning: '运行中',
  statusWaiting: '等你确认权限',
  statusError: '出错',
  statusUnread: '后台已完成',
  statusIdle: '就绪',

  // Memory footer & popover
  memPopoverTitle: '实时物理内存',
  memShellCli: (n: number) => `壳 / CLI(${n})`,
  memVsCodex: '对比 Codex 1503M',
  memSavedPct: (n: number) => `省 ${n}%`,
  memSavedShort: (n: number) => `省 ${n}%`,
  memDomRows: '挂载 DOM 行',
  memDisplayRate: '渲染帧率',
  memStatusTitle: '点击查看实时物理内存与 DOM 节点详情（关掉任务立降内存）',
  switchToDark: '切换到深色主题',
  switchToLight: '切换到浅色主题',
  toggleThemeAria: '切换明暗主题',
  switchLangLabel: 'Switch to English',
  langBadge: '中',
  langToggleTitle: '切换界面语言 (EN / 中文)',

  // Topbar & overflow menu
  rollback: '退回上一版',
  rollbackTooltip: '一键退回上一版快照 (⌘⇧Z)',
  openPreview: '打开预览 ↗',
  openPreviewTooltip: '在系统浏览器打开预览',
  moreActions: '更多操作',
  openInFinder: '在 Finder 打开项目目录',
  commandPalette: '命令面板',
  zoomIn: '放大字号',
  zoomOut: '缩小字号',
  zoomCurrent: (pct: number) => `放大界面字体 (当前 ${pct}%)`,
  closeError: '关闭',

  // Draft stage
  selectFolder: '选择项目文件夹',
  draftHeadline: '今天想让 Agent 干什么？',
  selectCliAria: '选择底层 CLI 引擎',
  draftChips: [
    {
      label: '用人话梳理项目现状 ↗',
      prompt: '先用人话告诉我这个项目现在有什么功能，顺便看看有没有明显问题',
    },
    {
      label: '排查报错并直接修好 ↗',
      prompt: '检查项目有没有报错或跑不起来的地方，直接修好并验证',
    },
    {
      label: '启动本地预览发我链接 ↗',
      prompt: '帮我启动本地开发预览，并把可以直接点开的网址发给我',
    },
  ],

  // Composer
  composerPlaceholderReady: '用人话交代要改什么（支持 Cmd+V 贴截图，输入 / 查看快捷命令）…',
  composerPlaceholderNoDir: '先选一个项目文件夹，再交代要改什么…',
  attachTitle: '附图或选择文件（也支持 Cmd+V 粘贴截图）',
  attachAria: '添加附件',
  removeAria: '移除',
  chooseDir: '选择目录',
  openDirInFinder: '在 Finder 中打开当前目录',
  switchProjectFolder: '切换项目文件夹',
  switchEngineNewTask: '调整模型、推理强度，或切换 Coding Agent',
  switchEngineDraft: '选择模型、推理强度与 Coding Agent',
  popFast: '极速模式',
  popEffort: '推理强度',
  popModel: '模型',
  popAgent: 'Coding Agent',
  popBack: '返回',
  popDefault: '默认',
  errUpdateConfig: '更新模型配置失败',
  stopTitle: '停止执行',
  sendStarting: '正在启动…',
  sendTitle: '发送 (Enter)',

  // Slash commands
  slashNew: '在当前项目新建任务',
  slashRollback: '退回上一版快照',
  slashOpen: '在 Finder 中打开当前项目目录',
  slashThemeDark: '切换到深色主题',
  slashThemeLight: '切换到浅色主题',
  slashLang: '切换界面语言 (EN / 中文)',
  slashFolder: '选择本地项目文件夹',

  // Command palette
  paletteAria: '快速切换与命令面板',
  palettePlaceholder: '搜索活跃任务、本地项目或快捷操作…',
  paletteEmpty: '没有匹配项',
  paletteGroupActions: '操作',
  paletteGroupTasks: '活跃任务',
  paletteGroupProjects: '本地项目',
  paletteNewTask: '新建 Agent 任务',
  palettePickFolder: '选择本地项目文件夹…',
  paletteSwitchLang: 'Switch language to English',

  // Time & errors
  justNow: '刚刚',
  errDefault: '操作失败',
  errInit: '初始化失败',
  errLoadHistory: '读取历史记录失败',
  errLoadOlder: '加载更早记录失败',
  errPickFolder: '无法打开目录选择器',
  errCloseTask: '关闭任务失败',
  errSend: '发送消息失败',
  errApproval: '发送审批结果失败',
  errStop: '停止失败',
  errRollback: '退回上一版失败',
  errOpenPreview: '打开预览链接失败',
  errOpenPath: '打开本地路径失败',
  errRename: '重命名任务失败',
  errSaveAttach: '保存附件失败',
  errPasteAttach: '粘贴截图失败',
  errExecPrefix: '执行出错：',
  errNoActiveTask: '没有活跃任务',

  // VirtualMessageList & LiteMarkdown
  loadEarlier: '加载更早记录',
  welcomeLead: '直接用人话告诉我你想改什么。我可以帮你：',
  welcomeBullets: [
    '快速梳理当前项目结构、排查报错并直接修复',
    '拖入或粘贴截图（Cmd+V），按视觉要求直接改界面',
    '每轮改动自动存档快照，不满意随时一键退回上一版',
  ],
  welcomeChips: [
    {
      label: '梳理项目结构 ↗',
      prompt: '先帮我梳理这个项目的结构，用人话告诉我现在有哪些功能',
    },
    {
      label: '排查并修复报错 ↗',
      prompt: '检查项目有没有报错或跑不起来的地方，顺手修好',
    },
    {
      label: '启动本地预览 ↗',
      prompt: '帮我启动本地预览，并把可访问链接发给我',
    },
  ],
  copy: '复制',
  copied: '✓ 已复制',
  copiedShort: '已复制',
  copyReply: '复制回复',
  reuse: '重用',
  quoteToComposer: '引用到输入框',
  thinkingActive: '正在思考…',
  thinkingDone: '思考过程',
  stepsRunning: (n: number, failed: number) =>
    failed > 0 ? `执行了 ${n} 个步骤（${failed} 项异常）` : `已完成 ${n} 个执行步骤`,
  collapse: '收起',
  tailLines: (n: number) => `${n} 行`,
  openFullLog: '打开完整磁盘日志',
  logLink: '日志 ↗',
  workingHint: '正在思考与执行…',
  approvalBadge: '需要确认',
  allowBtn: '允许执行',
  denyBtn: '拒绝',
  approvedMsg: '✓ 已允许执行',
  deniedMsg: '× 已拒绝',
  modifiedFiles: (n: number) => `改动 ${n} 个文件`,
  rollbackTurn: '退回这轮',
  clickDiffTitle: (path: string) => `点击查看 ${path} 改动差异`,
  loadingDiff: '加载差异中…',
  noTextDiff: '（无文本差异）',
  failedDiff: '读取差异失败',
  jumpBottom: '↓ 回到底部',
};

const dicts = { en, zh };

function readInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // ignore
  }
  return 'en';
}

let currentLocale = $state<Locale>(readInitialLocale());

export const i18n = {
  get locale(): Locale {
    return currentLocale;
  },
  get t(): typeof en {
    return dicts[currentLocale];
  },
  setLocale(next: Locale) {
    currentLocale = next;
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  },
  toggle() {
    this.setLocale(currentLocale === 'en' ? 'zh' : 'en');
  },
};
