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

const KEY = 'aircursor-locale-v1';

// Single-key [EN, ZH] table avoids duplicating ~220 property identifiers in the bundle.
const S = {
  collapseSidebar: ['Collapse sidebar (⌘B)', '收起侧栏 (⌘B)'],
  expandSidebar: ['Expand sidebar (⌘B)', '展开侧栏 (⌘B)'],
  searchTooltip: ['Search conversations, projects & commands (⌘K)', '搜索对话、项目与命令 (⌘K)'],
  searchAria: ['Search', '搜索'],
  newTask: ['New conversation', '新对话'],
  newConversationNoProject: ['New conversation (no project)', '新建无项目对话'],
  noProject: ['No project', '无项目'],
  rowPending: ['Approve', '待确认'],
  sectionProjects: ['Projects', '项目'],
  sectionConversations: ['Conversations', '对话'],
  filterAgentAria: ['Filter by agent', '按引擎筛选'],
  filterAllAgents: ['All agents', '全部引擎'],
  showMore: ['Show more', '展开更多'],
  noConversationsInFilter: ['No conversations yet', '暂无对话'],
  pickProjectFolder: ['Add project folder', '打开项目文件夹'],
  notInstalled: ['Not installed', '未安装'],
  draftTitle: ['New conversation', '新对话'],
  doubleClickRename: ['Double-click to rename', '双击重命名'],
  closeTaskTitle: ['Close conversation and stop its CLI process', '关闭对话并停止对应 CLI 进程'],
  closeTaskAria: ['Close conversation', '关闭对话'],
  showLess: ['Show less', '收起'],
  switchToDark: ['Dark mode', '深色外观'],
  switchToLight: ['Light mode', '浅色外观'],
  appearanceTheme: ['Theme', '明暗模式'],
  appearanceModeSystem: ['System', '跟随系统'],
  appearanceModeLight: ['Light', '浅色'],
  appearanceModeDark: ['Dark', '深色'],
  appearancePreset: ['Color preset', '配色预设'],
  appearancePresetCursor: 'Cursor',
  appearancePresetCodex: 'Codex',
  appearancePresetAntigravity: 'Antigravity',
  appearanceAccent: ['Accent', '强调色'],
  appearanceAccentDefault: ['Preset', '默认'],
  appearanceAccentOrange: ['Cursor Orange', 'Cursor 橙'],
  appearanceAccentGraphite: ['Graphite', '石墨灰'],
  appearanceAccentEmerald: ['Emerald', '翡翠绿'],
  appearanceAccentIndigo: ['Indigo', '靛蓝'],
  appearanceContrast: ['Contrast', '对比度'],
  appearanceContrastDefault: ['Default', '标准'],
  appearanceContrastStrong: ['Strong', '高对比'],
  appearanceWidth: ['Width', '对话宽度'],
  widthCompact: ['Compact', '紧凑'],
  widthStandard: ['Standard', '标准'],
  widthWide: ['Wide', '宽幅'],
  appearanceReset: ['Reset', '恢复默认'],
  settingsTabAppearance: ['Appearance', '外观'],
  settingsTabCustomizations: ['Customizations', '扩展配置'],
  settingsTabAutomations: ['Automations', '定时任务'],
  settingsTabGeneral: ['General', '通用'],
  custGroupRules: ['Rules', '规则文件'],
  custGroupMcp: ['MCP Servers', 'MCP 服务'],
  custGroupSkills: ['Skills', '本地 Skills'],
  custEmpty: ['No local skills, rules, or MCP servers found', '未发现本地 Rules、Skills 或 MCP 配置'],
  autoTitlePlaceholder: ['Schedule name', '定时任务名称'],
  autoPromptPlaceholder: ['Prompt to run on schedule', '到点后自动执行的指令'],
  autoAdd: ['Add schedule', '新建定时'],
  autoRunNow: ['Run now', '立即运行'],
  autoEmpty: ['No scheduled tasks yet', '暂无定时任务'],
  genNotifyLabel: ['Desktop notifications', '桌面通知'],
  genNotifyDesc: ['Alert when a background run finishes or needs approval', '后台对话完成或需要审批时发送系统通知'],
  genClisLabel: ['Installed CLIs', '本地 CLI 状态'],
  inspToggle: ['Toggle inspector (⌘I)', '展开或收起右侧检查面板 (⌘I)'],
  inspChanges: ['Changes', '变更'],
  inspLogs: ['Logs', '日志'],
  inspArtifacts: ['Artifacts', '产物'],
  inspRefresh: ['Refresh', '刷新'],
  inspNotGit: ['Open a Git repository to inspect changes', '选择 Git 仓库后可查看文件变更与 Diff'],
  inspCleanTree: ['Working tree is clean', '当前工作区干净，无未提交改动'],
  inspRevert: ['Discard file changes', '还原该文件改动'],
  inspConfirmRevert: ['Confirm', '确认还原'],
  inspLoadingDiff: ['Loading diff', '加载 Diff'],
  inspLoadingLog: ['Loading log', '读取日志'],
  inspEmptyLogs: ['No command logs in this conversation yet', '当前对话暂无命令日志'],
  inspEmptyArtifacts: ['No images or Markdown artifacts yet', '当前对话暂无图片或 Markdown 产物'],
  inspImages: ['Images', '图片'],
  inspDocs: ['Documents', '文档与方案'],
  sectionPinned: ['Pinned', '已置顶'],
  pinTask: ['Pin', '置顶'],
  unpinTask: ['Unpin', '取消置顶'],
  archiveTask: ['Archive', '归档'],
  unarchiveTask: ['Unarchive', '取消归档'],
  forkTask: ['Fork conversation', '分叉新对话'],
  hideArchived: ['Hide archived', '隐藏归档'],
  mentionGroupThreads: ['Conversations', '历史对话'],
  mentionGroupContext: ['Rules & Skills', '规则与 Skills'],
  slashInspect: ['Toggle Changes, Logs & Artifacts inspector', '打开右侧变更、日志与产物面板'],
  slashFork: ['Fork this conversation into a new branch', '从当前对话分叉一个新对话'],
  slashAutomations: ['Manage scheduled tasks', '管理定时自动化任务'],
  slashCustomizations: ['Inspect local Rules, Skills & MCP servers', '查看本地 Rules、Skills 与 MCP 服务'],
  slashAppearance: ['Open Appearance settings', '打开外观与配色设置'],
  settingsLabel: ['Settings', '设置'],
  usageLabel: ['Usage', '用量'],
  usageTitle: ['Provider Usage', '三家用量概览'],
  usageToday: ['Today', '今日'],
  usageWeek: ['7 days', '近 7 天'],
  usageRefresh: ['Refresh usage', '刷新用量'],
  usageLoading: ['Loading usage', '读取本地用量'],
  usageUnused: ['No activity', '暂无记录'],
  usageTotalLabel: ['Total', '合计'],
  usageFooterNote: ['Local read-only', '本地只读统计'],
  switchLangLabel: ['切换到中文', 'Switch to English'],
  openPreview: ['Preview', '预览'],
  openPreviewTooltip: ['Open preview in browser', '在浏览器打开预览'],
  moreActions: ['More actions', '更多操作'],
  openInFinder: ['Reveal in Finder', '在 Finder 中打开'],
  commandPalette: ['Command Palette', '命令面板'],
  zoomIn: ['Zoom In', '放大'],
  zoomOut: ['Zoom Out', '缩小'],
  closeError: ['Dismiss', '关闭'],
  selectFolder: ['Choose folder', '选择文件夹'],
  draftHeadline: ['What should we build?', '想做点什么？'],
  draftProjectLead: ['What should we build in ', '想在 '],
  draftProjectEnd: ['?', ' 里做点什么？'],
  composerPlaceholderReady: ['Ask anything, @ files, / commands', '输入指令，@ 引用文件，/ 查看命令'],
  attachTitle: ['Attach files or paste screenshots (⌘V)', '添加文件或粘贴截图 (⌘V)'],
  attachAria: ['Attach files', '添加附件'],
  removeAria: ['Remove', '移除'],
  switchProjectFolder: ['Change project folder', '切换项目目录'],
  switchEngine: ['Model, effort, or agent', '切换模型、推理强度或引擎'],
  popFast: ['Fast', '极速模式'],
  popEffort: ['Effort', '推理强度'],
  popModel: ['Model', '模型'],
  popAgent: ['Agent', '引擎'],
  popMode: ['Mode', '模式'],
  modeDefault: ['Ask', '默认确认'],
  modePlan: ['Plan', '只读规划'],
  modeAuto: ['Auto', '自动执行'],
  modeDefaultDesc: ['Ask before running sensitive commands', '执行高风险命令前先询问'],
  modePlanDesc: ['Read-only planning without modifying files', '只读分析与出方案，不改文件'],
  modeAutoDesc: ['Run tools and edits without confirmation prompts', '自动执行工具与修改，免反复确认'],
  popDefault: ['Default', '默认'],
  queuedHint: ['Sends when current turn finishes', '当前轮结束后自动发出'],
  queuedSendNow: ['Send now', '立刻插队发送'],
  queuedEdit: ['Edit', '编辑'],
  mentionFilesTitle: ['Project files', '项目文件'],
  slashGroupCommands: ['Commands', '快捷命令'],
  slashGroupSkills: ['Skills', '本机 Skills'],
  quoteSelection: ['Quote', '引用'],
  retryBtn: ['Retry', '重试'],
  findPlaceholder: ['Find in conversation', '搜索当前对话'],
  findNoMatches: '0/0',
  findPrev: ['Previous match', '上一条匹配'],
  findNext: ['Next match', '下一条匹配'],
  openOriginal: ['Reveal in Finder', '在 Finder 中显示'],
  closeLightbox: ['Close preview', '关闭预览'],
  loadingPreview: ['Loading preview', '加载预览中'],
  queueSendTitle: ['Queue message (Enter)', '加入待发队列 (Enter)'],
  errUpdateConfig: ['Failed to update model config', '更新模型配置失败'],
  stopTitle: ['Stop', '停止'],
  sendStarting: ['Starting', '启动中'],
  sendTitle: ['Send (Enter)', '发送 (Enter)'],
  slashNew: ['Start a new conversation in this project', '在当前项目新建对话'],
  slashOpen: ['Reveal project folder in Finder', '在 Finder 中打开项目目录'],
  slashThemeDark: ['Switch to Dark mode', '切换到深色外观'],
  slashThemeLight: ['Switch to Light mode', '切换到浅色外观'],
  slashLang: ['Switch UI language (EN / 中文)', '切换界面语言 (EN / 中文)'],
  slashFolder: ['Choose local project folder', '选择本地项目目录'],
  slashCopy: ['Copy last assistant reply', '复制最新一条回复'],
  slashExport: ['Copy conversation as Markdown', '复制完整对话为 Markdown'],
  slashFind: ['Find in current conversation', '搜索当前对话'],
  slashStop: ['Stop current run', '停止当前运行'],
  hudCopied: ['Copied', '已复制'],
  hudExported: ['Copied Markdown', '已复制 Markdown'],
  hudStopped: ['Stopped', '已停止'],
  dropHint: ['Drop files or images to attach', '松开以添加文件或图片'],
  exportMarkdown: ['Copy as Markdown', '复制为 Markdown'],
  copyLastReply: ['Copy last reply', '复制最新回复'],
  findInChat: ['Find in conversation', '搜索对话'],
  paletteAria: ['Quick switch and command palette', '快速切换与命令面板'],
  palettePlaceholder: ['Search conversations, projects, or commands', '搜索对话、项目或命令'],
  paletteEmpty: ['No matching results', '没有匹配项'],
  paletteGroupActions: ['Actions', '操作'],
  paletteGroupTasks: ['Conversations', '对话'],
  paletteGroupProjects: ['Projects', '项目'],
  paletteNewTask: ['New conversation', '新对话'],
  palettePickFolder: ['Open folder', '打开文件夹'],
  paletteSwitchLang: ['Switch language to 中文', 'Switch language to English'],
  justNow: ['now', '刚刚'],
  errDefault: ['Action failed', '操作失败'],
  errInit: ['Initialization failed', '初始化失败'],
  errLoadHistory: ['Failed to load history', '读取历史记录失败'],
  errLoadOlder: ['Failed to load earlier messages', '加载更早记录失败'],
  errPickFolder: ['Failed to open folder picker', '无法打开目录选择器'],
  errCloseTask: ['Failed to close thread', '关闭对话失败'],
  errSend: ['Failed to send message', '发送失败'],
  errApproval: ['Failed to send approval decision', '发送审批结果失败'],
  errStop: ['Failed to stop thread', '停止失败'],
  errOpenPreview: ['Failed to open preview URL', '打开预览链接失败'],
  errOpenPath: ['Failed to open local path', '打开本地路径失败'],
  errRename: ['Failed to rename thread', '重命名失败'],
  errSaveAttach: ['Failed to save attachment', '保存附件失败'],
  errPasteAttach: ['Failed to paste screenshot', '粘贴截图失败'],
  errExecPrefix: ['Execution error: ', '执行出错：'],
  loadEarlier: ['Load earlier messages', '加载更早记录'],
  welcomeLead: ['Describe what you want changed. Files and screenshots (⌘V) work out of the box.', '直接描述你想改的内容，支持拖入文件和 ⌘V 粘贴截图。'],
  copy: ['Copy', '复制'],
  copied: ['Copied', '已复制'],
  copyReply: ['Copy reply', '复制回复'],
  reuse: ['Reuse', '重用'],
  quoteToComposer: ['Quote into input', '引用到输入框'],
  thinkingActive: ['Thinking', '思考中'],
  thinkingDone: ['Thought process', '思考过程'],
  stepFailed: ['Failed', '失败'],
  collapse: ['Hide', '收起'],
  openFullLog: ['Open full log file', '打开完整日志文件'],
  logLink: ['Log', '日志'],
  workingHint: ['Working', '处理中'],
  approvalBadge: ['Approval required', '需要确认'],
  allowBtn: ['Allow', '允许'],
  denyBtn: ['Deny', '拒绝'],
  approvedMsg: ['Allowed', '已允许'],
  deniedMsg: ['Denied', '已拒绝'],
  previewReady: ['Local preview ready', '本地预览已就绪'],
  jumpBottom: ['Jump to bottom', '回到底部'],
} as const;

