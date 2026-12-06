// Reactive EN / ZH localization store (defaults to English, persisted in localStorage).

export type Locale = 'en' | 'zh';

export interface StepCounts {
  read: number;
  edit: number;
  shell: number;
  search: number;
  web: number;
  other: number;
  total: number;
  failed: number;
}

const LOCALE_STORAGE_KEY = 'aircursor-locale-v1';

const en = {
  // Window & chrome
  pendingTitle: (n: number) => `(${n} pending) AirCursor`,
  collapseSidebar: 'Collapse sidebar (⌘B)',
  expandSidebar: 'Expand sidebar (⌘B)',
  searchTooltip: 'Search threads, projects & commands (⌘K)',
  searchAria: 'Search',
  prevTask: 'Previous thread',
  nextTask: 'Next thread',

  // Sidebar nav & sections
  newTask: 'New Thread',
  waitingApprovalBanner: (n: number) =>
    n === 1 ? '1 approval pending' : `${n} approvals pending`,
  sectionAgents: 'Agents',
  activeCount: (n: number) => `${n} active`,
  sectionProjects: 'Projects',
  pickProjectFolder: 'Open local folder',
  notInstalled: 'Not installed',
  draftTitle: 'New thread',
  doubleClickRename: 'Double-click to rename',
  closeTaskTitle: 'Close thread and stop its CLI process',
  closeTaskAria: 'Close thread',
  showLess: 'Show less',
  moreFolders: (n: number) => `${n} more folders…`,
  startWithAgent: (agent: string) => `New thread with ${agent}`,
  agentTaskCount: (agent: string, n: number) =>
    `${agent} · ${n} ${n === 1 ? 'thread' : 'threads'}`,
  agentNotInstalled: (agent: string) => `${agent} is not installed`,
  toggleProject: (dir: string) => dir,
  newTaskInProject: (name: string) => `New thread in ${name}`,

  // Status labels
  statusRunning: 'Running',
  statusWaiting: 'Approval needed',
  statusError: 'Error',
  statusUnread: 'Completed',
  statusIdle: 'Ready',

  // Memory footer & popover
  memPopoverTitle: 'Memory Footprint',
  memShellCli: (n: number) => `App + CLIs (${n})`,
  memVsCodex: 'vs Codex 1503M',
  memSavedPct: (n: number) => `${n}% less`,
  memSavedShort: (n: number) => `-${n}%`,
  memDomRows: 'Mounted rows',
  memDisplayRate: 'Refresh rate',
  memStatusTitle: 'Inspect live memory & mounted DOM rows',
  switchToDark: 'Dark mode',
  switchToLight: 'Light mode',
  toggleThemeAria: 'Toggle theme',
  switchLangLabel: '切换到中文',
  langBadge: 'EN',
  langToggleTitle: 'Switch language (EN / 中文)',

  // Topbar & overflow menu
  rollback: 'Undo',
  rollbackTooltip: 'Undo last turn snapshot (⌘⇧Z)',
  openPreview: 'Preview',
  openPreviewTooltip: 'Open preview in browser',
  moreActions: 'More actions',
  openInFinder: 'Reveal in Finder',
  commandPalette: 'Command Palette',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  zoomCurrent: (pct: number) => `Zoom In (${pct}%)`,
  closeError: 'Dismiss',

  // Draft stage
  selectFolder: 'Choose folder',
  draftHeadline: 'What would you like to work on?',
  selectCliAria: 'Select CLI agent',
  draftChips: [
    {
      label: 'Summarize codebase',
      prompt: 'Give me a concise overview of how this project is structured and flag any obvious issues.',
    },
    {
      label: 'Find & fix errors',
      prompt: 'Check the project for errors or build issues, fix them directly, and verify.',
    },
    {
      label: 'Start local preview',
      prompt: 'Start the local dev server and share the clickable localhost preview URL.',
    },
  ],

  // Composer
  composerPlaceholderReady: 'Ask anything, or type / for commands…',
  composerPlaceholderNoDir: 'Choose a folder first to start…',
  attachTitle: 'Attach files or paste screenshots (⌘V)',
  attachAria: 'Attach files',
  removeAria: 'Remove',
  chooseDir: 'Choose folder',
  openDirInFinder: 'Reveal project folder in Finder',
  switchProjectFolder: 'Change project folder',
  switchEngineNewTask: 'Model, effort, or agent',
  switchEngineDraft: 'Model, effort, or agent',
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
  slashNew: 'Start a new thread in this project',
  slashRollback: 'Undo last turn snapshot',
  slashOpen: 'Reveal project folder in Finder',
  slashThemeDark: 'Switch to Dark mode',
  slashThemeLight: 'Switch to Light mode',
  slashLang: 'Switch UI language (EN / 中文)',
  slashFolder: 'Choose local project folder',

  // Command palette
  paletteAria: 'Quick switch and command palette',
  palettePlaceholder: 'Search threads, projects, or actions…',
  paletteEmpty: 'No matching results',
  paletteGroupActions: 'Actions',
  paletteGroupTasks: 'Threads',
  paletteGroupProjects: 'Projects',
  paletteNewTask: 'New Thread',
  palettePickFolder: 'Open local folder…',
  paletteSwitchLang: 'Switch language to 中文',

  // Time & errors
  justNow: 'now',
  errDefault: 'Action failed',
  errInit: 'Initialization failed',
  errLoadHistory: 'Failed to load history',
  errLoadOlder: 'Failed to load earlier messages',
  errPickFolder: 'Failed to open folder picker',
  errCloseTask: 'Failed to close thread',
  errSend: 'Failed to send message',
  errApproval: 'Failed to send approval decision',
  errStop: 'Failed to stop thread',
  errRollback: 'Failed to undo turn',
  errOpenPreview: 'Failed to open preview URL',
  errOpenPath: 'Failed to open local path',
  errRename: 'Failed to rename thread',
  errSaveAttach: 'Failed to save attachment',
  errPasteAttach: 'Failed to paste screenshot',
  errExecPrefix: 'Execution error: ',
  errNoActiveTask: 'No active thread',

  // VirtualMessageList & LiteMarkdown
  loadEarlier: 'Load earlier messages',
  welcomeLead: 'Describe what you want changed. Files, screenshots (⌘V), and automatic turn snapshots work out of the box.',
  welcomeChips: [
    {
      label: 'Explain project structure',
      prompt: 'Walk me through this project structure and explain its main modules concisely.',
    },
    {
      label: 'Diagnose & fix errors',
      prompt: 'Check for any errors or failing builds and fix them.',
    },
    {
      label: 'Start local preview',
      prompt: 'Start the local dev preview and share the clickable URL.',
    },
  ],
  copy: 'Copy',
  copied: 'Copied',
  copiedShort: 'Copied',
  copyReply: 'Copy reply',
  reuse: 'Reuse',
  quoteToComposer: 'Quote into input',
  thinkingActive: 'Thinking…',
  thinkingDone: 'Thought process',
  summarizeSteps: (c: StepCounts) => {
    const parts: string[] = [];
    if (c.read > 0) parts.push(`Read ${c.read} ${c.read === 1 ? 'file' : 'files'}`);
    if (c.search > 0) parts.push(`${c.search} ${c.search === 1 ? 'search' : 'searches'}`);
    if (c.edit > 0) parts.push(`edited ${c.edit} ${c.edit === 1 ? 'file' : 'files'}`);
    if (c.shell > 0) parts.push(`ran ${c.shell} ${c.shell === 1 ? 'command' : 'commands'}`);
    if (c.web > 0) parts.push(`${c.web} web ${c.web === 1 ? 'lookup' : 'lookups'}`);
    if (parts.length === 0) {
      parts.push(`Completed ${c.total} ${c.total === 1 ? 'step' : 'steps'}`);
    } else {
      parts[0] = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
    }
    const base = parts.join(', ');
    return c.failed > 0 ? `${base} (${c.failed} failed)` : base;
  },
  collapse: 'Hide',
  tailLines: (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`,
  openFullLog: 'Open full log file',
  logLink: 'Log',
  workingHint: 'Working…',
  approvalBadge: 'Approval required',
  allowBtn: 'Allow',
  denyBtn: 'Deny',
  approvedMsg: 'Allowed',
  deniedMsg: 'Denied',
  modifiedFiles: (n: number) =>
    n === 1 ? '1 file changed' : `${n} files changed`,
  previewReady: 'Local preview ready',
  rollbackTurn: 'Undo turn',
  clickDiffTitle: (path: string) => `Inspect diff for ${path}`,
  openFileTitle: (path: string) => `Open ${path}`,
  loadingDiff: 'Loading diff…',
  noTextDiff: '(No text diff)',
  failedDiff: 'Failed to load diff',
  jumpBottom: 'Jump to bottom',
};

const zh: typeof en = {
  // Window & chrome
  pendingTitle: (n: number) => `(${n} 待确认) AirCursor`,
  collapseSidebar: '收起侧栏 (⌘B)',
  expandSidebar: '展开侧栏 (⌘B)',
  searchTooltip: '搜索对话、项目与命令 (⌘K)',
  searchAria: '搜索',
  prevTask: '上一个对话',
  nextTask: '下一个对话',

  // Sidebar nav & sections
  newTask: '新对话',
  waitingApprovalBanner: (n: number) => `${n} 项待确认`,
  sectionAgents: '按引擎',
  activeCount: (n: number) => `${n} 活跃`,
  sectionProjects: '按项目',
  pickProjectFolder: '打开本地文件夹',
  notInstalled: '未安装',
  draftTitle: '新对话',
  doubleClickRename: '双击重命名',
  closeTaskTitle: '关闭对话并停止对应 CLI 进程',
  closeTaskAria: '关闭对话',
  showLess: '收起',
  moreFolders: (n: number) => `还有 ${n} 个目录…`,
  startWithAgent: (agent: string) => `用 ${agent} 新建对话`,
  agentTaskCount: (agent: string, n: number) => `${agent} · ${n} 个对话`,
  agentNotInstalled: (agent: string) => `${agent} 未安装`,
  toggleProject: (dir: string) => dir,
  newTaskInProject: (name: string) => `在 ${name} 新建对话`,

  // Status labels
  statusRunning: '运行中',
  statusWaiting: '待确认',
  statusError: '出错',
  statusUnread: '已完成',
  statusIdle: '就绪',

  // Memory footer & popover
  memPopoverTitle: '实时物理内存',
  memShellCli: (n: number) => `壳 + CLI(${n})`,
  memVsCodex: '对比 Codex 1503M',
  memSavedPct: (n: number) => `省 ${n}%`,
  memSavedShort: (n: number) => `省 ${n}%`,
  memDomRows: '挂载行数',
  memDisplayRate: '刷新率',
  memStatusTitle: '查看实时物理内存与挂载 DOM 行数',
  switchToDark: '深色外观',
  switchToLight: '浅色外观',
  toggleThemeAria: '切换明暗外观',
  switchLangLabel: 'Switch to English',
  langBadge: '中',
  langToggleTitle: '切换界面语言 (EN / 中文)',

  // Topbar & overflow menu
  rollback: '撤销上轮',
  rollbackTooltip: '撤销上一轮改动快照 (⌘⇧Z)',
  openPreview: '预览',
  openPreviewTooltip: '在浏览器打开预览',
  moreActions: '更多操作',
  openInFinder: '在 Finder 中打开',
  commandPalette: '命令面板',
  zoomIn: '放大',
  zoomOut: '缩小',
  zoomCurrent: (pct: number) => `放大界面 (${pct}%)`,
  closeError: '关闭',

  // Draft stage
  selectFolder: '选择文件夹',
  draftHeadline: '想从哪件事开始？',
  selectCliAria: '选择 CLI 引擎',
  draftChips: [
    {
      label: '梳理项目结构',
      prompt: '简洁梳理这个项目的目录与核心模块，顺便指出明显问题。',
    },
    {
      label: '排查并修复报错',
      prompt: '检查项目里的报错或构建问题，直接修复并验证。',
    },
    {
      label: '启动本地预览',
      prompt: '启动本地开发服务，把可直接访问的预览地址发给我。',
    },
  ],

  // Composer
  composerPlaceholderReady: '输入你想做的事，或输入 / 查看命令…',
  composerPlaceholderNoDir: '先选择一个项目文件夹…',
  attachTitle: '添加文件或粘贴截图 (⌘V)',
  attachAria: '添加附件',
  removeAria: '移除',
  chooseDir: '选择目录',
  openDirInFinder: '在 Finder 中打开目录',
  switchProjectFolder: '切换项目目录',
  switchEngineNewTask: '切换模型、推理强度或引擎',
  switchEngineDraft: '选择模型、推理强度或引擎',
  popFast: '极速模式',
  popEffort: '推理强度',
  popModel: '模型',
  popAgent: '引擎',
  popBack: '返回',
  popDefault: '默认',
  errUpdateConfig: '更新模型配置失败',
  stopTitle: '停止',
  sendStarting: '正在启动…',
  sendTitle: '发送 (Enter)',

  // Slash commands
  slashNew: '在当前项目新建对话',
  slashRollback: '撤销上一轮改动快照',
  slashOpen: '在 Finder 中打开项目目录',
  slashThemeDark: '切换到深色外观',
  slashThemeLight: '切换到浅色外观',
  slashLang: '切换界面语言 (EN / 中文)',
  slashFolder: '选择本地项目目录',

  // Command palette
  paletteAria: '快速切换与命令面板',
  palettePlaceholder: '搜索对话、项目或快捷操作…',
  paletteEmpty: '没有匹配项',
  paletteGroupActions: '操作',
  paletteGroupTasks: '对话',
  paletteGroupProjects: '项目',
  paletteNewTask: '新对话',
  palettePickFolder: '打开本地文件夹…',
  paletteSwitchLang: 'Switch language to English',

  // Time & errors
  justNow: '刚刚',
  errDefault: '操作失败',
  errInit: '初始化失败',
  errLoadHistory: '读取历史记录失败',
  errLoadOlder: '加载更早记录失败',
  errPickFolder: '无法打开目录选择器',
  errCloseTask: '关闭对话失败',
  errSend: '发送失败',
  errApproval: '发送审批结果失败',
  errStop: '停止失败',
  errRollback: '撤销失败',
  errOpenPreview: '打开预览链接失败',
  errOpenPath: '打开本地路径失败',
  errRename: '重命名失败',
  errSaveAttach: '保存附件失败',
  errPasteAttach: '粘贴截图失败',
  errExecPrefix: '执行出错：',
  errNoActiveTask: '当前没有活跃对话',

  // VirtualMessageList & LiteMarkdown
  loadEarlier: '加载更早记录',
  welcomeLead: '直接描述你想改的内容。支持拖入文件、⌘V 贴截图，每轮改动自动保存快照。',
  welcomeChips: [
    {
      label: '梳理项目结构',
      prompt: '简洁梳理这个项目的结构和核心模块。',
    },
    {
      label: '排查并修复报错',
      prompt: '检查项目里有没有报错或构建失败的地方，直接修好并验证。',
    },
    {
      label: '启动本地预览',
      prompt: '启动本地开发预览，并把可访问链接发给我。',
    },
  ],
  copy: '复制',
  copied: '已复制',
  copiedShort: '已复制',
  copyReply: '复制回复',
  reuse: '重用',
  quoteToComposer: '引用到输入框',
  thinkingActive: '思考中…',
  thinkingDone: '思考过程',
  summarizeSteps: (c: StepCounts) => {
    const parts: string[] = [];
    if (c.read > 0) parts.push(`读了 ${c.read} 个文件`);
    if (c.search > 0) parts.push(`搜索 ${c.search} 次`);
    if (c.edit > 0) parts.push(`改了 ${c.edit} 个文件`);
    if (c.shell > 0) parts.push(`执行 ${c.shell} 条命令`);
    if (c.web > 0) parts.push(`联网查询 ${c.web} 次`);
    if (parts.length === 0) {
      parts.push(`已完成 ${c.total} 步`);
    }
    const base = parts.join('，');
    return c.failed > 0 ? `${base}（${c.failed} 项异常）` : base;
  },
  collapse: '收起',
  tailLines: (n: number) => `${n} 行`,
  openFullLog: '打开完整日志文件',
  logLink: '日志',
  workingHint: '处理中…',
  approvalBadge: '需要确认',
  allowBtn: '允许',
  denyBtn: '拒绝',
  approvedMsg: '已允许',
  deniedMsg: '已拒绝',
  modifiedFiles: (n: number) => `改动 ${n} 个文件`,
  previewReady: '本地预览已就绪',
  rollbackTurn: '撤销这轮',
  clickDiffTitle: (path: string) => `查看 ${path} 改动差异`,
  openFileTitle: (path: string) => `打开 ${path}`,
  loadingDiff: '加载差异中…',
  noTextDiff: '（无文本差异）',
  failedDiff: '读取差异失败',
  jumpBottom: '回到底部',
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
