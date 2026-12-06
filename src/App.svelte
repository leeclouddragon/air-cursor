<script lang="ts">
  // 模块定位：AirCursor 主界面——Cursor 3.33 级克制视觉 × 极轻多 CLI（Codex / Claude / Agy）并发调度台。
  // 核心工作流：选目录与 CLI → 提需求 → 审权限 → 人话验收 & 浏览器预览 → 一键退回；关任务即毁进程。
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import CliIcon from './lib/CliIcon.svelte';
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
  let showAgentsSection = $state(true);
  let showProjectsSection = $state(true);
  let showAllIdleRepos = $state(false);
  let collapsedAgents = $state<Record<string, boolean>>({});
  let collapsedProjects = $state<Record<string, boolean>>({});
  let showPalette = $state(false);
  let paletteQuery = $state('');
  let paletteIndex = $state(0);
  let showMetricsPopover = $state(false);
  let showMoreMenu = $state(false);
  let showCliMenu = $state(false);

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
  let unreadTaskIds = $state<Record<string, boolean>>({});

  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();
  let paletteInputEl: HTMLInputElement | undefined = $state();
  let slashIndex = $state(0);
  let lastTextareaRows = 1;

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let errorTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  const activeTask = $derived(
    tasks.find((t) => t.task_id === activeTaskId) ?? null
  );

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

  function sortByUrgency(list: TaskSummary[]): TaskSummary[] {
    return [...list].sort((a, b) => {
      const rank = (s: TaskSummary['status']) =>
        s === 'waiting_approval' ? 0 : s === 'running' ? 1 : 2;
      const ra = rank(a.status);
      const rb = rank(b.status);
      if (ra !== rb) return ra - rb;
      return b.updated_at - a.updated_at;
    });
  }

  const sortedTasks = $derived.by(() => sortByUrgency(tasks));

  interface AgentGroup {
    cliType: CliType;
    label: string;
    available: boolean;
    baselineMb: number;
    tasks: TaskSummary[];
    hasDraft: boolean;
    waitingCount: number;
    runningCount: number;
  }

  const agentGroups = $derived.by((): AgentGroup[] => {
    const primaryOrder: CliType[] = ['codex', 'claude', 'agy'];
    const extraTypes = Array.from(
      new Set(
        tasks
          .map((t) => t.cli_type)
          .filter((ct) => !primaryOrder.includes(ct))
      )
    );
    const orderedTypes: CliType[] = [...primaryOrder, ...extraTypes];

    return orderedTypes.map((cliType) => {
      const info = clis.find((c) => c.cli_type === cliType);
      const groupTasks = sortByUrgency(
        tasks.filter((t) => t.cli_type === cliType)
      );
      return {
        cliType,
        label: cliGroupName(cliType),
        available: info ? info.available : true,
        baselineMb: info?.baseline_cli_mb ?? 60,
        tasks: groupTasks,
        hasDraft: !activeTask && draftDir !== null && selectedCli === cliType,
        waitingCount: groupTasks.filter((t) => t.status === 'waiting_approval')
          .length,
        runningCount: groupTasks.filter((t) => t.status === 'running').length,
      };
    });
  });

  interface ProjectGroup {
    dir: string;
    name: string;
    tasks: TaskSummary[];
    hasDraft: boolean;
    waitingCount: number;
    latestTs: number;
  }

  const activeProjectGroups = $derived.by((): ProjectGroup[] => {
    const byDir = new Map<string, TaskSummary[]>();
    for (const t of tasks) {
      const arr = byDir.get(t.project_dir) ?? [];
      arr.push(t);
      byDir.set(t.project_dir, arr);
    }
    if (!activeTask && draftDir && !byDir.has(draftDir)) {
      byDir.set(draftDir, []);
    }

    const list: ProjectGroup[] = [];
    for (const [dir, listTasks] of byDir.entries()) {
      const sorted = sortByUrgency(listTasks);
      const hasDraft = !activeTask && draftDir === dir;
      const latestTs =
        sorted.length > 0
          ? Math.max(...sorted.map((t) => t.updated_at))
          : Date.now();
      list.push({
        dir,
        name: folderName(dir),
        tasks: sorted,
        hasDraft,
        waitingCount: sorted.filter((t) => t.status === 'waiting_approval')
          .length,
        latestTs,
      });
    }

    return list.sort((a, b) => {
      if (a.waitingCount !== b.waitingCount) return b.waitingCount - a.waitingCount;
      if (a.hasDraft !== b.hasDraft) return a.hasDraft ? -1 : 1;
      return b.latestTs - a.latestTs;
    });
  });

  const idleRepos = $derived.by(() => {
    const activeDirs = new Set(activeProjectGroups.map((g) => g.dir));
    return repos.filter((r) => !activeDirs.has(r));
  });

  const visibleIdleRepos = $derived(
    showAllIdleRepos ? idleRepos : idleRepos.slice(0, 5)
  );

  const currentCliType = $derived(activeTask?.cli_type ?? selectedCli);

  const activeCliInfo = $derived(
    clis.find((c) => c.cli_type === currentCliType) ?? null
  );

  const canGoBack = $derived(navIndex > 0);
  const canGoForward = $derived(
    navIndex >= 0 && navIndex < navHistory.length - 1
  );

  const slashCommands = $derived.by(() => {
    const trimmed = draftText.trimStart();
    if (
      !trimmed.startsWith('/') ||
      trimmed.includes('\n') ||
      trimmed.includes(' ')
    ) {
      return [];
    }
    const q = trimmed.slice(1).toLowerCase();
    const all = [
      {
        cmd: '/new',
        desc: '在当前项目新建任务',
        run: () => {
          draftText = '';
          startDraft(currentDir);
        },
      },
      {
        cmd: '/rollback',
        desc: '退回上一版快照',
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
        desc: theme === 'light' ? '切换到深色主题' : '切换到浅色主题',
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
        group: '操作',
        label: '新建 Agent 任务',
        meta: '⌘N',
        run: () => startDraft(currentDir),
      },
      {
        id: 'act-folder',
        group: '操作',
        label: '选择本地项目文件夹…',
        run: () => handlePickFolder(),
      },
      {
        id: 'act-theme',
        group: '操作',
        label: theme === 'light' ? '切换到深色主题' : '切换到浅色主题',
        run: () => toggleTheme(),
      },
      {
        id: 'act-zoom-in',
        group: '操作',
        label: `放大界面字体 (当前 ${Math.round(uiZoom * 100)}%)`,
        meta: '⌘+',
        run: () => adjustZoom(0.05),
      },
      {
        id: 'act-zoom-out',
        group: '操作',
        label: '缩小界面字体',
        meta: '⌘-',
        run: () => adjustZoom(-0.05),
      },
    ];

    for (const t of tasks) {
      list.push({
        id: `task-${t.task_id}`,
        group: '活跃任务',
        label: t.title,
        meta: `${cliShort(t.cli_type)} · ${folderName(t.project_dir)}`,
        run: () => selectTask(t.task_id),
      });
    }

    for (const r of repos) {
      list.push({
        id: `repo-${r}`,
        group: '本地项目',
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
    if (diffSec < 60) return '刚刚';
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

  function cliShort(type: CliType): string {
    switch (type) {
      case 'codex':
        return 'Codex';
      case 'claude':
        return 'Claude';
      case 'agy':
        return 'Agy';
      default:
        return type;
    }
  }

  function cliGroupName(type: CliType): string {
    switch (type) {
      case 'codex':
        return 'Codex';
      case 'claude':
        return 'Claude Code';
      case 'agy':
        return 'Antigravity';
      default:
        return type;
    }
  }

  function toggleAgentGroup(cliType: CliType) {
    collapsedAgents = {
      ...collapsedAgents,
      [cliType]: !collapsedAgents[cliType],
    };
  }

  function toggleProjectGroup(dir: string) {
    collapsedProjects = {
      ...collapsedProjects,
      [dir]: !collapsedProjects[dir],
    };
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

  function autoResizeComposer() {
    if (!textareaEl) return;
    const val = draftText;
    const lineBreaks = val.split('\n').length;
    const approxRows = Math.min(7, Math.max(lineBreaks, Math.ceil(val.length / 46)));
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
    items = [];
    nextCursor = null;
    totalCount = 0;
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

    // Optimistic message on frame 0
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
      if (showCliMenu) showCliMenu = false;
      if (showMoreMenu) showMoreMenu = false;
      if (showMetricsPopover) showMetricsPopover = false;
      return;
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
      if (idx < sortedTasks.length) {
        e.preventDefault();
        selectTask(sortedTasks[idx].task_id);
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
  <!-- Left Sidebar: Agents-First Multi-CLI Console with Cursor 3.33 Aesthetic -->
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
            class="chrome-btn {showPalette ? 'is-on' : ''}"
            title="搜索任务、项目与命令 (⌘K)"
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
        <!-- Primary Action + Waiting Approval Alert -->
        <nav class="nav-actions">
          <button
            class="nav-row {!activeTask && draftDir ? 'is-active-draft' : ''}"
            onclick={() => startDraft(currentDir)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <path d="M13.5 2.5L2.5 6.8l4.5 1.8 1.8 4.5 4.7-10.6z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            </svg>
            <span>新建任务</span>
            <span class="nav-kbd mono">⌘N</span>
          </button>

          {#if waitingTasks.length > 0}
            <button
              class="waiting-banner"
              onclick={() => selectTask(waitingTasks[0].task_id)}
            >
              <span class="waiting-left">
                <span class="dot dot-waiting"></span>
                <span>{waitingTasks.length} 个任务等你点允许</span>
              </span>
              <span class="mono">→</span>
            </button>
          {/if}
        </nav>

        <!-- Section 1: By Coding Agent Group (with official brand icons) -->
        <section class="side-section">
          <div class="section-head">
            <button
              class="section-toggle"
              onclick={() => (showAgentsSection = !showAgentsSection)}
            >
              <span>Coding Agents</span>
              <span class="section-chev">{showAgentsSection ? '▾' : '▸'}</span>
            </button>
            {#if tasks.length > 0}
              <span class="section-meta mono">{tasks.length} 活跃</span>
            {/if}
          </div>

          {#if showAgentsSection}
            <div class="group-list">
              {#each agentGroups as group (group.cliType)}
                {@const hasChildren = group.tasks.length > 0 || group.hasDraft}
                {@const isExpanded = hasChildren && !collapsedAgents[group.cliType]}
                <div class="side-group">
                  <div
                    class="group-head {group.available ? '' : 'is-disabled'}"
                    role="button"
                    tabindex="0"
                    title={hasChildren
                      ? `${group.label} · ${group.tasks.length} 个任务（点击展开/收起）`
                      : group.available
                        ? `用 ${group.label} 新建任务`
                        : `${group.label} 未安装`}
                    onclick={() => {
                      if (hasChildren) {
                        toggleAgentGroup(group.cliType);
                      } else if (group.available) {
                        startDraft(currentDir, group.cliType);
                      }
                    }}
                    onkeydown={(e) => {
                      if (e.key !== 'Enter') return;
                      if (hasChildren) toggleAgentGroup(group.cliType);
                      else if (group.available) startDraft(currentDir, group.cliType);
                    }}
                  >
                    <span class="group-ico">
                      <CliIcon type={group.cliType} size={15} />
                      {#if group.waitingCount > 0}
                        <span class="ico-pip pip-waiting"></span>
                      {:else if group.runningCount > 0}
                        <span class="ico-pip pip-running"></span>
                      {/if}
                    </span>
                    <span class="group-title">{group.label}</span>

                    <div class="group-right">
                      {#if group.waitingCount > 0}
                        <span class="group-badge badge-wait">{group.waitingCount} 待确认</span>
                      {:else if group.tasks.length > 0}
                        <span class="group-count mono">{group.tasks.length}</span>
                      {:else if !group.available}
                        <span class="group-muted">未装</span>
                      {:else}
                        <span class="group-muted mono">~{Math.round(group.baselineMb)}M</span>
                      {/if}

                      {#if group.available}
                        <button
                          class="group-plus"
                          title={`用 ${group.label} 新建任务`}
                          aria-label={`用 ${group.label} 新建任务`}
                          onclick={(e) => {
                            e.stopPropagation();
                            startDraft(currentDir, group.cliType);
                          }}
                        >
                          +
                        </button>
                      {/if}
                    </div>
                  </div>

                  {#if isExpanded}
                    <div class="group-children">
                      {#if group.hasDraft && draftDir}
                        <div class="session-row active is-draft-row">
                          <span class="session-dot-slot">
                            <span class="dot dot-draft"></span>
                          </span>
                          <span class="row-label">新任务（草稿）</span>
                          <span class="row-pill mono">{folderName(draftDir)}</span>
                        </div>
                      {/if}

                      {#each group.tasks as task (task.task_id)}
                        <div
                          class="session-row {task.task_id === activeTaskId ? 'active' : ''}"
                          role="button"
                          tabindex="0"
                          title={`${task.title} · ${group.label} · ${task.project_dir}（双击改名）`}
                          onclick={() => selectTask(task.task_id)}
                          ondblclick={(e) => startRename(e, task)}
                          onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
                        >
                          <span class="session-dot-slot">
                            {#if task.status === 'running'}
                              <span class="dot dot-running" title="运行中"></span>
                            {:else if task.status === 'waiting_approval'}
                              <span class="dot dot-waiting" title="等你确认权限"></span>
                            {:else if task.status === 'error'}
                              <span class="dot dot-error" title="出错"></span>
                            {:else if unreadTaskIds[task.task_id]}
                              <span class="dot dot-unread" title="后台已完成"></span>
                            {:else}
                              <span class="dot dot-idle" title="就绪"></span>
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
                            <span class="row-wait">待确认</span>
                          {:else}
                            <span class="row-pill mono">{folderName(task.project_dir)}</span>
                          {/if}

                          <button
                            class="row-close"
                            title="关闭任务并立即销毁对应 CLI 进程"
                            aria-label="关闭任务"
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
          {/if}
        </section>

        <!-- Section 2: By Project Group (each session displays its Coding Agent icon + badge) -->
        <section class="side-section">
          <div class="section-head">
            <button
              class="section-toggle"
              onclick={() => (showProjectsSection = !showProjectsSection)}
            >
              <span>按项目</span>
              <span class="section-chev">{showProjectsSection ? '▾' : '▸'}</span>
            </button>
            <button
              class="section-add"
              title="选择本地项目文件夹"
              aria-label="选择本地项目文件夹"
              onclick={handlePickFolder}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                <path d="M8 7v3.4M6.3 8.7h3.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
            </button>
          </div>

          {#if showProjectsSection}
            <div class="group-list">
              {#each activeProjectGroups as proj (proj.dir)}
                {@const isExpanded = !collapsedProjects[proj.dir]}
                <div class="side-group">
                  <div
                    class="group-head"
                    role="button"
                    tabindex="0"
                    title={`${proj.dir}（点击展开/收起）`}
                    onclick={() => toggleProjectGroup(proj.dir)}
                    onkeydown={(e) => e.key === 'Enter' && toggleProjectGroup(proj.dir)}
                  >
                    <span class="group-ico">
                      <svg class="repo-icon" viewBox="0 0 16 16" width="14" height="14" fill="none">
                        <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                      </svg>
                    </span>
                    <span class="group-title">{proj.name}</span>

                    <div class="group-right">
                      {#if proj.waitingCount > 0}
                        <span class="group-badge badge-wait">{proj.waitingCount}</span>
                      {:else if proj.tasks.length > 0}
                        <span class="group-count mono">{proj.tasks.length}</span>
                      {/if}
                      <button
                        class="group-plus"
                        title={`在 ${proj.name} 新建任务`}
                        aria-label={`在 ${proj.name} 新建任务`}
                        onclick={(e) => {
                          e.stopPropagation();
                          startDraft(proj.dir);
                        }}
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {#if isExpanded}
                    <div class="group-children">
                      {#if proj.hasDraft}
                        <div class="session-row active is-draft-row">
                          <span class="session-agent-ico">
                            <CliIcon type={selectedCli} size={13.5} />
                          </span>
                          <span class="row-label">新任务（草稿）</span>
                          <span class="cli-tag mono">{cliShort(selectedCli)}</span>
                        </div>
                      {/if}

                      {#each proj.tasks as task (task.task_id)}
                        <div
                          class="session-row {task.task_id === activeTaskId ? 'active' : ''}"
                          role="button"
                          tabindex="0"
                          title={`${task.title} · ${cliGroupName(task.cli_type)} · ${formatRelTime(task.updated_at)}（双击改名）`}
                          onclick={() => selectTask(task.task_id)}
                          ondblclick={(e) => startRename(e, task)}
                          onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
                        >
                          <span class="session-agent-ico" title={cliGroupName(task.cli_type)}>
                            <CliIcon type={task.cli_type} size={13.5} />
                            {#if task.status === 'running'}
                              <span class="ico-pip pip-running"></span>
                            {:else if task.status === 'waiting_approval'}
                              <span class="ico-pip pip-waiting"></span>
                            {:else if task.status === 'error'}
                              <span class="ico-pip pip-error"></span>
                            {:else if unreadTaskIds[task.task_id]}
                              <span class="ico-pip pip-unread"></span>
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
                            <span class="row-wait">待确认</span>
                          {:else}
                            <span class="cli-tag mono">{cliShort(task.cli_type)}</span>
                          {/if}

                          <button
                            class="row-close"
                            title="关闭任务并立即销毁对应 CLI 进程"
                            aria-label="关闭任务"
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

              {#if visibleIdleRepos.length > 0}
                <div class="idle-repos">
                  {#each visibleIdleRepos as repo (repo)}
                    <button
                      class="repo-row"
                      title={`在 ${repo} 新建任务`}
                      onclick={() => startDraft(repo)}
                    >
                      <span class="group-ico">
                        <svg class="repo-icon" viewBox="0 0 16 16" width="14" height="14" fill="none">
                          <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                        </svg>
                      </span>
                      <span class="row-label">{folderName(repo)}</span>
                      <span class="repo-plus">+</span>
                    </button>
                  {/each}

                  {#if idleRepos.length > 5}
                    <button
                      class="repo-more"
                      onclick={() => (showAllIdleRepos = !showAllIdleRepos)}
                    >
                      {showAllIdleRepos ? '收起' : `还有 ${idleRepos.length - 5} 个目录…`}
                    </button>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}
        </section>
      </div>

      <!-- Honest, Ultra-Clean AirCursor Memory Footer -->
      <footer class="sidebar-footer">
        {#if showMetricsPopover}
          <div
            class="metrics-popover mono"
            role="dialog"
            tabindex="-1"
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => e.key === 'Escape' && (showMetricsPopover = false)}
          >
            <div class="mp-row mp-head">
              <span>实时物理内存</span>
              <span class="mp-green">{metrics.total_mb} MB</span>
            </div>
            <div class="mp-row">
              <span>壳 / CLI({metrics.active_clis})</span>
              <span>{metrics.app_mb}M + {metrics.cli_mb}M</span>
            </div>
            <div class="mp-row">
              <span>对比 Codex 1503M</span>
              <span class="mp-green">省 {savedPercent}%</span>
            </div>
            <div class="mp-row">
              <span>挂载 DOM 行</span>
              <span>{mountedDomRows} / {totalCount || items.length}</span>
            </div>
          </div>
        {/if}

        <button
          class="mem-status"
          title="点击查看实时物理内存与 DOM 节点详情（关掉任务立降内存）"
          onclick={(e) => {
            e.stopPropagation();
            showMetricsPopover = !showMetricsPopover;
          }}
        >
          <span class="dot dot-unread"></span>
          <span class="mem-num mono">{Math.round(metrics.total_mb)} MB</span>
          <span class="mem-saved mono">省 {savedPercent}%</span>
        </button>

        <button
          class="chrome-btn"
          title={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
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
      </footer>
    </aside>
  {/if}

  <!-- Main Pane: Clean Result-Oriented Console (#F7F7F7) -->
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
            <CliIcon type={currentCliType} size={14} />
            <span class="tab-pill-title">
              {activeTask ? activeTask.title : folderName(draftDir!)}
            </span>
          </div>
        {/if}
      </div>

      <!-- Only Real Result-Oriented Controls: Rollback, Preview, Overflow -->
      <div class="main-chrome-right">
        {#if activeTask}
          <button
            class="top-btn"
            title="一键退回上一版快照 (⌘⇧Z)"
            disabled={!activeTask.can_rollback || activeTask.status === 'running'}
            onclick={handleRollback}
          >
            退回上一版
          </button>

          {#if activeTask.preview_url}
            <button
              class="top-btn top-btn-preview"
              title="在系统浏览器打开预览"
              onclick={() =>
                activeTask?.preview_url &&
                handleOpenPreview(activeTask.preview_url)}
            >
              打开预览 ↗
            </button>
          {/if}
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
                disabled={!currentDir}
                onclick={() => {
                  showMoreMenu = false;
                  if (currentDir) handleOpenLocalPath(currentDir);
                }}
              >
                <span>在 Finder 打开项目目录</span>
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
                  adjustZoom(0.05);
                }}
              >
                <span>放大字号</span>
                <span class="mono more-kbd">⌘+</span>
              </button>
              <button
                class="more-item"
                onclick={() => {
                  showMoreMenu = false;
                  adjustZoom(-0.05);
                }}
              >
                <span>缩小字号</span>
                <span class="mono more-kbd">⌘-</span>
              </button>
              <button
                class="more-item"
                onclick={() => {
                  showMoreMenu = false;
                  toggleTheme();
                }}
              >
                <span>{theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}</span>
              </button>
            </div>
          {/if}
        </div>
      </div>
    </header>

    {#if errorNotice}
      <div class="error-strip" role="alert">
        <span>{errorNotice}</span>
        <button class="error-close" onclick={clearError} aria-label="关闭">×</button>
      </div>
    {/if}

    {#if activeTask}
      <VirtualMessageList
        {items}
        hasOlder={nextCursor !== null}
        taskTitle={activeTask.title}
        projectDir={activeTask.project_dir}
        createdAt={activeTask.updated_at}
        isRunning={sending || activeTask.status === 'running'}
        canRollback={activeTask.can_rollback}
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
      <!-- First-Class Multi-CLI Draft Stage -->
      <div class="draft-stage">
        <div class="draft-inner">
          <div class="draft-dir-row">
            <button class="draft-dir-pill mono" onclick={handlePickFolder}>
              <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none">
                <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
              </svg>
              <span>{draftDir ? folderName(draftDir) : '选择项目文件夹'}</span>
              <span class="chev">⌄</span>
            </button>
          </div>

          <h1 class="draft-title">今天想让 Agent 干什么？</h1>

          <!-- Multi-CLI Engine Picker: First-Class AirCursor Control -->
          <div class="cli-pills" role="radiogroup" aria-label="选择底层 CLI 引擎">
            {#each clis.filter((c) => c.cli_type !== 'grok_build') as c}
              <button
                class="cli-pill {selectedCli === c.cli_type ? 'selected' : ''}"
                disabled={!c.available}
                onclick={() => (selectedCli = c.cli_type)}
              >
                <CliIcon type={c.cli_type} size={15} />
                <span class="cli-pill-name">{c.label}</span>
                <span class="cli-pill-mb mono">
                  {c.available ? `~${Math.round(c.baseline_cli_mb)}M` : '未装'}
                </span>
              </button>
            {/each}
          </div>

          <div class="draft-prompts">
            <button
              class="draft-chip"
              onclick={() =>
                handleQuickPrompt('先用人话告诉我这个项目现在有什么功能，顺便看看有没有明显问题')}
            >
              用人话梳理项目现状 ↗
            </button>
            <button
              class="draft-chip"
              onclick={() =>
                handleQuickPrompt('检查项目有没有报错或跑不起来的地方，直接修好并验证')}
            >
              排查报错并直接修好 ↗
            </button>
            <button
              class="draft-chip"
              onclick={() =>
                handleQuickPrompt('帮我启动本地开发预览，并把可以直接点开的网址发给我')}
            >
              启动本地预览发我链接 ↗
            </button>
          </div>
        </div>
      </div>
    {/if}

    <!-- Cursor 3.33 Pure-White 2-Row Composer Card -->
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
              ? '用人话交代要改什么（支持 Cmd+V 贴截图，输入 / 查看快捷命令）…'
              : '先选一个项目文件夹，再交代要改什么…'}
          ></textarea>

          <div class="pill-toolbar">
            <div class="pill-left">
              <button
                class="pill-plus"
                title="附图或选择文件（也支持 Cmd+V 粘贴截图）"
                aria-label="添加附件"
                onclick={() => fileInputEl?.click()}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                  <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                </svg>
              </button>

              <button
                class="dir-chip mono"
                title={activeTask ? '在 Finder 中打开当前目录' : '切换项目文件夹'}
                onclick={() =>
                  activeTask
                    ? handleOpenLocalPath(activeTask.project_dir)
                    : handlePickFolder()}
              >
                {currentDir ? folderName(currentDir) : '选择目录'}
                {#if !activeTask}<span class="chev">⌄</span>{/if}
              </button>
            </div>

            <div class="pill-right">
              <div class="cli-select-wrap">
                <button
                  class="cli-select-btn"
                  title={activeTask
                    ? '切换引擎将在同一项目新建任务'
                    : '切换底层 CLI 引擎'}
                  onclick={(e) => {
                    e.stopPropagation();
                    showCliMenu = !showCliMenu;
                  }}
                >
                  <CliIcon type={currentCliType} size={14} />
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
                        <span class="cli-menu-left">
                          <CliIcon type={c.cli_type} size={14} />
                          <span>{c.label}</span>
                        </span>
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
      </div>
    </footer>
  </main>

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
          placeholder="搜索活跃任务、本地项目或快捷操作…"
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

  /* Sidebar: Cursor 3.33 #EFEFEF / #141414 */
  .sidebar {
    width: 268px;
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

  .nav-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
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
    font-weight: 450;
  }

  .nav-row:hover,
  .nav-row.is-active-draft {
    background: var(--bg-surface-hover);
  }

  .nav-row svg {
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .nav-kbd {
    margin-left: auto;
    font-size: 11px;
    color: var(--text-faint);
  }

  .waiting-banner {
    width: 100%;
    padding: 7px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--amber-border);
    background: var(--bg-approval);
    color: var(--amber);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--fs-sm);
    font-weight: 500;
  }

  .waiting-left {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .side-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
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

  .section-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    font-weight: 500;
    padding: 0;
  }

  .section-toggle:hover {
    color: var(--text-primary);
  }

  .section-chev {
    font-size: 10px;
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

  .section-meta {
    font-size: 11px;
    color: var(--text-faint);
  }

  /* Dual Sidebar Groups: By Coding Agent & By Project */
  .group-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .side-group {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .group-head {
    height: 30px;
    padding: 0 7px 0 9px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    color: var(--text-primary);
  }

  .group-head:hover {
    background: var(--bg-surface-hover);
  }

  .group-head.is-disabled {
    opacity: 0.48;
    cursor: default;
  }

  .group-ico,
  .session-agent-ico,
  .session-dot-slot {
    position: relative;
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .ico-pip {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    border: 1.5px solid var(--bg-sidebar);
  }

  .session-row.active .ico-pip {
    border-color: var(--bg-active);
  }

  .pip-running {
    background: var(--accent);
  }

  .pip-waiting {
    background: var(--amber);
  }

  .pip-unread {
    background: var(--green);
  }

  .pip-error {
    background: var(--red);
  }

  .group-title {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-sm);
    font-weight: 500;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .group-right {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .group-count {
    min-width: 18px;
    height: 17px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 11px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .group-badge {
    height: 17px;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .badge-wait {
    background: var(--bg-approval);
    color: var(--amber);
    border: 1px solid var(--amber-border);
  }

  .group-muted {
    font-size: 11px;
    color: var(--text-faint);
  }

  .group-plus {
    display: none;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    color: var(--text-secondary);
    font-size: 15px;
    line-height: 1;
    align-items: center;
    justify-content: center;
  }

  .group-head:hover .group-plus {
    display: inline-flex;
  }

  .group-head:hover .group-count,
  .group-head:hover .group-muted {
    display: none;
  }

  .group-plus:hover {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .group-children {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .session-row {
    height: 30px;
    padding: 0 7px 0 9px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    min-width: 0;
  }

  .session-row:hover {
    background: var(--bg-surface-hover);
  }

  .session-row.active {
    background: var(--bg-active);
  }

  .is-draft-row .row-label {
    font-style: italic;
    color: var(--text-secondary);
  }

  .row-label {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-sm);
    line-height: 18px;
    font-weight: 420;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .session-row.active .row-label {
    font-weight: 500;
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

  .row-pill {
    font-size: 10.5px;
    color: var(--text-muted);
    max-width: 72px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .row-wait {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--amber);
    flex-shrink: 0;
  }

  .row-close {
    display: none;
    width: 19px;
    height: 19px;
    border-radius: 5px;
    color: var(--text-muted);
    font-size: 15px;
    line-height: 1;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .session-row:hover .row-pill,
  .session-row:hover .row-wait,
  .session-row:hover .cli-tag {
    display: none;
  }

  .session-row:hover .row-close {
    display: inline-flex;
  }

  .row-close:hover {
    background: var(--bg-error);
    color: var(--red);
  }

  .cli-tag {
    font-size: 10.5px;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .session-row.active .cli-tag {
    background: var(--bg-composer);
  }

  .idle-repos {
    margin-top: 2px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .repo-row {
    width: 100%;
    height: 28px;
    padding: 0 8px 0 9px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-sm);
    color: var(--text-secondary);
    text-align: left;
  }

  .repo-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .repo-row .row-label {
    font-size: var(--fs-sm);
    font-weight: 400;
    color: inherit;
  }

  .repo-icon {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .repo-plus {
    opacity: 0;
    font-size: 14px;
    color: var(--text-muted);
  }

  .repo-row:hover .repo-plus {
    opacity: 1;
  }

  .repo-more {
    padding: 4px 9px;
    text-align: left;
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .repo-more:hover {
    color: var(--text-primary);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-draft {
    border: 1.5px solid var(--text-muted);
    background: transparent;
  }

  .dot-idle {
    width: 6px;
    height: 6px;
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

  /* Honest AirCursor Memory Footer */
  .sidebar-footer {
    height: 44px;
    padding: 0 10px 6px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    position: relative;
  }

  .mem-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: var(--radius-md);
    color: var(--text-primary);
  }

  .mem-status:hover {
    background: var(--bg-surface-hover);
  }

  .mem-num {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-primary);
  }

  .mem-saved {
    font-size: 11.5px;
    color: var(--green);
  }

  .metrics-popover {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 48px;
    padding: 10px 12px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    box-shadow: var(--float-shadow);
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 11.5px;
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
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border);
  }

  .mp-green {
    color: var(--green);
  }

  /* Main Pane */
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
    height: 30px;
    padding: 0 11px;
    border-radius: 9px;
    background: var(--bg-pill-tab);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-sm);
    font-weight: 500;
    min-width: 0;
    max-width: min(380px, 100%);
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

  .top-btn {
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    font-size: var(--fs-sm);
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .top-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .top-btn-preview {
    background: var(--bg-summary);
    color: var(--green);
    font-weight: 500;
  }

  .top-btn-preview:hover {
    background: var(--green-solid);
    color: #ffffff;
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
    box-shadow: var(--float-shadow);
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

  /* First-Class Multi-CLI Draft Stage */
  .draft-stage {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 28px;
  }

  .draft-inner {
    width: 100%;
    max-width: 580px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 16px;
  }

  .draft-dir-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    border-radius: 999px;
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    color: var(--text-secondary);
    font-size: var(--fs-sm);
  }

  .draft-dir-pill:hover {
    color: var(--text-primary);
    border-color: var(--border-focus);
  }

  .draft-title {
    font-size: 22px;
    line-height: 28px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .cli-pills {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .cli-pill {
    padding: 7px 13px;
    border-radius: 10px;
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-sm);
    color: var(--text-secondary);
  }

  .cli-pill:hover:not(:disabled) {
    border-color: var(--border-focus);
    color: var(--text-primary);
  }

  .cli-pill.selected {
    border-color: var(--text-primary);
    color: var(--text-primary);
    font-weight: 500;
    box-shadow: var(--composer-shadow);
  }

  .cli-pill-mb {
    font-size: 11px;
    color: var(--text-muted);
  }

  .draft-prompts {
    margin-top: 4px;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .draft-chip {
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--bg-composer);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-sm);
  }

  .draft-chip:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
  }

  /* Pure-White 2-Row Composer Card */
  .composer-dock {
    padding: 6px 28px 18px;
    flex-shrink: 0;
  }

  .composer-col {
    max-width: 720px;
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
    padding: 0 4px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--bg-composer);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }

  .att-remove {
    padding: 0 2px;
    color: var(--text-muted);
    font-size: 13px;
  }

  .pill-box {
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    box-shadow: var(--composer-shadow);
    padding: 12px 10px 9px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .pill-box:focus-within {
    border-color: var(--border-focus);
  }

  .pill-box textarea {
    width: 100%;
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

  .pill-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .pill-left,
  .pill-right {
    display: flex;
    align-items: center;
    gap: 6px;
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

  .dir-chip {
    height: 26px;
    padding: 0 8px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .dir-chip:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .chev {
    font-size: 11px;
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
    gap: 6px;
    font-size: var(--fs-sm);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .cli-select-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .cli-menu {
    position: absolute;
    right: 0;
    bottom: 34px;
    min-width: 184px;
    padding: 4px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    box-shadow: var(--float-shadow);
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

  .cli-menu-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .cli-menu-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .cli-menu-item.selected {
    background: var(--bg-active);
    font-weight: 500;
  }

  .cli-mb {
    font-size: 11px;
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

  /* Slash Command Menu */
  .slash-menu {
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--float-shadow);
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

  /* Cmd+K Palette */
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
</style>
