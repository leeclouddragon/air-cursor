<script lang="ts">
  // 模块定位：Cursor 3.33 (molten) 像素级外壳 × Codex 对话流。
  // 核心交互流：点仓库/New Chat 秒进零开销草稿态（可自由切仓库与 CLI 引擎），真正发第一条消息时才拉起 CLI 并自动命名。
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import VirtualMessageList from './lib/VirtualMessageList.svelte';
  import type {
    ChatItem,
    CliInfo,
    CliType,
    SystemMetrics,
    TaskEventEnvelope,
    TaskSummary,
  } from './lib/types';

  const CODEX_DESKTOP_BASELINE_MB = 1503;
  const THEME_STORAGE_KEY = 'aircursor-theme-v2';
  const SIDEBAR_STORAGE_KEY = 'aircursor-sidebar-collapsed';
  const LAST_TASK_STORAGE_KEY = 'aircursor-last-task';
  const LAST_CLI_STORAGE_KEY = 'aircursor-last-cli';
  const ZOOM_STORAGE_KEY = 'aircursor-zoom';

  type Theme = 'light' | 'dark';

  interface PaletteItem {
    id: string;
    group: string;
    label: string;
    meta?: string;
    run: () => void;
  }

  let theme = $state<Theme>('light');
  let uiZoom = $state(1);
  let sidebarCollapsed = $state(false);
  let showSearch = $state(false);
  let searchQuery = $state('');
  let showPalette = $state(false);
  let paletteQuery = $state('');
  let paletteIndex = $state(0);
  let showMetricsPopover = $state(false);
  let showInspector = $state(false);
  let showMoreMenu = $state(false);
  let showCliMenu = $state(false);
  let inspectorSelectedPath = $state<string | null>(null);
  let inspectorDiffText = $state<string | null>(null);
  let inspectorDiffLoading = $state(false);
  let inspectorDiffError = $state<string | null>(null);

  let clis = $state<CliInfo[]>([]);
  let repos = $state<string[]>([]);
  let tasks = $state<TaskSummary[]>([]);
  let activeTaskId = $state<string | null>(null);
  let draftDir = $state<string | null>(null);
  let selectedCli = $state<CliType>('codex');
  let items = $state<ChatItem[]>([]);
  let nextCursor = $state<number | null>(null);
  let totalCount = $state(0);
  let mountedDomRows = $state(0);

  let navHistory = $state<string[]>([]);
  let navIndex = $state(-1);

  let metrics = $state<SystemMetrics>({
    app_mb: 92.4,
    cli_mb: 0,
    total_mb: 92.4,
    active_clis: 0,
    swap_used_mb: 0,
  });

  let sending = $state(false);
  let errorNotice = $state<string | null>(null);
  let draftText = $state('');
  let pendingAttachments = $state<string[]>([]);

  let renamingTaskId = $state<string | null>(null);
  let renameDraft = $state('');
  let expandedRepos = $state<Record<string, boolean>>({});
  let unreadTaskIds = $state<Record<string, boolean>>({});
  let onlyActiveRepos = $state(false);
  let inspectorTab = $state<'changes' | 'summary'>('changes');

  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();
  let searchInputEl: HTMLInputElement | undefined = $state();
  let paletteInputEl: HTMLInputElement | undefined = $state();
  let slashIndex = $state(0);

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let errorTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  const activeTask = $derived(
    tasks.find((t) => t.task_id === activeTaskId) ?? null
  );

  const latestTurnSummary = $derived.by(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].turn_summary) return items[i].turn_summary!;
    }
    return null;
  });

  const currentDir = $derived(activeTask?.project_dir ?? draftDir);

  const waitingTasks = $derived(
    tasks.filter((t) => t.status === 'waiting_approval')
  );

  const savedPercent = $derived(
    Math.max(
      0,
      Math.round((1 - metrics.total_mb / CODEX_DESKTOP_BASELINE_MB) * 100)
    )
  );

  // Unified Cursor/Codex Agent Sidebar Tree: threads live nested under their repository
  const repoTree = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    const byDir = new Map<string, TaskSummary[]>();

    for (const r of repos) {
      if (!byDir.has(r)) byDir.set(r, []);
    }
    for (const t of tasks) {
      const list = byDir.get(t.project_dir);
      if (list) list.push(t);
      else byDir.set(t.project_dir, [t]);
    }
    if (draftDir && !byDir.has(draftDir)) {
      byDir.set(draftDir, []);
    }

    const nodes = Array.from(byDir.entries())
      .map(([dir, list]) => {
        const sortedThreads = [...list].sort((a, b) => b.updated_at - a.updated_at);
        const name = folderName(dir);
        const matchingThreads = q
          ? sortedThreads.filter(
              (t) =>
                t.title.toLowerCase().includes(q) ||
                name.toLowerCase().includes(q)
            )
          : sortedThreads;
        const nameMatches = !q || name.toLowerCase().includes(q);
        const hasDraft = !activeTask && draftDir === dir;
        const hasRunning = sortedThreads.some((t) => t.status === 'running');
        const hasWaiting = sortedThreads.some((t) => t.status === 'waiting_approval');
        const hasUnread = sortedThreads.some((t) => unreadTaskIds[t.task_id]);
        const latestTs = sortedThreads[0]?.updated_at ?? 0;

        return {
          dir,
          name,
          threads: matchingThreads,
          totalThreads: sortedThreads.length,
          nameMatches,
          hasDraft,
          hasRunning,
          hasWaiting,
          hasUnread,
          latestTs,
        };
      })
      .filter((n) => {
        if (onlyActiveRepos && n.totalThreads === 0 && !n.hasDraft) return false;
        return n.nameMatches || n.threads.length > 0 || n.hasDraft;
      });

    // Keep active/existing thread repos cleanly at top, stable alphabetical order below
    nodes.sort((a, b) => {
      const aActive = a.totalThreads > 0 || a.hasDraft ? 1 : 0;
      const bActive = b.totalThreads > 0 || b.hasDraft ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      if (a.latestTs !== b.latestTs) return b.latestTs - a.latestTs;
      return a.name.localeCompare(b.name);
    });

    return nodes;
  });

  function isRepoExpanded(dir: string, totalThreads: number, hasDraft: boolean): boolean {
    if (dir in expandedRepos) return expandedRepos[dir];
    return totalThreads > 0 || hasDraft;
  }

  function handleRepoClick(dir: string, totalThreads: number, hasDraft: boolean) {
    // Exact Cursor 3.33 behavior: clicking a repo expands/collapses it in-place without hijacking your active chat
    expandedRepos[dir] = !isRepoExpanded(dir, totalThreads, hasDraft);
  }

  function handleNewThreadInRepo(e: MouseEvent, dir: string) {
    e.stopPropagation();
    expandedRepos[dir] = true;
    startDraft(dir);
  }

  const currentCliType = $derived(activeTask?.cli_type ?? selectedCli);

  const activeCliInfo = $derived(
    clis.find((c) => c.cli_type === currentCliType) ?? null
  );

  const canGoBack = $derived(navIndex > 0);
  const canGoForward = $derived(
    navIndex >= 0 && navIndex < navHistory.length - 1
  );

  const isMultiline = $derived(
    draftText.includes('\n') || draftText.length > 44
  );

  const slashCommands = $derived.by(() => {
    const trimmed = draftText.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes('\n') || trimmed.includes(' ')) {
      return [];
    }
    const q = trimmed.slice(1).toLowerCase();
    const all = [
      {
        cmd: '/new',
        desc: '在当前项目开启新对话',
        run: () => {
          draftText = '';
          startDraft(currentDir);
        },
      },
      {
        cmd: '/rollback',
        desc: '退回上一版 Git 快照',
        run: () => {
          draftText = '';
          handleRollback();
        },
      },
      {
        cmd: '/open',
        desc: '在 Finder 中打开当前项目目录',
        run: () => {
          draftText = '';
          if (currentDir) handleOpenLocalPath(currentDir);
        },
      },
      {
        cmd: '/theme',
        desc: theme === 'light' ? '切换到 Cursor Dark 深色主题' : '切换到 Cursor Light 浅色主题',
        run: () => {
          draftText = '';
          toggleTheme();
        },
      },
      {
        cmd: '/folder',
        desc: '选择本地项目文件夹',
        run: () => {
          draftText = '';
          handlePickFolder();
        },
      },
    ];
    return all.filter((c) => c.cmd.slice(1).includes(q) || c.desc.includes(q));
  });

  const paletteItems = $derived.by((): PaletteItem[] => {
    const q = paletteQuery.trim().toLowerCase();
    const list: PaletteItem[] = [
      {
        id: 'act-new',
        group: '快捷操作',
        label: 'New Chat — 新建对话',
        meta: '⌘N',
        run: () => startDraft(currentDir),
      },
      {
        id: 'act-folder',
        group: '快捷操作',
        label: '选择本地项目文件夹…',
        run: () => handlePickFolder(),
      },
      {
        id: 'act-theme',
        group: '快捷操作',
        label: theme === 'light' ? '切换到 Cursor Dark 深色' : '切换到 Cursor Light 浅色',
        run: () => toggleTheme(),
      },
      {
        id: 'act-zoom-in',
        group: '快捷操作',
        label: `放大界面字体 (当前 ${Math.round(uiZoom * 100)}%)`,
        meta: '⌘+',
        run: () => adjustZoom(0.05),
      },
      {
        id: 'act-zoom-out',
        group: '快捷操作',
        label: '缩小界面字体',
        meta: '⌘-',
        run: () => adjustZoom(-0.05),
      },
    ];

    for (const t of tasks) {
      list.push({
        id: `chat-${t.task_id}`,
        group: 'Chats',
        label: t.title,
        meta: `${folderName(t.project_dir)} · ${cliLabel(t.cli_type)}`,
        run: () => selectTask(t.task_id),
      });
    }

    for (const r of repos) {
      list.push({
        id: `repo-${r}`,
        group: 'Repositories',
        label: folderName(r),
        meta: r.replace(/^\/Users\/[^/]+/, '~'),
        run: () => startDraft(r),
      });
    }

    if (!q) return list.slice(0, 14);
    return list
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.meta?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 14);
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  });

  $effect(() => {
    document.documentElement.style.zoom = String(uiZoom);
    try {
      localStorage.setItem(ZOOM_STORAGE_KEY, String(uiZoom));
    } catch {
      // ignore
    }
  });

  $effect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore
    }
  });

  $effect(() => {
    try {
      localStorage.setItem(LAST_CLI_STORAGE_KEY, selectedCli);
    } catch {
      // ignore
    }
  });

  $effect(() => {
    const n = waitingTasks.length;
    document.title = n > 0 ? `(${n} 待确认) AirCursor` : 'AirCursor';
  });

  function showError(err: unknown, fallback = '操作失败') {
    const msg =
      typeof err === 'string'
        ? err
        : err instanceof Error
          ? err.message
          : fallback;
    errorNotice = msg || fallback;
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    errorTimer = window.setTimeout(() => {
      errorNotice = null;
    }, 6500);
  }

  function clearError() {
    errorNotice = null;
    if (errorTimer !== null) {
      window.clearTimeout(errorTimer);
      errorTimer = null;
    }
  }

  function folderName(dir: string): string {
    const clean = dir.replace(/\/+$/, '');
    const parts = clean.split('/');
    return parts[parts.length - 1] || dir;
  }

  function formatRelTime(ts: number): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    return `${Math.floor(diffSec / 86400)}d`;
  }

  function cliLabel(type: CliType): string {
    switch (type) {
      case 'codex':
        return 'Codex CLI';
      case 'claude':
        return 'Claude Code';
      case 'agy':
        return 'Agy CLI';
      default:
        return type;
    }
  }

  function toggleTheme() {
    theme = theme === 'light' ? 'dark' : 'light';
  }

  function adjustZoom(delta: number) {
    uiZoom = Math.min(1.25, Math.max(0.85, Math.round((uiZoom + delta) * 20) / 20));
  }

  function openPalette() {
    showPalette = true;
    paletteQuery = '';
    paletteIndex = 0;
    window.requestAnimationFrame(() => paletteInputEl?.focus());
  }

  function closePalette() {
    showPalette = false;
    paletteQuery = '';
  }

  function runPaletteItem(item: PaletteItem) {
    closePalette();
    item.run();
  }

  function toggleSearch() {
    showSearch = !showSearch;
    if (showSearch) {
      window.requestAnimationFrame(() => searchInputEl?.focus());
    } else {
      searchQuery = '';
    }
  }

  let lastTextareaRows = 1;

  function autoResizeComposer() {
    if (!textareaEl) return;
    // Fast zero-reflow path for single-line typing (avoids WKWebView + macOS IME stalls)
    const val = draftText;
    const lineBreaks = val.split('\n').length;
    const approxRows = Math.min(7, Math.max(lineBreaks, Math.ceil(val.length / 44)));
    if (approxRows === 1 && lastTextareaRows === 1) return;
    lastTextareaRows = approxRows;
    const targetPx = Math.min(168, Math.max(24, approxRows * 24));
    textareaEl.style.height = `${targetPx}px`;
  }

  function focusComposer() {
    window.requestAnimationFrame(() => textareaEl?.focus());
  }

  onMount(async () => {
    try {
      const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
      if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme;
      sidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
      const savedCli = localStorage.getItem(LAST_CLI_STORAGE_KEY) as CliType | null;
      if (savedCli === 'codex' || savedCli === 'claude' || savedCli === 'agy') {
        selectedCli = savedCli;
      }
      const savedZoom = Number(localStorage.getItem(ZOOM_STORAGE_KEY));
      if (savedZoom >= 0.85 && savedZoom <= 1.25) {
        uiZoom = savedZoom;
      }
    } catch {
      // ignore
    }

    try {
      const [detectedClis, initialTasks, initialMetrics, workspaceRepos] =
        await Promise.all([
          ipc.detectClis(),
          ipc.listTasks(),
          ipc.getMetrics(),
          ipc.listWorkspaceRepos(),
        ]);
      clis = detectedClis;
      tasks = initialTasks;
      metrics = initialMetrics;
      repos = workspaceRepos;

      if (!detectedClis.some((c) => c.cli_type === selectedCli && c.available)) {
        const firstAvailable = detectedClis.find((c) => c.available);
        if (firstAvailable) selectedCli = firstAvailable.cli_type;
      }

      if (initialTasks.length > 0) {
        let targetId = initialTasks[0].task_id;
        try {
          const last = localStorage.getItem(LAST_TASK_STORAGE_KEY);
          if (last && initialTasks.some((t) => t.task_id === last)) {
            targetId = last;
          }
        } catch {
          // ignore
        }
        await selectTask(targetId);
      } else if (workspaceRepos.length > 0) {
        draftDir = workspaceRepos[0];
      }

      unlistenEvents = await ipc.onTaskEventsBatch(enqueueStreamBatch);
      unlistenDrop = await ipc.onFileDrop(handleNativeFileDrop);
    } catch (err) {
      showError(err, '初始化失败');
    }

    window.addEventListener('keydown', handleGlobalShortcuts);
    window.addEventListener('click', handleWindowClick);

    metricsTimer = window.setInterval(async () => {
      try {
        metrics = await ipc.getMetrics();
      } catch {
        // ignore
      }
    }, 5000);
  });

  onDestroy(() => {
    unlistenEvents?.();
    unlistenDrop?.();
    window.removeEventListener('keydown', handleGlobalShortcuts);
    window.removeEventListener('click', handleWindowClick);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
    if (errorTimer !== null) window.clearTimeout(errorTimer);
  });

  function handleWindowClick() {
    if (showCliMenu) showCliMenu = false;
    if (showMoreMenu) showMoreMenu = false;
    if (showMetricsPopover) showMetricsPopover = false;
  }

  function diffLineClass(line: string): string {
    if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('@@') ||
      line.startsWith('diff ')
    ) {
      return 'dl-hunk';
    }
    if (line.startsWith('+')) return 'dl-add';
    if (line.startsWith('-')) return 'dl-del';
    return '';
  }

  async function selectInspectorFile(filePath: string) {
    inspectorSelectedPath = filePath;
    inspectorDiffText = null;
    inspectorDiffError = null;
    const snap = latestTurnSummary?.snapshot_id;
    if (!snap || !activeTask) {
      inspectorDiffError = '当前改动无关联 Git 快照（或处于模拟模式）';
      return;
    }
    inspectorDiffLoading = true;
    try {
      const text = await ipc.getFileDiff(activeTask.task_id, snap, filePath);
      inspectorDiffText = text || '（无文本差异）';
    } catch (err) {
      inspectorDiffError =
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : '读取差异失败';
    } finally {
      inspectorDiffLoading = false;
    }
  }

  function toggleInspector() {
    showInspector = !showInspector;
    if (showInspector) {
      const first = latestTurnSummary?.changed_files[0]?.path ?? null;
      if (first && first !== inspectorSelectedPath) {
        void selectInspectorFile(first);
      }
    }
  }

  async function refreshMetrics() {
    try {
      metrics = await ipc.getMetrics();
    } catch {
      // ignore
    }
  }

  function startDraft(dir: string | null, cli?: CliType) {
    clearError();
    if (cli) selectedCli = cli;
    const targetDir = dir ?? currentDir ?? repos[0] ?? null;
    activeTaskId = null;
    draftDir = targetDir;
    if (targetDir) expandedRepos[targetDir] = true;
    items = [];
    nextCursor = null;
    totalCount = 0;
    inspectorSelectedPath = null;
    inspectorDiffText = null;
    inspectorDiffError = null;
    focusComposer();
  }

  async function selectTask(taskId: string, pushHistory = true) {
    clearError();
    activeTaskId = taskId;
    if (unreadTaskIds[taskId]) {
      const nextUnread = { ...unreadTaskIds };
      delete nextUnread[taskId];
      unreadTaskIds = nextUnread;
    }
    const found = tasks.find((t) => t.task_id === taskId);
    if (found) expandedRepos[found.project_dir] = true;
    inspectorSelectedPath = null;
    inspectorDiffText = null;
    inspectorDiffError = null;
    if (pushHistory && navHistory[navIndex] !== taskId) {
      navHistory = [...navHistory.slice(0, navIndex + 1), taskId];
      navIndex = navHistory.length - 1;
    }
    try {
      localStorage.setItem(LAST_TASK_STORAGE_KEY, taskId);
    } catch {
      // ignore
    }
    try {
      const page = await ipc.getMessages(taskId, null, 80);
      items = page.items;
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (err) {
      showError(err, '读取历史记录失败');
    }
  }

  async function goBack() {
    if (!canGoBack) return;
    navIndex -= 1;
    const id = navHistory[navIndex];
    if (tasks.some((t) => t.task_id === id)) {
      await selectTask(id, false);
    }
  }

  async function goForward() {
    if (!canGoForward) return;
    navIndex += 1;
    const id = navHistory[navIndex];
    if (tasks.some((t) => t.task_id === id)) {
      await selectTask(id, false);
    }
  }

  async function loadOlderMessages() {
    if (!activeTaskId || nextCursor === null) return;
    try {
      const page = await ipc.getMessages(activeTaskId, nextCursor, 80);
      items = [...page.items, ...items];
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (err) {
      showError(err, '加载更早记录失败');
    }
  }

  function enqueueStreamBatch(batch: TaskEventEnvelope[]) {
    queuedEvents.push(...batch);
    if (rafHandle === null) {
      rafHandle = window.requestAnimationFrame(() => {
        rafHandle = null;
        const snapshot = queuedEvents;
        queuedEvents = [];
        for (const ev of snapshot) {
          handleStreamEvent(ev);
        }
      });
    }
  }

  function handleStreamEvent(ev: TaskEventEnvelope) {
    const { task_id, payload } = ev;

    if (payload.kind === 'task_title_changed') {
      tasks = tasks.map((task) =>
        task.task_id === task_id
          ? { ...task, title: payload.title, updated_at: ev.timestamp }
          : task
      );
      return;
    }

    if (payload.kind === 'task_status_changed') {
      tasks = tasks.map((t) =>
        t.task_id === task_id
          ? {
              ...t,
              status: payload.status,
              can_rollback: payload.can_rollback ?? t.can_rollback,
              preview_url:
                payload.preview_url !== undefined
                  ? payload.preview_url
                  : t.preview_url,
              updated_at: ev.timestamp,
            }
          : t
      );
      return;
    }

    if (task_id !== activeTaskId) {
      if (payload.kind === 'turn_completed') {
        unreadTaskIds = { ...unreadTaskIds, [task_id]: true };
      }
      return;
    }

    if (payload.kind === 'thinking_delta') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) {
        items[idx] = {
          ...items[idx],
          thinking: (items[idx].thinking ?? '') + payload.delta,
        };
      } else {
        totalCount++;
        items = [
          ...items,
          {
            id: payload.message_id,
            seq: ev.seq,
            role: 'assistant',
            text: '',
            thinking: payload.delta,
            created_at: ev.timestamp,
          },
        ];
      }
      return;
    }

    if (payload.kind === 'text_delta') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) {
        items[idx] = { ...items[idx], text: items[idx].text + payload.delta };
      } else {
        totalCount++;
        items = [
          ...items,
          {
            id: payload.message_id,
            seq: ev.seq,
            role: 'assistant',
            text: payload.delta,
            created_at: ev.timestamp,
          },
        ];
      }
    } else if (payload.kind === 'tool_activity') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) {
        const existing = items[idx].tools ?? [];
        const tIdx = existing.findIndex(
          (x) => x.tool_id === payload.tool.tool_id
        );
        const nextTools =
          tIdx >= 0
            ? existing.map((x, i) => (i === tIdx ? payload.tool : x))
            : [...existing, payload.tool];
        items[idx] = { ...items[idx], tools: nextTools };
      }
    } else if (payload.kind === 'approval_required') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) {
        items[idx] = { ...items[idx], approval: payload.approval };
      }
      tasks = tasks.map((t) =>
        t.task_id === task_id ? { ...t, status: 'waiting_approval' } : t
      );
    } else if (payload.kind === 'turn_completed') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) {
        items[idx] = { ...items[idx], turn_summary: payload.summary };
      }
      tasks = tasks.map((t) =>
        t.task_id === task_id
          ? {
              ...t,
              last_summary: payload.summary.plain_summary,
              preview_url: payload.summary.preview_url ?? t.preview_url,
              can_rollback: true,
            }
          : t
      );
    } else if (payload.kind === 'error') {
      totalCount++;
      items = [
        ...items,
        {
          id: payload.message_id,
          seq: ev.seq,
          role: 'system',
          text: `执行出错：${payload.error}`,
          created_at: ev.timestamp,
        },
      ];
    }
  }

  async function handlePickFolder() {
    clearError();
    try {
      const chosen = await ipc.pickDirectory();
      if (chosen) {
        if (!repos.includes(chosen)) {
          repos = [chosen, ...repos];
        }
        startDraft(chosen);
      }
    } catch (err) {
      showError(err, '无法打开目录选择器');
    }
  }

  function handleSelectCli(cliType: CliType) {
    showCliMenu = false;
    selectedCli = cliType;
    // In an active chat, switching engine starts a clean draft in the same folder with that engine
    if (activeTask && activeTask.cli_type !== cliType) {
      startDraft(activeTask.project_dir, cliType);
    }
  }

  async function handleCloseTask(e: MouseEvent, taskId: string) {
    e.stopPropagation();
    clearError();
    try {
      await ipc.closeTask(taskId);
      const closed = tasks.find((t) => t.task_id === taskId);
      tasks = tasks.filter((t) => t.task_id !== taskId);
      if (activeTaskId === taskId) {
        if (tasks.length > 0) {
          await selectTask(tasks[0].task_id);
        } else {
          startDraft(closed?.project_dir ?? repos[0] ?? null);
        }
      }
      await refreshMetrics();
    } catch (err) {
      showError(err, '关闭任务失败');
    }
  }

  async function handleSend() {
    if (sending || !draftText.trim()) return;
    if (activeTask?.status === 'running') return;
    clearError();

    let dir = activeTask?.project_dir ?? draftDir;
    if (!activeTask && !dir) {
      try {
        dir = await ipc.pickDirectory();
      } catch (err) {
        showError(err, '无法打开目录选择器');
        return;
      }
      if (!dir) return;
      draftDir = dir;
      if (!repos.includes(dir)) repos = [dir, ...repos];
    }

    const text = draftText.trim();
    const attach = [...pendingAttachments];
    draftText = '';
    pendingAttachments = [];
    lastTextareaRows = 1;
    if (textareaEl) textareaEl.style.height = '24px';

    // Optimistic UI on frame 0 so pressing Enter feels instant (0ms perceived lag)
    const pendingId = crypto.randomUUID();
    items = [
      ...items,
      {
        id: pendingId,
        seq: (items.at(-1)?.seq ?? 0) + 1,
        role: 'user',
        text,
        attachments: attach.length ? attach : undefined,
        created_at: Date.now(),
      },
    ];
    sending = true;

    let targetTask = activeTask;
    try {
      if (!targetTask) {
        const cliChoice =
          clis.find((c) => c.cli_type === selectedCli && c.available)?.cli_type ??
          clis.find((c) => c.available)?.cli_type ??
          selectedCli;
        // Leave title undefined so backend auto_title names the chat from the first prompt
        const created = await ipc.createTask(dir!, cliChoice);
        tasks = [created, ...tasks];
        activeTaskId = created.task_id;
        targetTask = created;
        if (navHistory[navIndex] !== created.task_id) {
          navHistory = [...navHistory.slice(0, navIndex + 1), created.task_id];
          navIndex = navHistory.length - 1;
        }
        try {
          localStorage.setItem(LAST_TASK_STORAGE_KEY, created.task_id);
        } catch {
          // ignore
        }
        void refreshMetrics();
      }

      const taskId = targetTask.task_id;
      if (ipc.isTauri) {
        const saved = await ipc.sendMessage(taskId, text, attach);
        if (activeTaskId === taskId) {
          items = items.map((item) => (item.id === pendingId ? saved : item));
          totalCount++;
        }
        return;
      }

      await ipc.sendMessage(taskId, text, attach);
      const page = await ipc.getMessages(taskId, null, 80);
      items = page.items;
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (error) {
      items = items.filter((item) => item.id !== pendingId);
      if (!draftText) {
        draftText = text;
        pendingAttachments = attach;
      }
      showError(error, '发送消息失败');
    } finally {
      sending = false;
    }
  }

  async function handleApproval(approvalId: string, allow: boolean) {
    if (!activeTask) return;
    clearError();
    const idx = items.findIndex((m) => m.approval?.approval_id === approvalId);
    const prev = idx >= 0 ? items[idx].approval?.resolved : undefined;
    if (idx >= 0 && items[idx].approval) {
      items[idx] = {
        ...items[idx],
        approval: {
          ...items[idx].approval!,
          resolved: allow ? 'allowed' : 'denied',
        },
      };
    }
    try {
      await ipc.respondApproval(activeTask.task_id, approvalId, allow);
    } catch (err) {
      if (idx >= 0 && items[idx].approval && prev) {
        items[idx] = {
          ...items[idx],
          approval: { ...items[idx].approval!, resolved: prev },
        };
      }
      showError(err, '发送审批结果失败');
    }
  }

  async function handleStop() {
    if (!activeTask) return;
    try {
      await ipc.stopTask(activeTask.task_id);
    } catch (err) {
      showError(err, '停止失败');
    }
  }

  async function handleRollback() {
    if (!activeTask || !activeTask.can_rollback) return;
    clearError();
    try {
      const updated = await ipc.rollbackLastTurn(activeTask.task_id);
      tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
      const page = await ipc.getMessages(updated.task_id, null, 80);
      items = page.items;
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (err) {
      showError(err, '退回上一版失败');
    }
  }

  async function handleOpenPreview(url: string) {
    try {
      await ipc.openExternalUrl(url);
    } catch (err) {
      showError(err, '打开预览链接失败');
    }
  }

  async function handleOpenLocalPath(path: string) {
    try {
      await ipc.openLocalPath(path);
    } catch (err) {
      showError(err, '打开本地路径失败');
    }
  }

  async function handleLoadFileDiff(
    snapshotId: string,
    filePath: string
  ): Promise<string> {
    if (!activeTask) throw new Error('没有活跃任务');
    return ipc.getFileDiff(activeTask.task_id, snapshotId, filePath);
  }

  function startRename(e: MouseEvent, task: TaskSummary) {
    e.stopPropagation();
    renamingTaskId = task.task_id;
    renameDraft = task.title;
  }

  async function commitRename(taskId: string) {
    const nextTitle = renameDraft.trim();
    renamingTaskId = null;
    if (!nextTitle) return;
    try {
      const updated = await ipc.renameTask(taskId, nextTitle);
      tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
    } catch (err) {
      showError(err, '重命名任务失败');
    }
  }

  async function handleFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;
    try {
      for (const f of Array.from(files)) {
        const buf = new Uint8Array(await f.arrayBuffer());
        const savedPath = await ipc.saveClipboardAttachment(f.name, buf);
        pendingAttachments = [...pendingAttachments, savedPath];
      }
    } catch (err) {
      showError(err, '保存附件失败');
    } finally {
      input.value = '';
    }
  }

  async function handlePaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      try {
        for (const f of Array.from(files)) {
          const buf = new Uint8Array(await f.arrayBuffer());
          const savedPath = await ipc.saveClipboardAttachment(
            f.name || 'paste.png',
            buf
          );
          pendingAttachments = [...pendingAttachments, savedPath];
        }
      } catch (err) {
        showError(err, '粘贴截图失败');
      }
    }
  }

  function handleNativeFileDrop(paths: string[]) {
    if (paths.length === 0) return;
    const first = paths[0];
    const looksLikeFile = /\.[a-zA-Z0-9]{1,8}$/.test(
      first.split('/').pop() || ''
    );
    if (!looksLikeFile && !activeTask) {
      if (!repos.includes(first)) repos = [first, ...repos];
      startDraft(first);
      return;
    }
    pendingAttachments = [...pendingAttachments, ...paths];
  }

  function handleQuickPrompt(prompt: string) {
    draftText = prompt;
    window.requestAnimationFrame(() => {
      autoResizeComposer();
      textareaEl?.focus();
    });
  }

  function handleGlobalShortcuts(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (showPalette) {
        e.preventDefault();
        closePalette();
        return;
      }
      if (showCliMenu) {
        showCliMenu = false;
        return;
      }
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'k' && !e.shiftKey) {
      e.preventDefault();
      if (showPalette) closePalette();
      else openPalette();
      return;
    }
    if (key === '=' || key === '+') {
      e.preventDefault();
      adjustZoom(0.05);
      return;
    }
    if (key === '-') {
      e.preventDefault();
      adjustZoom(-0.05);
      return;
    }
    if (key === '0') {
      e.preventDefault();
      uiZoom = 1;
      return;
    }
    if (key === 'n' && !e.shiftKey) {
      e.preventDefault();
      startDraft(currentDir);
      return;
    }
    if (key === 'b' && !e.shiftKey) {
      e.preventDefault();
      sidebarCollapsed = !sidebarCollapsed;
      return;
    }
    if (key === 'z' && e.shiftKey) {
      if (activeTask?.can_rollback && activeTask.status !== 'running') {
        e.preventDefault();
        handleRollback();
      }
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (idx < tasks.length) {
        e.preventDefault();
        selectTask(tasks[idx].task_id);
      }
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (slashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashIndex = (slashIndex + 1) % slashCommands.length;
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashIndex = (slashIndex - 1 + slashCommands.length) % slashCommands.length;
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        const chosen = slashCommands[Math.min(slashIndex, slashCommands.length - 1)];
        chosen?.run();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  }
</script>

<div class="shell">
  <!-- Cursor 3.33 Seamless macOS Sidebar -->
  {#if !sidebarCollapsed}
    <aside class="sidebar">
      <header class="sidebar-chrome" data-tauri-drag-region>
        <div class="chrome-left">
          <button
            class="chrome-btn"
            title="收起侧栏 (⌘B)"
            aria-label="收起侧栏"
            onclick={() => (sidebarCollapsed = true)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <rect x="2" y="2.75" width="12" height="10.5" rx="2" stroke="currentColor" stroke-width="1.25" />
              <path d="M5.8 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
            </svg>
          </button>
          <button
            class="chrome-btn {showPalette || showSearch ? 'is-on' : ''}"
            title="快速搜索与命令面板 (⌘K)"
            aria-label="搜索"
            onclick={openPalette}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <circle cx="7.2" cy="7.2" r="4.3" stroke="currentColor" stroke-width="1.3" />
              <path d="M10.5 10.5L13.5 13.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
          </button>
        </div>

        <div class="chrome-right">
          <button
            class="chrome-btn"
            disabled={!canGoBack}
            title="上一个任务"
            aria-label="上一个任务"
            onclick={goBack}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path d="M9.8 4L5.8 8l4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <button
            class="chrome-btn"
            disabled={!canGoForward}
            title="下一个任务"
            aria-label="下一个任务"
            onclick={goForward}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path d="M6.2 4l4 4-4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </header>

      <div class="sidebar-scroll">
        {#if showSearch}
          <div class="search-wrap">
            <input
              bind:this={searchInputEl}
              type="text"
              bind:value={searchQuery}
              placeholder="搜索任务或项目…"
            />
          </div>
        {/if}

        <nav class="nav-actions">
          <button
            class="nav-row {!activeTask && draftDir ? 'is-draft' : ''}"
            onclick={() => startDraft(currentDir)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <path d="M13.5 2.5L2.5 6.8l4.5 1.8 1.8 4.5 4.7-10.6z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            </svg>
            <span>New Chat</span>
          </button>

          {#if waitingTasks.length > 0}
            <button
              class="nav-row nav-waiting"
              onclick={() => selectTask(waitingTasks[0].task_id)}
            >
              <span class="dot dot-waiting"></span>
              <span>待确认 ({waitingTasks.length})</span>
            </button>
          {/if}
        </nav>

        <!-- Unified Cursor/Codex Repository -> Agent Thread Tree -->
        <section class="side-section">
          <div class="section-head">
            <span>Repositories</span>
            <button
              class="section-add"
              title="添加本地项目文件夹"
              aria-label="添加文件夹"
              onclick={handlePickFolder}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                <path d="M8 7v3.4M6.3 8.7h3.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
            </button>
          </div>

          <div class="repo-tree">
            {#each repoTree as repo (repo.dir)}
              {@const expanded = isRepoExpanded(repo.dir, repo.totalThreads, repo.hasDraft)}
              <div class="repo-group">
                <div
                  class="repo-row {repo.hasDraft && !expanded ? 'active' : ''}"
                  role="button"
                  tabindex="0"
                  title={repo.totalThreads > 0
                    ? `${repo.dir}（点击展开/收起 ${repo.totalThreads} 个对话）`
                    : `${repo.dir}（点击开始新对话）`}
                  onclick={() => handleRepoClick(repo.dir, repo.totalThreads, repo.hasDraft)}
                  onkeydown={(e) =>
                    e.key === 'Enter' &&
                    handleRepoClick(repo.dir, repo.totalThreads, repo.hasDraft)}
                >
                  <span class="repo-icon-slot" aria-hidden="true">
                    <svg class="icon-folder {repo.totalThreads > 0 || repo.hasDraft ? 'swap-on-hover' : ''}" viewBox="0 0 16 16" width="14" height="14" fill="none">
                      <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                    </svg>
                    {#if repo.totalThreads > 0 || repo.hasDraft}
                      <svg class="icon-chevron" viewBox="0 0 14 14" width="12" height="12" fill="none">
                        {#if expanded}
                          <path d="M3.5 5.25L7 8.75l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        {:else}
                          <path d="M5.25 3.5L8.75 7l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                        {/if}
                      </svg>
                    {/if}
                  </span>

                  <span class="row-label">{repo.name}</span>

                  {#if !expanded}
                    {#if repo.hasWaiting}
                      <span class="dot dot-waiting repo-badge" title="有任务等你确认"></span>
                    {:else if repo.hasRunning}
                      <span class="dot dot-running repo-badge" title="后台 Agent 运行中"></span>
                    {:else if repo.hasUnread}
                      <span class="dot dot-unread repo-badge" title="后台 Agent 已完成"></span>
                    {:else if repo.totalThreads > 0}
                      <span class="repo-count mono">{repo.totalThreads}</span>
                    {/if}
                  {/if}

                  <button
                    class="repo-new-btn"
                    title={`在 ${repo.name} 中新建对话`}
                    aria-label={`在 ${repo.name} 中新建对话`}
                    onclick={(e) => handleNewThreadInRepo(e, repo.dir)}
                  >
                    <svg viewBox="0 0 14 14" width="12" height="12" fill="none">
                      <path d="M7 2.8v8.4M2.8 7h8.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                    </svg>
                  </button>
                </div>

                {#if expanded}
                  <div class="thread-children">
                    {#if repo.threads.length === 0 && !repo.hasDraft}
                      <button
                        class="repo-empty-hint"
                        title={`点击在 ${repo.name} 中开始新对话`}
                        onclick={() => startDraft(repo.dir)}
                      >
                        暂无对话
                      </button>
                    {/if}

                    {#if repo.hasDraft}
                      <div class="thread-row active is-draft-row">
                        <span class="thread-status" aria-hidden="true">
                          <svg viewBox="0 0 14 14" width="12" height="12" fill="none">
                            <path d="M11.5 2.5L2.5 6l3.8 1.5L7.8 11.3l3.7-8.8z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                          </svg>
                        </span>
                        <span class="row-label">New thread</span>
                        <span class="row-time mono">{cliLabel(selectedCli).split(' ')[0]}</span>
                      </div>
                    {/if}

                    {#each repo.threads as task (task.task_id)}
                      <div
                        class="thread-row {task.task_id === activeTaskId ? 'active' : ''}"
                        role="button"
                        tabindex="0"
                        title={`${task.title} (${cliLabel(task.cli_type)}) — 双击重命名`}
                        onclick={() => selectTask(task.task_id)}
                        ondblclick={(e) => startRename(e, task)}
                        onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
                      >
                        <span class="thread-status" aria-hidden="true">
                          {#if task.status === 'running'}
                            <span class="dot dot-running"></span>
                          {:else if task.status === 'waiting_approval'}
                            <span class="dot dot-waiting"></span>
                          {:else if task.status === 'error'}
                            <span class="dot dot-error"></span>
                          {:else if unreadTaskIds[task.task_id]}
                            <span class="dot dot-unread"></span>
                          {:else}
                            <span class="dot dot-idle"></span>
                          {/if}
                        </span>

                        {#if renamingTaskId === task.task_id}
                          <input
                            class="row-rename"
                            type="text"
                            bind:value={renameDraft}
                            onclick={(e) => e.stopPropagation()}
                            onblur={() => commitRename(task.task_id)}
                            onkeydown={(e) => {
                              if (e.key === 'Enter') commitRename(task.task_id);
                              if (e.key === 'Escape') renamingTaskId = null;
                            }}
                          />
                        {:else}
                          <span class="row-label">{task.title}</span>
                        {/if}

                        {#if task.status === 'waiting_approval'}
                          <span class="row-badge-wait">待确认</span>
                        {:else}
                          <span class="row-time">{formatRelTime(task.updated_at)}</span>
                        {/if}

                        <button
                          class="row-close"
                          title="关闭并销毁该 CLI 进程"
                          aria-label="关闭对话"
                          onclick={(e) => handleCloseTask(e, task.task_id)}
                        >
                          ×
                        </button>
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        </section>
      </div>

      <footer class="sidebar-footer">
        <button
          class="footer-profile"
          title={`真实物理内存 ${metrics.total_mb} MB（对比 Codex 桌面端省 ${savedPercent}%）`}
          onclick={(e) => {
            e.stopPropagation();
            showMetricsPopover = !showMetricsPopover;
          }}
        >
          <span class="avatar-dot">A</span>
          <span class="profile-name">AirCursor</span>
        </button>

        <div class="footer-right-btns">
          <button
            class="chrome-btn {onlyActiveRepos ? 'is-filter-on' : ''}"
            title={onlyActiveRepos ? '显示全部仓库' : '仅显示有对话的仓库'}
            aria-label="筛选仓库"
            onclick={() => (onlyActiveRepos = !onlyActiveRepos)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path d="M2.5 4h11M4.5 8h7M6.5 12h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
          </button>

          <button
            class="chrome-btn"
            title={theme === 'light' ? '切换到 Cursor Dark 深色' : '切换到 Cursor Light 浅色'}
            aria-label="切换明暗主题"
            onclick={toggleTheme}
          >
            {#if theme === 'light'}
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M12.6 9.7A5.2 5.2 0 0 1 6.3 3.4a5.3 5.3 0 1 0 6.3 6.3z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
            {:else}
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <circle cx="8" cy="8" r="2.9" stroke="currentColor" stroke-width="1.3" />
                <path d="M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              </svg>
            {/if}
          </button>
        </div>
      </footer>
    </aside>
  {/if}

  <!-- Borderless Seamless Main Pane -->
  <main class="main-pane">
    <header class="main-chrome {sidebarCollapsed ? 'with-lights' : ''}" data-tauri-drag-region>
      <div class="main-chrome-left">
        {#if sidebarCollapsed}
          <button
            class="chrome-btn"
            title="展开侧栏 (⌘B)"
            aria-label="展开侧栏"
            onclick={() => (sidebarCollapsed = false)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <rect x="2" y="2.75" width="12" height="10.5" rx="2" stroke="currentColor" stroke-width="1.25" />
              <path d="M5.8 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
            </svg>
          </button>
        {/if}

        {#if activeTask || draftDir}
          <div class="active-tab-pill">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
              <path d="M4.5 12V8.5M8 12V4M11.5 12V6.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
            <span class="tab-pill-title">
              {activeTask ? activeTask.title : folderName(draftDir!)}
            </span>
          </div>
        {/if}
      </div>

      <div class="main-chrome-right">
        {#if activeTask?.preview_url}
          <button
            class="text-action"
            title="在系统浏览器打开预览"
            onclick={() =>
              activeTask?.preview_url &&
              handleOpenPreview(activeTask.preview_url)}
          >
            Preview
          </button>
        {/if}

        <div class="more-wrap">
          <button
            class="chrome-btn {showMoreMenu ? 'is-on' : ''}"
            title="更多操作"
            aria-label="更多操作"
            onclick={(e) => {
              e.stopPropagation();
              showMoreMenu = !showMoreMenu;
            }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
              <circle cx="3.5" cy="8" r="1.15" />
              <circle cx="8" cy="8" r="1.15" />
              <circle cx="12.5" cy="8" r="1.15" />
            </svg>
          </button>

          {#if showMoreMenu}
            <div
              class="more-menu"
              role="menu"
              tabindex="-1"
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => e.key === 'Escape' && (showMoreMenu = false)}
            >
              <button
                class="more-item"
                disabled={!activeTask?.can_rollback || activeTask?.status === 'running'}
                onclick={() => {
                  showMoreMenu = false;
                  handleRollback();
                }}
              >
                <span>退回上一版快照</span>
                <span class="mono more-kbd">⌘⇧Z</span>
              </button>
              <button
                class="more-item"
                disabled={!currentDir}
                onclick={() => {
                  showMoreMenu = false;
                  if (currentDir) handleOpenLocalPath(currentDir);
                }}
              >
                <span>在 Finder 打开目录</span>
              </button>
              <button
                class="more-item"
                onclick={() => {
                  showMoreMenu = false;
                  openPalette();
                }}
              >
                <span>命令面板</span>
                <span class="mono more-kbd">⌘K</span>
              </button>
              <button
                class="more-item"
                onclick={() => {
                  showMoreMenu = false;
                  toggleTheme();
                }}
              >
                <span>{theme === 'light' ? '切换深色主题' : '切换浅色主题'}</span>
              </button>
            </div>
          {/if}
        </div>

        {#if !showInspector}
          <button
            class="chrome-btn"
            title={latestTurnSummary
              ? `查看本轮改动 (${latestTurnSummary.changed_files.length} 个文件)`
              : '查看改动与 Diff'}
            aria-label="改动与 Diff"
            onclick={() => {
              inspectorTab = 'changes';
              toggleInspector();
            }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <circle cx="4.5" cy="3.8" r="1.4" stroke="currentColor" stroke-width="1.25" />
              <circle cx="11.5" cy="3.8" r="1.4" stroke="currentColor" stroke-width="1.25" />
              <circle cx="4.5" cy="12.2" r="1.4" stroke="currentColor" stroke-width="1.25" />
              <path d="M4.5 5.2v5.6M11.5 5.2c0 2.5-2.5 3-7 3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            </svg>
            {#if latestTurnSummary && latestTurnSummary.changed_files.length > 0}
              <span class="chrome-dot"></span>
            {/if}
          </button>

          <button
            class="chrome-btn"
            title="打开右侧改动面板"
            aria-label="打开右侧面板"
            onclick={toggleInspector}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <rect x="2" y="2.75" width="12" height="10.5" rx="2" stroke="currentColor" stroke-width="1.25" />
              <path d="M10.2 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
            </svg>
          </button>
        {/if}
      </div>
    </header>

    {#if errorNotice}
      <div class="error-strip" role="alert">
        <span>{errorNotice}</span>
        <button class="error-close" onclick={clearError} aria-label="关闭">×</button>
      </div>
    {/if}

    <div class="main-body">
      <div class="chat-column">
        {#if activeTask || draftDir}
          <VirtualMessageList
            {items}
            hasOlder={nextCursor !== null}
            taskTitle={activeTask ? activeTask.title : folderName(draftDir!)}
            projectDir={currentDir ?? ''}
            createdAt={activeTask?.updated_at ?? Date.now()}
            isRunning={sending || activeTask?.status === 'running'}
            canRollback={activeTask?.can_rollback ?? false}
            onLoadOlder={loadOlderMessages}
            onApprove={handleApproval}
            onOpenPreview={handleOpenPreview}
            onOpenLocalPath={handleOpenLocalPath}
            onLoadFileDiff={handleLoadFileDiff}
            onRollback={handleRollback}
            onQuickPrompt={handleQuickPrompt}
            onMountedCountChange={(n) => (mountedDomRows = n)}
          />
        {:else}
          <div class="empty-stage">
            <div class="empty-inner">
              <div class="empty-glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                  <path d="M7 18V12M12 18V6M17 18V10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
                </svg>
              </div>
              <h1 class="empty-h1">AirCursor</h1>
              <p class="empty-desc">
                从左侧 Repositories 点一个项目开始，或直接选择任意本地文件夹。
              </p>
              <button class="btn-pick-folder" onclick={handlePickFolder}>
                选择项目文件夹…
              </button>
            </div>
          </div>
        {/if}

        <!-- Iconic Cursor 3.33 Floating Pill Composer -->
        <footer class="composer-dock">
          <div class="composer-col">
            {#if slashCommands.length > 0}
              <div class="slash-menu" role="menu">
                {#each slashCommands as item, idx}
                  <button
                    class="slash-item {idx === Math.min(slashIndex, slashCommands.length - 1) ? 'active' : ''}"
                    onclick={() => item.run()}
                  >
                    <span class="slash-cmd mono">{item.cmd}</span>
                    <span class="slash-desc">{item.desc}</span>
                  </button>
                {/each}
              </div>
            {/if}

            {#if pendingAttachments.length > 0}
              <div class="attach-strip">
                {#each pendingAttachments as att, idx}
                  <span class="att-pill mono" title={att}>
                    <span>{folderName(att)}</span>
                    <button
                      class="att-remove"
                      aria-label="移除"
                      onclick={() =>
                        (pendingAttachments = pendingAttachments.filter(
                          (_, i) => i !== idx
                        ))}
                    >
                      ×
                    </button>
                  </span>
                {/each}
              </div>
            {/if}

            <!-- Cursor 3.33 2-row pure-white rounded composer card on #F7F7F7 canvas -->
            <div class="pill-box">
              <input
                type="file"
                multiple
                hidden
                bind:this={fileInputEl}
                onchange={handleFilePick}
              />

              <textarea
                bind:this={textareaEl}
                rows="1"
                bind:value={draftText}
                oninput={autoResizeComposer}
                onpaste={handlePaste}
                onkeydown={handleKeydown}
                placeholder={currentDir
                  ? '交代要做什么，或输入 / 快捷命令…'
                  : '先选一个项目文件夹，或直接输入开始…'}
              ></textarea>

              <div class="pill-toolbar">
                <button
                  class="pill-plus"
                  title="附图或选择文件（支持 Cmd+V 粘贴截图）"
                  aria-label="添加附件"
                  onclick={() => fileInputEl?.click()}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                    <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                  </svg>
                </button>

                <div class="pill-right">
                <div class="cli-select-wrap">
                  <button
                    class="cli-select-btn"
                    title={activeTask
                      ? '切换引擎将在同一项目开启新对话'
                      : '选择底层 CLI 引擎'}
                    onclick={(e) => {
                      e.stopPropagation();
                      showCliMenu = !showCliMenu;
                    }}
                  >
                    <span>{activeCliInfo ? activeCliInfo.label : cliLabel(currentCliType)}</span>
                    <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                      <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>

                  {#if showCliMenu}
                    <div
                      class="cli-menu"
                      role="menu"
                      tabindex="-1"
                      onclick={(e) => e.stopPropagation()}
                      onkeydown={(e) => e.key === 'Escape' && (showCliMenu = false)}
                    >
                      {#each clis.filter((c) => c.cli_type !== 'grok_build') as c}
                        <button
                          class="cli-menu-item {currentCliType === c.cli_type ? 'selected' : ''}"
                          disabled={!c.available}
                          onclick={() => handleSelectCli(c.cli_type)}
                        >
                          <span>{c.label}</span>
                          <span class="mono cli-mb">
                            {c.available ? `~${Math.round(c.baseline_cli_mb)}M` : '未装'}
                          </span>
                        </button>
                      {/each}
                    </div>
                  {/if}
                </div>

                {#if activeTask?.status === 'running'}
                  <button
                    class="pill-send pill-stop"
                    title="停止执行"
                    aria-label="停止"
                    onclick={handleStop}
                  >
                    <svg viewBox="0 0 14 14" width="10" height="10" fill="currentColor">
                      <rect x="2.5" y="2.5" width="9" height="9" rx="1.6" />
                    </svg>
                  </button>
                {:else}
                  <button
                    class="pill-send"
                    title={sending ? '正在启动…' : '发送 (Enter)'}
                    aria-label="发送"
                    disabled={sending || !draftText.trim()}
                    onclick={handleSend}
                  >
                    <svg viewBox="0 0 14 14" width="13" height="13" fill="none">
                      <path d="M7 11.2V2.8M3.4 6.2L7 2.6l3.6 3.6" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>
                {/if}
              </div>
              </div>
            </div>

            <div class="composer-foot">
              <button
                class="foot-dir mono"
                title="点击切换项目文件夹"
                onclick={handlePickFolder}
              >
                {currentDir ? folderName(currentDir) : 'Local'} ⌄
              </button>

              <div class="ring-wrap">
                {#if showMetricsPopover}
                  <div
                    class="metrics-popover mono"
                    role="dialog"
                    tabindex="-1"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => e.key === 'Escape' && (showMetricsPopover = false)}
                  >
                    <div class="mp-row mp-head">
                      <span>物理内存</span>
                      <span class="mp-green">{metrics.total_mb} MB</span>
                    </div>
                    <div class="mp-row">
                      <span>壳 / CLI({metrics.active_clis})</span>
                      <span>{metrics.app_mb}M + {metrics.cli_mb}M</span>
                    </div>
                    <div class="mp-row">
                      <span>对比 Codex 桌面端</span>
                      <span class="mp-green">省 {savedPercent}%</span>
                    </div>
                    <div class="mp-row">
                      <span>挂载 DOM 行</span>
                      <span>{mountedDomRows} / {totalCount || items.length}</span>
                    </div>
                  </div>
                {/if}

                <button
                  class="mem-ring-btn"
                  title={`真实物理内存 ${metrics.total_mb} MB · 省 ${savedPercent}%（点击看详情）`}
                  aria-label="内存与性能监控"
                  onclick={(e) => {
                    e.stopPropagation();
                    showMetricsPopover = !showMetricsPopover;
                  }}
                >
                  {#if sending}
                    <span class="foot-right mono">启动中…</span>
                  {:else}
                    <svg class="mem-ring" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                      <circle cx="8" cy="8" r="5.5" fill="none" stroke="var(--border-strong)" stroke-width="1.5" />
                      <circle
                        cx="8"
                        cy="8"
                        r="5.5"
                        fill="none"
                        stroke="var(--text-muted)"
                        stroke-width="1.5"
                        stroke-dasharray="34.56"
                        stroke-dashoffset={Math.max(4, 34.56 * (1 - Math.min(1, metrics.total_mb / CODEX_DESKTOP_BASELINE_MB)))}
                        stroke-linecap="round"
                        transform="rotate(-90 8 8)"
                      />
                    </svg>
                  {/if}
                </button>
              </div>
            </div>
          </div>
        </footer>
      </div>
    </div>
  </main>

  <!-- Full-Height Cursor 3.33 Right Pane (#FFFFFF) with its own Topbar Tabs -->
  {#if showInspector}
    <aside class="inspector-pane">
      <header class="inspector-chrome" data-tauri-drag-region>
        <div class="inspector-tabs">
          <button
            class="insp-tab {inspectorTab === 'changes' ? 'active' : ''}"
            onclick={() => (inspectorTab = 'changes')}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
              <circle cx="4.5" cy="3.8" r="1.35" stroke="currentColor" stroke-width="1.25" />
              <circle cx="11.5" cy="3.8" r="1.35" stroke="currentColor" stroke-width="1.25" />
              <circle cx="4.5" cy="12.2" r="1.35" stroke="currentColor" stroke-width="1.25" />
              <path d="M4.5 5.2v5.6M11.5 5.2c0 2.5-2.5 3-7 3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            </svg>
            <span>Changes</span>
          </button>
          <button
            class="insp-tab {inspectorTab === 'summary' ? 'active' : ''}"
            onclick={() => (inspectorTab = 'summary')}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
              <path d="M3 4.5h10M3 8h7.5M3 11.5h5.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>Summary</span>
          </button>
        </div>

        <div class="inspector-actions">
          {#if activeTask?.can_rollback && activeTask.status !== 'running'}
            <button class="insp-btn" onclick={handleRollback}>退回</button>
          {/if}
          <button
            class="chrome-btn is-on"
            title="收起右侧面板"
            aria-label="收起右侧面板"
            onclick={() => (showInspector = false)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <rect x="2" y="2.75" width="12" height="10.5" rx="2" stroke="currentColor" stroke-width="1.25" />
              <path d="M10.2 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
            </svg>
          </button>
        </div>
      </header>

      <div class="inspector-subbar">
        <span class="inspector-title">
          {inspectorTab === 'changes'
            ? `Changes${latestTurnSummary ? ` · ${latestTurnSummary.changed_files.length}` : ''}`
            : 'Turn Summary'}
        </span>
      </div>

      <div class="inspector-body">
        {#if !latestTurnSummary}
          <div class="inspector-empty">本轮还没有文件改动记录</div>
        {:else if inspectorTab === 'summary'}
          <div class="inspector-summary">
            {latestTurnSummary.plain_summary || '本轮已完成。'}
          </div>
          {#if latestTurnSummary.preview_url}
            <button
              class="insp-open-preview"
              onclick={() => handleOpenPreview(latestTurnSummary.preview_url!)}
            >
              在浏览器打开预览 ↗
            </button>
          {/if}
        {:else}
          <div class="inspector-files mono">
            {#each latestTurnSummary.changed_files as file}
              <button
                class="insp-file-row {inspectorSelectedPath === file.path ? 'active' : ''}"
                onclick={() => selectInspectorFile(file.path)}
              >
                <span class="insp-mark">M</span>
                <span class="insp-path" title={file.path}>{file.path}</span>
                {#if file.additions !== null || file.deletions !== null}
                  <span class="insp-stats">
                    {#if file.additions !== null}<span class="stat-add">+{file.additions}</span>{/if}
                    {#if file.deletions !== null}<span class="stat-del">-{file.deletions}</span>{/if}
                  </span>
                {/if}
              </button>
            {/each}
          </div>

          {#if inspectorSelectedPath}
            <div class="inspector-diff">
              <div class="insp-diff-head mono">{inspectorSelectedPath}</div>
              {#if inspectorDiffLoading}
                <div class="inspector-empty">加载差异中…</div>
              {:else if inspectorDiffError}
                <div class="inspector-empty">{inspectorDiffError}</div>
              {:else if inspectorDiffText}
                <pre class="insp-diff-pre mono">{#each inspectorDiffText.split('\n') as dLine, dIdx}{#if dIdx > 0}{'\n'}{/if}<span class="diff-line {diffLineClass(dLine)}">{dLine}</span>{/each}</pre>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    </aside>
  {/if}

  {#if showPalette}
    <div
      class="palette-backdrop"
      role="presentation"
      onclick={closePalette}
    >
      <div
        class="palette-box"
        role="dialog"
        aria-label="快速切换与命令面板"
        tabindex="-1"
        onclick={(e) => e.stopPropagation()}
        onkeydown={(e) => {
          if (e.key === 'Escape') closePalette();
          if (e.key === 'ArrowDown' && paletteItems.length > 0) {
            e.preventDefault();
            paletteIndex = (paletteIndex + 1) % paletteItems.length;
          }
          if (e.key === 'ArrowUp' && paletteItems.length > 0) {
            e.preventDefault();
            paletteIndex = (paletteIndex - 1 + paletteItems.length) % paletteItems.length;
          }
          if (e.key === 'Enter' && paletteItems.length > 0) {
            e.preventDefault();
            runPaletteItem(paletteItems[Math.min(paletteIndex, paletteItems.length - 1)]);
          }
        }}
      >
        <input
          bind:this={paletteInputEl}
          class="palette-input"
          type="text"
          bind:value={paletteQuery}
          oninput={() => (paletteIndex = 0)}
          placeholder="搜索对话、项目仓库或操作…"
        />
        <div class="palette-list">
          {#if paletteItems.length === 0}
            <div class="palette-empty">没有匹配项</div>
          {:else}
            {#each paletteItems as item, idx (item.id)}
              <button
                class="palette-item {idx === Math.min(paletteIndex, paletteItems.length - 1) ? 'active' : ''}"
                onclick={() => runPaletteItem(item)}
              >
                <span class="palette-tag">{item.group}</span>
                <span class="palette-label">{item.label}</span>
                {#if item.meta}
                  <span class="palette-meta mono">{item.meta}</span>
                {/if}
              </button>
            {/each}
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    height: 100%;
    width: 100%;
    background: var(--bg-canvas);
  }

  .sidebar {
    width: 248px;
    flex-shrink: 0;
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    position: relative;
    user-select: none;
  }

  .sidebar-chrome {
    height: var(--chrome-height);
    padding: 0 10px 0 78px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
  }

  .chrome-left,
  .chrome-right {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .chrome-btn {
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .chrome-btn:hover:not(:disabled),
  .chrome-btn.is-on {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .sidebar-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 4px 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .search-wrap input {
    width: 100%;
    padding: 6px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    color: var(--text-primary);
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    outline: none;
  }

  .nav-actions {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .nav-row {
    width: 100%;
    height: 33px;
    padding: 0 9px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 9px;
    color: var(--text-primary);
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    letter-spacing: var(--ls-base);
    font-weight: 400;
  }

  .nav-row:hover {
    background: var(--bg-surface-hover);
  }

  .nav-row.is-draft {
    background: var(--bg-surface-hover);
    font-weight: 500;
  }

  .nav-row svg {
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .nav-waiting {
    color: var(--amber);
    font-weight: 500;
  }

  .side-section {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .section-head {
    height: 22px;
    padding: 0 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    letter-spacing: var(--ls-xs);
    font-weight: 500;
    color: var(--text-muted);
  }

  .section-add {
    width: 22px;
    height: 22px;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .section-add:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .repo-tree {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .repo-group {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .repo-row {
    width: 100%;
    height: 31px;
    padding: 0 7px 0 8px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    letter-spacing: var(--ls-base);
    font-weight: 400;
    color: var(--text-primary);
    cursor: pointer;
    position: relative;
    text-align: left;
  }

  .repo-empty-hint {
    padding: 4px 8px 6px;
    text-align: left;
    font-size: var(--fs-sm);
    color: var(--text-muted);
    border-radius: var(--radius-sm);
  }

  .repo-empty-hint:hover {
    color: var(--text-primary);
    background: var(--bg-surface-hover);
  }

  .footer-right-btns {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .chrome-btn.is-filter-on {
    color: var(--accent);
  }

  .repo-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .repo-row.active {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .repo-icon-slot {
    width: 15px;
    height: 15px;
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .icon-chevron {
    display: none;
  }

  .repo-row:hover .icon-folder.swap-on-hover {
    display: none;
  }

  .repo-row:hover .icon-chevron {
    display: inline-block;
    color: var(--text-primary);
  }

  .repo-count {
    font-size: 11px;
    color: var(--text-faint);
    padding-right: 2px;
  }

  .repo-badge {
    margin-right: 2px;
  }

  .repo-new-btn {
    display: none;
    width: 22px;
    height: 22px;
    border-radius: 5px;
    color: var(--text-secondary);
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .repo-row:hover .repo-count,
  .repo-row:hover .repo-badge {
    display: none;
  }

  .repo-row:hover .repo-new-btn {
    display: inline-flex;
  }

  .repo-new-btn:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  /* Indented nested Agent Threads under each Repository (pure Cursor whitespace) */
  .thread-children {
    margin-left: 14px;
    padding-left: 6px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-bottom: 4px;
  }

  .thread-row {
    width: 100%;
    height: 31px;
    padding: 0 7px 0 8px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    font-weight: 400;
    color: var(--text-secondary);
    cursor: pointer;
    position: relative;
    text-align: left;
  }

  .thread-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .thread-row.active {
    background: var(--bg-active);
    color: var(--text-primary);
    font-weight: 500;
  }

  .is-draft-row {
    font-style: italic;
  }

  .thread-status {
    width: 13px;
    height: 13px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .row-badge-wait {
    font-size: 11px;
    font-weight: 500;
    color: var(--amber);
    flex-shrink: 0;
  }

  .row-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-rename {
    flex: 1;
    min-width: 0;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--border-focus);
    background: var(--bg-composer);
    color: var(--text-primary);
    font-size: var(--fs-sm);
    outline: none;
  }

  .row-time {
    font-size: 11px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .row-close {
    display: none;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    color: var(--text-muted);
    font-size: 15px;
    line-height: 1;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .thread-row:hover .row-time,
  .thread-row:hover .row-badge-wait {
    display: none;
  }

  .thread-row:hover .row-close {
    display: inline-flex;
  }

  .row-close:hover {
    background: var(--bg-error);
    color: var(--red);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-idle {
    width: 5px;
    height: 5px;
    background: var(--text-faint);
  }

  .dot-running {
    background: var(--accent);
  }

  .dot-waiting {
    background: var(--amber);
  }

  .dot-unread {
    background: var(--green);
  }

  .dot-error {
    background: var(--red);
  }

  .sidebar-footer {
    height: 44px;
    padding: 0 10px 6px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    position: relative;
  }

  .footer-profile {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 4px 7px 4px 4px;
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: var(--fs-base);
    line-height: var(--lh-base);
  }

  .footer-profile:hover {
    background: var(--bg-surface-hover);
  }

  .avatar-dot {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--send-bg);
    color: var(--send-fg);
    font-size: 11px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .profile-name {
    font-weight: 500;
  }

  .profile-mem {
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .metrics-popover {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 48px;
    padding: 9px 11px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    box-shadow: var(--composer-shadow);
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-xs);
    color: var(--text-secondary);
    z-index: 30;
  }

  .mp-row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  .mp-head {
    color: var(--text-primary);
    font-weight: 600;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
  }

  .mp-green {
    color: var(--green);
  }

  .main-pane {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
  }

  .main-chrome {
    height: var(--chrome-height);
    padding: 0 14px 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
    user-select: none;
  }

  .main-chrome.with-lights {
    padding-left: 78px;
  }

  .main-chrome-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
  }

  .active-tab-pill {
    height: 32px;
    padding: 0 12px;
    border-radius: 9px;
    background: var(--bg-pill-tab);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    letter-spacing: var(--ls-base);
    font-weight: 500;
    min-width: 0;
    max-width: min(340px, 100%);
  }

  .active-tab-pill svg {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .tab-pill-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .main-chrome-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .text-action {
    height: 26px;
    padding: 0 9px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-base);
    color: var(--text-secondary);
  }

  .text-action:hover:not(:disabled),
  .text-action.is-on {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .text-action-accent {
    color: var(--green);
    font-weight: 500;
  }

  .error-strip {
    margin: 0 28px 8px;
    padding: 7px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-error);
    border: 1px solid var(--red-border);
    color: var(--red);
    font-size: var(--fs-sm);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .error-close {
    color: var(--red);
    padding: 0 5px;
    font-size: 15px;
  }

  .summary-strip {
    padding: 0 28px 10px;
  }

  .summary-strip-inner {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    font-size: var(--fs-sm);
    color: var(--text-secondary);
  }

  .empty-stage {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .empty-inner {
    max-width: 380px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }

  .empty-glyph {
    color: var(--text-muted);
  }

  .empty-h1 {
    font-size: var(--fs-xl);
    line-height: var(--lh-xl);
    font-weight: 600;
    color: var(--text-primary);
  }

  .empty-desc {
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    color: var(--text-muted);
  }

  .btn-pick-folder {
    margin-top: 6px;
    padding: 7px 15px;
    border-radius: 999px;
    background: var(--send-bg);
    color: var(--send-fg);
    font-size: var(--fs-base);
    font-weight: 500;
  }

  .btn-pick-folder:hover {
    background: var(--send-hover);
  }

  .composer-dock {
    padding: 6px 28px 14px;
    flex-shrink: 0;
  }

  .composer-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .attach-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 8px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }

  .att-remove {
    padding: 0 2px;
    color: var(--text-muted);
    font-size: 13px;
  }

  /* Cursor 3.33 calm 2-row pure-white rounded composer card */
  .pill-box {
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    box-shadow: var(--composer-shadow);
    padding: 11px 10px 9px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .pill-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .slash-menu {
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--composer-shadow);
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .slash-item {
    width: 100%;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    gap: 10px;
    text-align: left;
    color: var(--text-primary);
  }

  .slash-item:hover,
  .slash-item.active {
    background: var(--bg-surface-hover);
  }

  .slash-cmd {
    font-weight: 600;
    color: var(--accent);
    min-width: 82px;
  }

  .slash-desc {
    font-size: var(--fs-sm);
    color: var(--text-secondary);
  }

  /* Cmd+K Quick Switcher Modal (zero blur) */
  .palette-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.24);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 14vh;
    z-index: 100;
  }

  .palette-box {
    width: min(540px, calc(100% - 32px));
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .palette-input {
    width: 100%;
    padding: 13px 16px;
    border: none;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--fs-lg);
    outline: none;
  }

  .palette-input::placeholder {
    color: var(--text-faint);
  }

  .palette-list {
    max-height: 340px;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .palette-empty {
    padding: 18px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--fs-sm);
  }

  .palette-item {
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 10px;
    text-align: left;
    color: var(--text-primary);
    font-size: var(--fs-base);
  }

  .palette-item:hover,
  .palette-item.active {
    background: var(--bg-active);
  }

  .palette-tag {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .palette-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .palette-meta {
    font-size: 11.5px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .pill-box:focus-within {
    border-color: var(--border-focus);
  }

  .pill-plus {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--bg-btn-subtle);
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .pill-plus:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .pill-box textarea {
    flex: 1;
    min-width: 0;
    height: 24px;
    max-height: 168px;
    resize: none;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--fs-lg);
    line-height: 24px;
    letter-spacing: var(--ls-lg);
    padding: 0 2px;
  }

  .pill-box textarea::placeholder {
    color: var(--text-faint);
  }

  .pill-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .cli-select-wrap {
    position: relative;
  }

  .cli-select-btn {
    height: 26px;
    padding: 0 8px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    letter-spacing: var(--ls-sm);
    color: var(--text-secondary);
  }

  .cli-select-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .cli-menu {
    position: absolute;
    right: 0;
    bottom: 34px;
    min-width: 174px;
    padding: 4px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    box-shadow: var(--composer-shadow);
    display: flex;
    flex-direction: column;
    gap: 1px;
    z-index: 40;
  }

  .cli-menu-item {
    width: 100%;
    padding: 6px 9px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--fs-sm);
    color: var(--text-primary);
    text-align: left;
  }

  .cli-menu-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .cli-menu-item.selected {
    background: var(--bg-active);
    font-weight: 500;
  }

  .cli-mb {
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .pill-send {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--send-bg);
    color: var(--send-fg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .pill-send:disabled {
    opacity: 1;
    background: var(--send-disabled-bg);
    color: var(--send-disabled-fg);
  }

  .pill-send:hover:not(:disabled) {
    background: var(--send-hover);
  }

  .pill-stop {
    background: var(--red-solid);
    color: #ffffff;
  }

  .pill-stop:hover {
    background: var(--red-solid-hover);
  }

  .composer-foot {
    padding: 0 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .foot-dir {
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .foot-dir:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .ring-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .mem-ring-btn {
    padding: 2px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .mem-ring-btn:hover {
    background: var(--bg-surface-hover);
  }

  .ring-wrap .metrics-popover {
    left: auto;
    right: 0;
    bottom: 26px;
    width: 230px;
  }

  .main-body {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .chat-column {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .more-wrap {
    position: relative;
  }

  .more-menu {
    position: absolute;
    right: 0;
    top: 32px;
    min-width: 196px;
    padding: 4px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    box-shadow: var(--composer-shadow);
    display: flex;
    flex-direction: column;
    gap: 1px;
    z-index: 40;
  }

  .more-item {
    width: 100%;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--fs-sm);
    color: var(--text-primary);
    text-align: left;
  }

  .more-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .more-kbd {
    font-size: 11px;
    color: var(--text-muted);
  }

  .chrome-btn {
    position: relative;
  }

  .chrome-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--green);
  }

  /* Full-Height Cursor 3.33 Right Pane (#FFFFFF) */
  .inspector-pane {
    width: 390px;
    flex-shrink: 0;
    border-left: 1px solid var(--border);
    background: var(--bg-right-pane);
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .inspector-chrome {
    height: var(--chrome-height);
    padding: 0 12px 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-shrink: 0;
    user-select: none;
  }

  .inspector-tabs {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .insp-tab {
    height: 30px;
    padding: 0 11px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-sm);
    color: var(--text-muted);
  }

  .insp-tab:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .insp-tab.active {
    background: var(--bg-pill-tab);
    color: var(--text-primary);
    font-weight: 500;
  }

  .inspector-subbar {
    height: 36px;
    padding: 0 14px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  .insp-open-preview {
    align-self: flex-start;
    padding: 5px 11px;
    border-radius: var(--radius-md);
    border: 1px solid var(--green-border);
    background: var(--bg-summary);
    color: var(--green);
    font-size: var(--fs-sm);
    font-weight: 500;
  }

  .inspector-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-primary);
  }

  .inspector-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .insp-btn {
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    font-size: var(--fs-xs);
    color: var(--text-secondary);
  }

  .insp-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .inspector-body {
    flex: 1;
    overflow-y: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .inspector-empty {
    padding: 24px 8px;
    text-align: center;
    font-size: var(--fs-sm);
    color: var(--text-muted);
  }

  .inspector-summary {
    padding: 8px 10px;
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    font-size: var(--fs-sm);
    color: var(--text-secondary);
    line-height: 1.5;
  }

  .inspector-files {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .insp-file-row {
    width: 100%;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    gap: 7px;
    text-align: left;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .insp-file-row:hover,
  .insp-file-row.active {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .insp-mark {
    color: var(--amber);
    font-weight: 600;
  }

  .insp-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .insp-stats {
    display: inline-flex;
    gap: 4px;
    font-size: 11px;
    flex-shrink: 0;
  }

  .stat-add {
    color: var(--green);
  }

  .stat-del {
    color: var(--red);
  }

  .inspector-diff {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-code);
    overflow: hidden;
  }

  .insp-diff-head {
    padding: 5px 9px;
    border-bottom: 1px solid var(--border);
    font-size: 11.5px;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .insp-diff-pre {
    padding: 8px 0;
    font-size: 11.5px;
    line-height: 1.48;
    overflow: auto;
    max-height: 360px;
    white-space: pre;
    color: var(--text-secondary);
  }

  .diff-line {
    display: inline-block;
    min-width: 100%;
    padding: 0 9px;
  }

  .dl-add {
    background: var(--diff-add-bg);
    color: var(--green);
  }

  .dl-del {
    background: var(--diff-del-bg);
    color: var(--red);
  }

  .dl-hunk {
    background: var(--diff-hunk-bg);
    color: var(--accent);
  }
</style>