type StringKey = keyof typeof S;
type StringMap = Record<StringKey, string>;

function pickStrings(idx: 0 | 1): StringMap {
  const out = {} as StringMap;
  for (const k in S) {
    const v = S[k as StringKey];
    out[k as StringKey] = typeof v === 'string' ? v : v[idx];
  }
  return out;
}

function mkDict(z: boolean) {
  return {
    ...pickStrings(z ? 1 : 0),
    pendingTitle: (n: number) => (z ? `(${n} 待确认) AirCursor` : `(${n} pending) AirCursor`),
    moreProjects: (n: number) => (z ? `其余 ${n} 个` : `${n} more`),
    newTaskInProject: (name: string) => (z ? `在 ${name} 新建对话` : `New conversation in ${name}`),
    autoEvery: (m: number) =>
      m >= 1440 ? (z ? `每 ${Math.round(m / 1440)} 天` : `Every ${Math.round(m / 1440)}d`) : m >= 60 ? (z ? `每 ${Math.round(m / 60)} 小时` : `Every ${Math.round(m / 60)}h`) : z ? `每 ${m} 分钟` : `Every ${m}m`,
    showArchived: (n: number) => (z ? `已归档 (${n})` : `Archived (${n})`),
    usageChats: (n: number) => (z ? `${n} 个对话` : n === 1 ? '1 chat' : `${n} chats`),
    usageCached: (pct: number) => (z ? `缓存 ${pct}%` : `${pct}% cached`),
    usageQuota: (pct: number, win: string) => (z ? `${win} 额度已用 ${pct}%` : `${pct}% of ${win} limit`),
    usageResetsIn: (dur: string) => (z ? `${dur} 后重置` : `resets in ${dur}`),
    zoomCurrent: (pct: number) => (z ? `放大界面 (${pct}%)` : `Zoom In (${pct}%)`),
    queuedHeader: (n: number) => (z ? `待发队列 (${n})` : `Queued (${n})`),
    stepsSummary: (done: number, total: number) => (z ? `执行步骤 · ${done}/${total}` : `Steps · ${done}/${total}`),
    thoughtFor: (secs: number) => (z ? `思考了 ${secs} 秒` : `Thought for ${secs}s`),
    failedSteps: (n: number) => (z ? `${n} 项失败` : `${n} failed`),
    tailLines: (n: number) => (z ? `${n} 行` : `${n} ${n === 1 ? 'line' : 'lines'}`),
    modifiedFiles: (n: number) => (z ? `改动 ${n} 个文件` : n === 1 ? '1 file changed' : `${n} files changed`),
    openFileTitle: (path: string) => (z ? `打开 ${path}` : `Open ${path}`),
    generalChips: z
      ? [
          { label: '聊聊想法', prompt: '帮我梳理一个想法，先问问我想做什么。' },
          { label: '规划新项目', prompt: '帮我规划一个新项目，先问问我希望做出什么。' },
        ]
      : [
          { label: 'Explore an idea', prompt: 'Help me explore an idea. Ask me what I have in mind.' },
          { label: 'Plan a project', prompt: 'Help me plan a new project. Start by asking what I want to build.' },
        ],
    draftChips: z
      ? [
          { label: '梳理项目结构', prompt: '简洁梳理这个项目的目录与核心模块，顺便指出明显问题。' },
          { label: '排查并修复报错', prompt: '检查项目里的报错或构建问题，直接修复并验证。' },
          { label: '启动本地预览', prompt: '启动本地开发服务，把可直接访问的预览地址发给我。' },
        ]
      : [
          { label: 'Summarize codebase', prompt: 'Give me a concise overview of how this project is structured and flag any obvious issues.' },
          { label: 'Find & fix errors', prompt: 'Check the project for errors or build issues, fix them directly, and verify.' },
          { label: 'Start local preview', prompt: 'Start the local dev server and share the clickable localhost preview URL.' },
        ],
    summarizeSteps: (c: StepCounts) => {
      const p: string[] = [];
      if (z) {
        if (c.read) p.push(`读了 ${c.read} 个文件`);
        if (c.search) p.push(`搜索 ${c.search} 次`);
        if (c.edit) p.push(`改了 ${c.edit} 个文件`);
        if (c.shell) p.push(`执行 ${c.shell} 条命令`);
        if (c.web) p.push(`联网查询 ${c.web} 次`);
        return p.length ? p.join('，') : `已完成 ${c.total} 步`;
      }
      if (c.read) p.push(`Read ${c.read} ${c.read === 1 ? 'file' : 'files'}`);
      if (c.search) p.push(`${c.search} ${c.search === 1 ? 'search' : 'searches'}`);
      if (c.edit) p.push(`edited ${c.edit} ${c.edit === 1 ? 'file' : 'files'}`);
      if (c.shell) p.push(`ran ${c.shell} ${c.shell === 1 ? 'command' : 'commands'}`);
      if (c.web) p.push(`${c.web} web ${c.web === 1 ? 'lookup' : 'lookups'}`);
      if (!p.length) return `Completed ${c.total} ${c.total === 1 ? 'step' : 'steps'}`;
      p[0] = p[0][0].toUpperCase() + p[0].slice(1);
      return p.join(', ');
    },
  };
}

const dicts = { en: mkDict(false), zh: mkDict(true) };
const initial = (): Locale => {
  try {
    const v = typeof window !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (v === 'en' || v === 'zh') return v;
  } catch {
    // ignore
  }
  return 'en';
};

let currentLocale = $state<Locale>(initial());

export const i18n = {
  get locale() {
    return currentLocale;
  },
  get t() {
    return dicts[currentLocale];
  },
  setLocale(next: Locale) {
    currentLocale = next;
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // ignore
    }
  },
  toggle() {
    this.setLocale(currentLocale === 'en' ? 'zh' : 'en');
  },
};
