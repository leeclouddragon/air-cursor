<script lang="ts">
  // AirCursor — 90/100 克制优雅 × macOS Tahoe Liquid Glass × 120Hz ProMotion 控制台
  // Less is more：单一冷静侧栏（Projects / Agents 液态玻璃透镜切换）+ 悬浮液态玻璃顶栏与输入胶囊 + 120Hz 物理弹簧缩放
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import { i18n } from './lib/i18n.svelte';
  import CliIcon from './lib/CliIcon.svelte';
  import VirtualMessageList from './lib/VirtualMessageList.svelte';
  import {
    GlassButton,
    GlassCard,
    GlassLayer,
    GlassLens,
    GlassSwap,
    GlassSwitch,
    setGlassTempo,
  } from './lib/liquid-glass';
  import {
    SPRING,
    SpringValue,
    createStreamSmoother,
    macosBackdrop,
    macosCanvasReveal,
    macosPageSlide,
    macosPop,
    macosPopover,
    macosSheet,
    macosSlide,
    probeEffectiveFps,
    withThemeTransition,
  } from './lib/motion';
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
  const SIDEBAR_MODE_STORAGE_KEY = 'aircursor-sidebar-mode-v1';
  const LAST_TASK_STORAGE_KEY = 'aircursor-last-task';
  const LAST_CLI_STORAGE_KEY = 'aircursor-last-cli';
  const CLI_CONFIGS_STORAGE_KEY = 'aircursor-cli-configs-v1';
  const ZOOM_STORAGE_KEY = 'aircursor-zoom';

  type Theme = 'light' | 'dark';
  type SidebarMode = 'projects' | 'agents';
  type ConfigMenuPage = 'root' | 'model' | 'effort' | 'agent';

  interface CliRuntimePrefs {
    model?: string;
    effort?: string;
    fast_mode?: boolean;
  }

  interface PaletteItem {
    id: string;
    group: string;
    label: string;
    meta?: string;
    run: () => void;
  }

  let theme = $state<Theme>('light');
  let uiZoom = $state(1);
  let committedZoom = $state(1);
  let visualZoom = $state(1);
  let showZoomHud = $state(false);
  let displayHz = $state(120);

  let sidebarCollapsed = $state(false);
  let sidebarMode = $state<SidebarMode>('projects');
  let sidebarSlideDir = $state<1 | -1>(1);
  let showAllIdleRepos = $state(false);
  let collapsedAgents = $state<Record<string, boolean>>({});
  let collapsedProjects = $state<Record<string, boolean>>({});

  let showPalette = $state(false);
  let paletteQuery = $state('');
  let paletteIndex = $state(0);
  let showMetricsPopover = $state(false);
  let showMoreMenu = $state(false);
  let showCliMenu = $state(false);
  let configMenuPage = $state<ConfigMenuPage>('root');
  let configSlideDir = $state<1 | -1>(1);
  let cliPrefs = $state<Record<string, CliRuntimePrefs>>({});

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

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let errorTimer: number | null = null;
  let zoomHudTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  // 120Hz continuous GPU spring zoom (settles cleanly onto pixel-sharp CSS zoom)
  const zoomSpring = new SpringValue(1, SPRING.ZOOM, (val, settled) => {
    visualZoom = val;
    if (settled) {
      committedZoom = val;
      visualZoom = val;
      document.documentElement.style.zoom = String(val);
    }
  });

  const zoomScaleRatio = $derived(
    committedZoom > 0 ? visualZoom / committedZoom : 1
  );

  // 120Hz adaptive stream smoother for buttery-smooth token cadence
  const streamSmoother = createStreamSmoother((entries) => {
    for (const entry of entries) {
      if (entry.taskId !== activeTaskId) continue;
      applySmoothedDelta(
        entry.messageId,
        entry.field,
        entry.delta,
        entry.seq,
        entry.timestamp
      );
    }
  });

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

  const visibleClis = $derived(clis.filter((c) => c.cli_type !== 'grok_build'));

  const currentCliType = $derived(activeTask?.cli_type ?? selectedCli);

  const activeCliInfo = $derived(
    clis.find((c) => c.cli_type === currentCliType) ?? null
  );

  const activeCliModels = $derived(activeCliInfo?.models ?? []);

  const currentModelId = $derived.by(() => {
    const explicit = activeTask?.model ?? cliPrefs[currentCliType]?.model;
    if (explicit) return explicit;
    return activeCliInfo?.default_model ?? activeCliModels[0]?.id ?? null;
  });

  const currentModelObj = $derived(
    activeCliModels.find((m) => m.id === currentModelId) ?? null
  );

  const currentModelLabel = $derived(
    currentModelObj?.label ??
      currentModelId ??
      activeCliInfo?.label ??
      cliLabel(currentCliType)
  );

  const activeModelEfforts = $derived(currentModelObj?.efforts ?? []);

  const currentEffort = $derived.by(() => {
    const explicit = activeTask?.effort ?? cliPrefs[currentCliType]?.effort;
    if (
      explicit &&
      (activeModelEfforts.length === 0 || activeModelEfforts.includes(explicit))
    ) {
      return explicit;
    }
    const cliDef = activeCliInfo?.default_effort;
    if (
      cliDef &&
      currentModelId === activeCliInfo?.default_model &&
      (activeModelEfforts.length === 0 || activeModelEfforts.includes(cliDef))
    ) {
      return cliDef;
    }
    return (
      currentModelObj?.default_effort ??
      cliDef ??
      activeModelEfforts[0] ??
      null
    );
  });

  const currentFastMode = $derived(
    Boolean(
      activeCliInfo?.supports_fast &&
        (activeTask ? activeTask.fast_mode : cliPrefs[currentCliType]?.fast_mode)
    )
  );

  function formatEffort(eff: string | null): string {
    if (!eff) return i18n.t.popDefault;
    switch (eff.toLowerCase()) {
      case 'low':
        return 'Low';
      case 'medium':
        return 'Medium';
      case 'high':
        return 'High';
      case 'xhigh':
        return 'XHigh';
      case 'max':
        return 'Max';
      case 'ultra':
        return 'Ultra';
      default:
        return eff;
    }
  }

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
        desc: i18n.t.slashNew,
        run: () => {
          draftText = '';
          startDraft(currentDir);
        },
      },
      {
        cmd: '/rollback',
        desc: i18n.t.slashRollback,
        run: () => {
          draftText = '';
          handleRollback();
        },
      },
      {
        cmd: '/open',
        desc: i18n.t.slashOpen,
        run: () => {
          draftText = '';
          if (currentDir) handleOpenLocalPath(currentDir);
        },
      },
      {
        cmd: '/theme',
        desc: theme === 'light' ? i18n.t.slashThemeDark : i18n.t.slashThemeLight,
        run: () => {
          draftText = '';
          toggleTheme();
        },
      },
      {
        cmd: '/lang',
        desc: i18n.t.slashLang,
        run: () => {
          draftText = '';
          i18n.toggle();
        },
      },
      {
        cmd: '/folder',
        desc: i18n.t.slashFolder,
        run: () => {
          draftText = '';
          handlePickFolder();
        },
      },
    ];
    return all.filter(
      (c) => c.cmd.slice(1).includes(q) || c.desc.toLowerCase().includes(q)
    );
  });

  const paletteItems = $derived.by((): PaletteItem[] => {
    const q = paletteQuery.trim().toLowerCase();
    const list: PaletteItem[] = [
      {
        id: 'act-new',
        group: i18n.t.paletteGroupActions,
        label: i18n.t.paletteNewTask,
        meta: '⌘N',
        run: () => startDraft(currentDir),
      },
      {
        id: 'act-folder',
        group: i18n.t.paletteGroupActions,
        label: i18n.t.palettePickFolder,
        run: () => handlePickFolder(),
      },
      {
        id: 'act-lang',
        group: i18n.t.paletteGroupActions,
        label: i18n.t.paletteSwitchLang,
        meta: i18n.locale === 'en' ? 'EN → 中' : '中 → EN',
        run: () => i18n.toggle(),
      },
      {
        id: 'act-theme',
        group: i18n.t.paletteGroupActions,
        label: theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight,
        run: () => toggleTheme(),
      },
      {
        id: 'act-zoom-in',
        group: i18n.t.paletteGroupActions,
        label: i18n.t.zoomCurrent(Math.round(uiZoom * 100)),
        meta: '⌘+',
        run: () => adjustZoom(0.05),
      },
      {
        id: 'act-zoom-out',
        group: i18n.t.paletteGroupActions,
        label: i18n.t.zoomOut,
        meta: '⌘-',
        run: () => adjustZoom(-0.05),
      },
    ];

    for (const t of tasks) {
      list.push({
        id: `task-${t.task_id}`,
        group: i18n.t.paletteGroupTasks,
        label: t.title,
        meta: `${cliShort(t.cli_type)} · ${folderName(t.project_dir)}`,
        run: () => selectTask(t.task_id),
      });
    }

    for (const r of repos) {
      list.push({
        id: `repo-${r}`,
        group: i18n.t.paletteGroupProjects,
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
    void ipc.setWindowTheme(theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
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
      localStorage.setItem(SIDEBAR_MODE_STORAGE_KEY, sidebarMode);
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
    document.title = n > 0 ? i18n.t.pendingTitle(n) : 'AirCursor';
  });

  function showError(err: unknown, fallback = i18n.t.errDefault) {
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
    if (diffSec < 60) return i18n.t.justNow;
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

  function setSidebarMode(next: SidebarMode) {
    if (next === sidebarMode) return;
    sidebarSlideDir = next === 'agents' ? 1 : -1;
    sidebarMode = next;
  }

  function setConfigPage(next: ConfigMenuPage) {
    if (next === configMenuPage) return;
    configSlideDir = next === 'root' ? -1 : 1;
    configMenuPage = next;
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
    withThemeTransition(() => {
      theme = theme === 'light' ? 'dark' : 'light';
    });
  }

  function setZoomTarget(nextRaw: number, showHud = true) {
    const clamped = Math.min(1.25, Math.max(0.85, Math.round(nextRaw * 100) / 100));
    uiZoom = clamped;
    zoomSpring.setTarget(clamped);
    try {
      localStorage.setItem(ZOOM_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
    if (showHud) {
      showZoomHud = true;
      if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
      zoomHudTimer = window.setTimeout(() => {
        showZoomHud = false;
      }, 950);
    }
  }

  function adjustZoom(delta: number) {
    const stepped = Math.round((uiZoom + delta) * 20) / 20;
    setZoomTarget(stepped, true);
  }

  function handlePinchWheel(e: WheelEvent) {
    // macOS trackpad pinch-to-zoom fires ctrlKey wheel events
    if (!e.ctrlKey) return;
    e.preventDefault();
    const delta = -e.deltaY * 0.004;
    if (Math.abs(delta) < 0.001) return;
    setZoomTarget(uiZoom + delta, true);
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
    if (!draftText) {
      textareaEl.style.height = '26px';
      return;
    }
    // Measure accurate content height (works seamlessly for CJK, emoji, and wrapped text)
    const prevTransition = textareaEl.style.transition;
    textareaEl.style.transition = 'none';
    textareaEl.style.height = '26px';
    const measured = Math.min(184, Math.max(26, textareaEl.scrollHeight));
    textareaEl.style.height = `${measured}px`;
    void textareaEl.offsetHeight;
    textareaEl.style.transition = prevTransition;
  }

  function focusComposer() {
    window.requestAnimationFrame(() => textareaEl?.focus());
  }

  onMount(async () => {
    setGlassTempo('quick');
    document.documentElement.dataset.glassTempo = 'quick';

    try {
      const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
      if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme;
      sidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
      const savedMode = localStorage.getItem(SIDEBAR_MODE_STORAGE_KEY);
      if (savedMode === 'projects' || savedMode === 'agents') {
        sidebarMode = savedMode;
      }
      const savedCli = localStorage.getItem(LAST_CLI_STORAGE_KEY) as CliType | null;
      if (savedCli === 'codex' || savedCli === 'claude' || savedCli === 'agy') {
        selectedCli = savedCli;
      }
      const savedZoom = Number(localStorage.getItem(ZOOM_STORAGE_KEY));
      if (savedZoom >= 0.85 && savedZoom <= 1.25) {
        uiZoom = savedZoom;
        committedZoom = savedZoom;
        visualZoom = savedZoom;
        zoomSpring.jump(savedZoom);
        document.documentElement.style.zoom = String(savedZoom);
      }
      const savedPrefs = localStorage.getItem(CLI_CONFIGS_STORAGE_KEY);
      if (savedPrefs) {
        const parsed = JSON.parse(savedPrefs);
        if (parsed && typeof parsed === 'object') cliPrefs = parsed;
      }
    } catch {
      // ignore
    }

    // Detect ProMotion / display refresh rate cleanly (runs once, 0 idle overhead)
    void Promise.all([ipc.getDisplayRefreshRate(), probeEffectiveFps(20)]).then(
      ([nativeHz, liveHz]) => {
        displayHz = Math.max(nativeHz, liveHz);
      }
    );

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
      showError(err, i18n.t.errInit);
    }

    window.addEventListener('keydown', handleGlobalShortcuts);
    window.addEventListener('click', handleWindowClick);
    window.addEventListener('wheel', handlePinchWheel, { passive: false });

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
    streamSmoother.destroy();
    zoomSpring.cancel();
    window.removeEventListener('keydown', handleGlobalShortcuts);
    window.removeEventListener('click', handleWindowClick);
    window.removeEventListener('wheel', handlePinchWheel);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
  });

  function handleWindowClick() {
    if (showCliMenu) {
      showCliMenu = false;
      configMenuPage = 'root';
    }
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
    streamSmoother.flush();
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
    streamSmoother.flush();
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
      if (activeTaskId !== taskId) return;
      items = page.items;
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (err) {
      showError(err, i18n.t.errLoadHistory);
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
      showError(err, i18n.t.errLoadOlder);
    }
  }

  function findMessageIndexTail(messageId: string): number {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].id === messageId) return i;
    }
    return -1;
  }

  function applySmoothedDelta(
    messageId: string,
    field: 'text' | 'thinking',
    delta: string,
    seq: number,
    timestamp: number
  ) {
    const idx = findMessageIndexTail(messageId);
    if (idx >= 0) {
      if (field === 'thinking') {
        items[idx] = {
          ...items[idx],
          thinking: (items[idx].thinking ?? '') + delta,
        };
      } else {
        items[idx] = {
          ...items[idx],
          text: items[idx].text + delta,
        };
      }
    } else {
      totalCount++;
      items = [
        ...items,
        {
          id: messageId,
          seq,
          role: 'assistant',
          text: field === 'text' ? delta : '',
          thinking: field === 'thinking' ? delta : undefined,
          created_at: timestamp,
        },
      ];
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
      if (payload.status !== 'running') {
        streamSmoother.flush(task_id);
      }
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
      streamSmoother.push(
        task_id,
        payload.message_id,
        'thinking',
        payload.delta,
        ev.seq,
        ev.timestamp
      );
      return;
    }

    if (payload.kind === 'text_delta') {
      streamSmoother.push(
        task_id,
        payload.message_id,
        'text',
        payload.delta,
        ev.seq,
        ev.timestamp
      );
      return;
    }

    // Structural events flush any pending text smoothly & immediately so order is exact
    streamSmoother.flush(task_id);

    if (payload.kind === 'tool_activity') {
      const idx = findMessageIndexTail(payload.message_id);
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
      const idx = findMessageIndexTail(payload.message_id);
      if (idx >= 0) {
        items[idx] = { ...items[idx], approval: payload.approval };
      }
      tasks = tasks.map((t) =>
        t.task_id === task_id ? { ...t, status: 'waiting_approval' } : t
      );
    } else if (payload.kind === 'turn_completed') {
      const idx = findMessageIndexTail(payload.message_id);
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
          text: `${i18n.t.errExecPrefix}${payload.error}`,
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
      showError(err, i18n.t.errPickFolder);
    }
  }

  function saveCliPrefs(cliType: CliType, patch: CliRuntimePrefs) {
    const next = {
      ...cliPrefs,
      [cliType]: { ...(cliPrefs[cliType] ?? {}), ...patch },
    };
    cliPrefs = next;
    try {
      localStorage.setItem(CLI_CONFIGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  async function applyModelConfig(patch: {
    model?: string | null;
    effort?: string | null;
    fast_mode?: boolean;
  }) {
    const nextModel =
      patch.model !== undefined ? patch.model : currentModelId;
    const targetModelObj =
      activeCliModels.find((m) => m.id === nextModel) ?? null;
    let nextEffort =
      patch.effort !== undefined ? patch.effort : currentEffort;
    if (
      targetModelObj &&
      targetModelObj.efforts.length > 0 &&
      (!nextEffort || !targetModelObj.efforts.includes(nextEffort))
    ) {
      nextEffort = targetModelObj.default_effort || targetModelObj.efforts[0];
    }
    const nextFast =
      patch.fast_mode !== undefined ? patch.fast_mode : currentFastMode;

    saveCliPrefs(currentCliType, {
      model: nextModel ?? undefined,
      effort: nextEffort ?? undefined,
      fast_mode: nextFast,
    });

    if (activeTask) {
      const targetId = activeTask.task_id;
      tasks = tasks.map((t) =>
        t.task_id === targetId
          ? { ...t, model: nextModel, effort: nextEffort, fast_mode: nextFast }
          : t
      );
      try {
        const updated = await ipc.updateTaskConfig(targetId, {
          model: nextModel,
          effort: nextEffort,
          fast_mode: nextFast,
        });
        tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
      } catch (err) {
        showError(err, i18n.t.errUpdateConfig);
      }
    }
  }

  function handleSelectCli(cliType: CliType) {
    showCliMenu = false;
    configMenuPage = 'root';
    selectedCli = cliType;
    if (activeTask && activeTask.cli_type !== cliType) {
      startDraft(activeTask.project_dir, cliType);
    }
  }

  async function handleCloseTask(e: MouseEvent, taskId: string) {
    e.stopPropagation();
    streamSmoother.clear(taskId);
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
      showError(err, i18n.t.errCloseTask);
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
        showError(err, i18n.t.errPickFolder);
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
    if (textareaEl) textareaEl.style.height = '26px';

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
        const choiceInfo = clis.find((c) => c.cli_type === cliChoice);
        const choicePrefs = cliPrefs[cliChoice] ?? {};
        const created = await ipc.createTask(dir!, cliChoice, undefined, {
          model: choicePrefs.model ?? choiceInfo?.default_model ?? null,
          effort: choicePrefs.effort ?? choiceInfo?.default_effort ?? null,
          fast_mode: Boolean(choiceInfo?.supports_fast && choicePrefs.fast_mode),
        });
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
      showError(error, i18n.t.errSend);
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
      showError(err, i18n.t.errApproval);
    }
  }

  async function handleStop() {
    if (!activeTask) return;
    streamSmoother.flush(activeTask.task_id);
    try {
      await ipc.stopTask(activeTask.task_id);
    } catch (err) {
      showError(err, i18n.t.errStop);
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
      showError(err, i18n.t.errRollback);
    }
  }

  async function handleOpenPreview(url: string) {
    try {
      await ipc.openExternalUrl(url);
    } catch (err) {
      showError(err, i18n.t.errOpenPreview);
    }
  }

  async function handleOpenLocalPath(path: string) {
    try {
      await ipc.openLocalPath(path);
    } catch (err) {
      showError(err, i18n.t.errOpenPath);
    }
  }

  async function handleLoadFileDiff(
    snapshotId: string,
    filePath: string
  ): Promise<string> {
    if (!activeTask) throw new Error(i18n.t.errNoActiveTask);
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
      showError(err, i18n.t.errRename);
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
      showError(err, i18n.t.errSaveAttach);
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
        showError(err, i18n.t.errPasteAttach);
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
        configMenuPage = 'root';
      }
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
      setZoomTarget(1, true);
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
        slashIndex =
          (slashIndex - 1 + slashCommands.length) % slashCommands.length;
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        const chosen =
          slashCommands[Math.min(slashIndex, slashCommands.length - 1)];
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

<div class="stage-root">
  <div
    class="shell {showPalette ? 'is-recessed' : ''}"
    style={Math.abs(zoomScaleRatio - 1) > 0.0005
      ? `transform: scale(${zoomScaleRatio.toFixed(4)});`
      : ''}
  >
    <!-- Floating macOS Tahoe Rounded Sidebar Island with 120Hz Spring Collapse -->
    <div class="sidebar-wrap {sidebarCollapsed ? 'is-collapsed' : ''}">
      <aside class="sidebar" aria-hidden={sidebarCollapsed}>
        <header class="sidebar-chrome" data-tauri-drag-region>
          <div class="chrome-left">
            <button
              class="chrome-btn"
              title={i18n.t.collapseSidebar}
              aria-label={i18n.t.collapseSidebar}
              onclick={() => (sidebarCollapsed = true)}
            >
              <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
                <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" stroke="currentColor" stroke-width="1.25" />
                <path d="M5.8 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
              </svg>
            </button>
            <button
              class="chrome-btn {showPalette ? 'is-on' : ''}"
              title={i18n.t.searchTooltip}
              aria-label={i18n.t.searchAria}
              onclick={openPalette}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <circle cx="7.2" cy="7.2" r="4.2" stroke="currentColor" stroke-width="1.3" />
                <path d="M10.4 10.4L13.5 13.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </button>
          </div>

          <div class="chrome-right">
            <button
              class="chrome-btn"
              disabled={!canGoBack}
              title={i18n.t.prevTask}
              aria-label={i18n.t.prevTask}
              onclick={goBack}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M9.6 4.2L5.8 8l3.8 3.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <button
              class="chrome-btn"
              disabled={!canGoForward}
              title={i18n.t.nextTask}
              aria-label={i18n.t.nextTask}
              onclick={goForward}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M6.4 4.2L10.2 8l-3.8 3.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </header>

        <!-- Primary Action + Segmented Liquid Glass Lens Switcher (Zero Duplication) -->
        <div class="sidebar-top-controls">
          <button
            class="nav-row {!activeTask && draftDir ? 'is-active-draft' : ''}"
            onclick={() => startDraft(currentDir)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path d="M11.6 2.6l1.8 1.8-7.4 7.4-2.5.7.7-2.5 7.4-7.4z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>{i18n.t.newTask}</span>
            <span class="nav-kbd mono">⌘N</span>
          </button>

          {#if waitingTasks.length > 0}
            <button
              class="waiting-banner"
              transition:macosPop={{ y: -4, scale: 0.96, duration: 220 }}
              onclick={() => selectTask(waitingTasks[0].task_id)}
            >
              <span class="waiting-left">
                <span class="dot dot-waiting"></span>
                <span>{i18n.t.waitingApprovalBanner(waitingTasks.length)}</span>
              </span>
              <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                <path d="M4.5 2.75L7.75 6L4.5 9.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          {/if}

          <!-- Authentic WebGL2 Refracting GlassLens Segmented Control -->
          <div class="seg-row">
            <div
              class="glass-seg"
              role="radiogroup"
              aria-label="Sidebar grouping"
              data-glass-host=""
            >
              <GlassLens value={sidebarMode} compact />
              <button
                type="button"
                role="radio"
                aria-checked={sidebarMode === 'projects'}
                class="seg-opt {sidebarMode === 'projects' ? 'is-selected' : ''}"
                onclick={() => setSidebarMode('projects')}
              >
                {#if sidebarMode === 'projects'}
                  <span aria-hidden="true" data-glass-highlight="" class="seg-highlight"></span>
                {/if}
                <span class="seg-label">{i18n.t.sectionProjects}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={sidebarMode === 'agents'}
                class="seg-opt {sidebarMode === 'agents' ? 'is-selected' : ''}"
                onclick={() => setSidebarMode('agents')}
              >
                {#if sidebarMode === 'agents'}
                  <span aria-hidden="true" data-glass-highlight="" class="seg-highlight"></span>
                {/if}
                <span class="seg-label">{i18n.t.sectionAgents}</span>
              </button>
            </div>

            <button
              class="seg-folder-btn"
              title={i18n.t.pickProjectFolder}
              aria-label={i18n.t.pickProjectFolder}
              onclick={handlePickFolder}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                <path d="M8 7v3.2M6.4 8.6h3.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
            </button>
          </div>
        </div>

        <div class="sidebar-scroll">
          {#key sidebarMode}
            <div class="sidebar-view" in:macosPageSlide={{ direction: sidebarSlideDir, duration: 160, distance: 8 }}>
              {#if sidebarMode === 'projects'}
                <!-- Single Calm View: By Project -->
                <div class="group-list">
                  {#each activeProjectGroups as proj (proj.dir)}
                    {@const isExpanded = !collapsedProjects[proj.dir]}
                    <div class="side-group">
                      <div
                        class="group-head"
                        role="button"
                        tabindex="0"
                        title={i18n.t.toggleProject(proj.dir)}
                        onclick={() => toggleProjectGroup(proj.dir)}
                        onkeydown={(e) => e.key === 'Enter' && toggleProjectGroup(proj.dir)}
                      >
                        <span class="group-ico">
                          <svg
                            class="group-chev {isExpanded ? 'is-open' : ''}"
                            viewBox="0 0 12 12"
                            width="11"
                            height="11"
                            fill="none"
                          >
                            <path d="M4.3 2.8L7.6 6L4.3 9.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                          </svg>
                        </span>
                        <span class="group-title">{proj.name}</span>

                        <div class="row-right">
                          {#if proj.tasks.length > 0}
                            <span class="row-meta mono">{proj.tasks.length}</span>
                          {/if}
                          <button
                            class="row-action"
                            title={i18n.t.newTaskInProject(proj.name)}
                            aria-label={i18n.t.newTaskInProject(proj.name)}
                            onclick={(e) => {
                              e.stopPropagation();
                              startDraft(proj.dir);
                            }}
                          >
                            <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                              <path d="M6 2.5v7M2.5 6h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                            </svg>
                          </button>
                        </div>
                      </div>

                      {#if isExpanded}
                        <div class="group-children" transition:macosSlide={{ duration: 220 }}>
                          {#if proj.hasDraft}
                            <div class="session-row active is-draft-row">
                              <span class="session-agent-ico">
                                <CliIcon type={selectedCli} size={13} />
                              </span>
                              <span class="row-label">{i18n.t.draftTitle}</span>
                              <span class="row-time-static">{i18n.t.justNow}</span>
                            </div>
                          {/if}

                          {#each proj.tasks as task (task.task_id)}
                            <div
                              class="session-row {task.task_id === activeTaskId ? 'active' : ''}"
                              role="button"
                              tabindex="0"
                              title={`${task.title} · ${cliGroupName(task.cli_type)} (${i18n.t.doubleClickRename})`}
                              onclick={() => selectTask(task.task_id)}
                              ondblclick={(e) => startRename(e, task)}
                              onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
                            >
                              <span class="session-agent-ico" title={cliGroupName(task.cli_type)}>
                                <CliIcon type={task.cli_type} size={13} />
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

                              <div class="row-right">
                                <span class="row-meta">{formatRelTime(task.updated_at)}</span>
                                <button
                                  class="row-action row-close"
                                  title={i18n.t.closeTaskTitle}
                                  aria-label={i18n.t.closeTaskAria}
                                  onclick={(e) => handleCloseTask(e, task.task_id)}
                                >
                                  <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                                    <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                                  </svg>
                                </button>
                              </div>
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
                          title={i18n.t.newTaskInProject(repo)}
                          onclick={() => startDraft(repo)}
                        >
                          <svg class="repo-icon" viewBox="0 0 16 16" width="13.5" height="13.5" fill="none">
                            <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                          </svg>
                          <span class="row-label">{folderName(repo)}</span>
                          <svg class="repo-plus" viewBox="0 0 12 12" width="11" height="11" fill="none">
                            <path d="M6 2.5v7M2.5 6h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                          </svg>
                        </button>
                      {/each}

                      {#if idleRepos.length > 5}
                        <button
                          class="repo-more"
                          onclick={() => (showAllIdleRepos = !showAllIdleRepos)}
                        >
                          {showAllIdleRepos
                            ? i18n.t.showLess
                            : i18n.t.moreFolders(idleRepos.length - 5)}
                        </button>
                      {/if}
                    </div>
                  {/if}
                </div>
              {:else}
                <!-- Single Calm View: By Coding Agent -->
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
                          ? i18n.t.agentTaskCount(group.label, group.tasks.length)
                          : group.available
                            ? i18n.t.startWithAgent(group.label)
                            : i18n.t.agentNotInstalled(group.label)}
                        onclick={() => {
                          if (hasChildren) toggleAgentGroup(group.cliType);
                          else if (group.available) startDraft(currentDir, group.cliType);
                        }}
                        onkeydown={(e) => {
                          if (e.key !== 'Enter') return;
                          if (hasChildren) toggleAgentGroup(group.cliType);
                          else if (group.available) startDraft(currentDir, group.cliType);
                        }}
                      >
                        <span class="group-ico">
                          <CliIcon type={group.cliType} size={14} />
                        </span>
                        <span class="group-title">{group.label}</span>

                        <div class="row-right">
                          {#if group.tasks.length > 0}
                            <span class="row-meta mono">{group.tasks.length}</span>
                          {:else if !group.available}
                            <span class="row-meta">{i18n.t.notInstalled}</span>
                          {/if}
                          {#if group.available}
                            <button
                              class="row-action"
                              title={i18n.t.startWithAgent(group.label)}
                              aria-label={i18n.t.startWithAgent(group.label)}
                              onclick={(e) => {
                                e.stopPropagation();
                                startDraft(currentDir, group.cliType);
                              }}
                            >
                              <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                                <path d="M6 2.5v7M2.5 6h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                              </svg>
                            </button>
                          {/if}
                        </div>
                      </div>

                      {#if isExpanded}
                        <div class="group-children" transition:macosSlide={{ duration: 220 }}>
                          {#if group.hasDraft && draftDir}
                            <div class="session-row active is-draft-row">
                              <span class="session-dot-slot">
                                <span class="dot dot-draft"></span>
                              </span>
                              <span class="row-label">{i18n.t.draftTitle}</span>
                              <span class="row-pill mono">{folderName(draftDir)}</span>
                            </div>
                          {/if}

                          {#each group.tasks as task (task.task_id)}
                            <div
                              class="session-row {task.task_id === activeTaskId ? 'active' : ''}"
                              role="button"
                              tabindex="0"
                              title={`${task.title} · ${task.project_dir} (${i18n.t.doubleClickRename})`}
                              onclick={() => selectTask(task.task_id)}
                              ondblclick={(e) => startRename(e, task)}
                              onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
                            >
                              <span class="session-dot-slot">
                                {#if task.status === 'running'}
                                  <span class="dot dot-running" title={i18n.t.statusRunning}></span>
                                {:else if task.status === 'waiting_approval'}
                                  <span class="dot dot-waiting" title={i18n.t.statusWaiting}></span>
                                {:else if task.status === 'error'}
                                  <span class="dot dot-error" title={i18n.t.statusError}></span>
                                {:else if unreadTaskIds[task.task_id]}
                                  <span class="dot dot-unread" title={i18n.t.statusUnread}></span>
                                {:else}
                                  <span class="dot dot-idle" title={i18n.t.statusIdle}></span>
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

                              <div class="row-right">
                                <span class="row-meta mono">
                                  {task.title.trim().toLowerCase() !== folderName(task.project_dir).toLowerCase()
                                    ? folderName(task.project_dir)
                                    : formatRelTime(task.updated_at)}
                                </span>
                                <button
                                  class="row-action row-close"
                                  title={i18n.t.closeTaskTitle}
                                  aria-label={i18n.t.closeTaskAria}
                                  onclick={(e) => handleCloseTask(e, task.task_id)}
                                >
                                  <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                                    <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                                  </svg>
                                </button>
                              </div>
                            </div>
                          {/each}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/key}
        </div>

        <!-- Whisper-Quiet Minimal Sidebar Footer -->
        <footer class="sidebar-footer">
          {#if showMetricsPopover}
            <div
              class="metrics-pop-wrap"
              transition:macosPopover={{ origin: 'bottom left', y: 8, duration: 240 }}
            >
              <GlassCard
                class="metrics-popover mono"
                blur={10}
                tint={0.82}
                shadow="float"
                role="dialog"
                tabindex={-1}
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => e.key === 'Escape' && (showMetricsPopover = false)}
              >
                <div class="mp-row mp-head">
                  <span>{i18n.t.memPopoverTitle}</span>
                  <span class="mp-green">{metrics.total_mb} MB</span>
                </div>
                <div class="mp-row">
                  <span>{i18n.t.memShellCli(metrics.active_clis)}</span>
                  <span>{metrics.app_mb}M + {metrics.cli_mb}M</span>
                </div>
                <div class="mp-row">
                  <span>{i18n.t.memVsCodex}</span>
                  <span class="mp-green">{i18n.t.memSavedPct(savedPercent)}</span>
                </div>
                <div class="mp-row">
                  <span>{i18n.t.memDomRows}</span>
                  <span>{mountedDomRows} / {totalCount || items.length}</span>
                </div>
                <div class="mp-row">
                  <span>{i18n.t.memDisplayRate}</span>
                  <span>{displayHz >= 100 ? `${displayHz} Hz ProMotion` : `${displayHz} Hz`}</span>
                </div>
              </GlassCard>
            </div>
          {/if}

          <button
            class="mem-status {showMetricsPopover ? 'is-open' : ''}"
            title={i18n.t.memStatusTitle}
            onclick={(e) => {
              e.stopPropagation();
              showMetricsPopover = !showMetricsPopover;
            }}
          >
            <span class="dot dot-unread"></span>
            <span class="mem-num mono">{Math.round(metrics.total_mb)} MB</span>
          </button>

          <div class="footer-actions">
            <button
              class="chrome-btn lang-btn mono"
              title={i18n.t.langToggleTitle}
              aria-label={i18n.t.langToggleTitle}
              onclick={() => i18n.toggle()}
            >
              {i18n.t.langBadge}
            </button>

            <button
              class="chrome-btn"
              title={theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight}
              aria-label={i18n.t.toggleThemeAria}
              onclick={toggleTheme}
            >
              {#if theme === 'light'}
                <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none">
                  <path d="M12.6 9.7A5.2 5.2 0 0 1 6.3 3.4a5.3 5.3 0 1 0 6.3 6.3z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                </svg>
              {:else}
                <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none">
                  <circle cx="8" cy="8" r="2.9" stroke="currentColor" stroke-width="1.3" />
                  <path d="M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                </svg>
              {/if}
            </button>
          </div>
        </footer>
      </aside>
    </div>

    <!-- Main Workspace: Full-Bleed Scroll Canvas Underneath Floating Liquid Glass Chrome -->
    <main class="main-pane">
      <div class="top-fade" aria-hidden="true"></div>

      <header
        class="main-chrome {sidebarCollapsed ? 'with-lights' : ''}"
        data-tauri-drag-region
      >
        <div class="main-chrome-left">
          {#if sidebarCollapsed}
            <div transition:macosPop={{ y: 0, scale: 0.86, duration: 220 }}>
              <GlassButton
                material="clear"
                tint={0.58}
                blur={3}
                class="glass-icon-btn"
                title={i18n.t.expandSidebar}
                ariaLabel={i18n.t.expandSidebar}
                onclick={() => (sidebarCollapsed = false)}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                  <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" stroke="currentColor" stroke-width="1.25" />
                  <path d="M5.8 2.75v10.5" stroke="currentColor" stroke-width="1.25" />
                </svg>
              </GlassButton>
            </div>
          {/if}

          {#if activeTask}
            <div
              class="active-tab-pill"
              data-glass-host=""
              transition:macosPop={{ y: -3, scale: 0.94, duration: 220 }}
            >
              <GlassLayer
                material="clear"
                tint={0.68}
                blur={4}
                swell={false}
                pull={false}
                optics={{
                  borderColor: '#ffffff',
                  borderAlpha: 0.75,
                  borderWidth: 0.8,
                  outlineColor: '#000000',
                  outlineAlpha: 0.065,
                  outlineWidth: 0.55,
                  light: 0.2,
                  rim: 0.62,
                  shadow: 0.28,
                  dark: {
                    tintColor: '#222226',
                    tint: 0.72,
                    borderColor: '#ffffff',
                    borderAlpha: 0.13,
                    outlineColor: '#000000',
                    outlineAlpha: 0.26,
                  },
                }}
              />
              <CliIcon type={currentCliType} size={13.5} />
              <span class="tab-pill-title">
                <GlassSwap text={activeTask.title} />
              </span>
            </div>
          {/if}
        </div>

        <div class="main-chrome-right">
          {#if activeTask}
            {#if activeTask.can_rollback && activeTask.status !== 'running'}
              <div transition:macosPop={{ y: -3, scale: 0.92, duration: 200 }}>
                <GlassButton
                  material="clear"
                  tint={0.62}
                  blur={3}
                  class="glass-top-pill"
                  title={i18n.t.rollbackTooltip}
                  onclick={handleRollback}
                >
                  {i18n.t.rollback}
                </GlassButton>
              </div>
            {/if}

            {#if activeTask.preview_url}
              <div transition:macosPop={{ y: -3, scale: 0.92, duration: 200 }}>
                <GlassButton
                  material="clear"
                  tint={0.56}
                  blur={3}
                  class="glass-top-pill glass-top-preview"
                  title={i18n.t.openPreviewTooltip}
                  onclick={() =>
                    activeTask?.preview_url &&
                    handleOpenPreview(activeTask.preview_url)}
                >
                  <span>{i18n.t.openPreview}</span>
                  <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                    <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </GlassButton>
              </div>
            {/if}
          {/if}

          <div class="more-wrap">
            <GlassButton
              material="clear"
              tint={0.58}
              blur={3}
              class="glass-icon-btn {showMoreMenu ? 'is-on' : ''}"
              title={i18n.t.moreActions}
              ariaLabel={i18n.t.moreActions}
              onclick={(e) => {
                e.stopPropagation();
                showMoreMenu = !showMoreMenu;
              }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
                <circle cx="3.8" cy="8" r="1.1" />
                <circle cx="8" cy="8" r="1.1" />
                <circle cx="12.2" cy="8" r="1.1" />
              </svg>
            </GlassButton>

            {#if showMoreMenu}
              <div
                class="more-menu-wrap"
                transition:macosPopover={{ origin: 'top right', y: -6, duration: 230 }}
              >
                <GlassCard
                  class="more-menu"
                  blur={10}
                  tint={0.82}
                  shadow="float"
                  role="menu"
                  tabindex={-1}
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
                    <span>{i18n.t.openInFinder}</span>
                  </button>
                  <button
                    class="more-item"
                    onclick={() => {
                      showMoreMenu = false;
                      openPalette();
                    }}
                  >
                    <span>{i18n.t.commandPalette}</span>
                    <span class="mono more-kbd">⌘K</span>
                  </button>
                  <div class="menu-sep"></div>
                  <button
                    class="more-item"
                    onclick={() => {
                      showMoreMenu = false;
                      adjustZoom(0.05);
                    }}
                  >
                    <span>{i18n.t.zoomIn}</span>
                    <span class="mono more-kbd">⌘+</span>
                  </button>
                  <button
                    class="more-item"
                    onclick={() => {
                      showMoreMenu = false;
                      adjustZoom(-0.05);
                    }}
                  >
                    <span>{i18n.t.zoomOut}</span>
                    <span class="mono more-kbd">⌘-</span>
                  </button>
                  <div class="menu-sep"></div>
                  <button
                    class="more-item"
                    onclick={() => {
                      showMoreMenu = false;
                      i18n.toggle();
                    }}
                  >
                    <span>{i18n.t.switchLangLabel}</span>
                    <span class="mono more-kbd">{i18n.locale === 'en' ? '中文' : 'EN'}</span>
                  </button>
                  <button
                    class="more-item"
                    onclick={() => {
                      showMoreMenu = false;
                      toggleTheme();
                    }}
                  >
                    <span>{theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight}</span>
                  </button>
                </GlassCard>
              </div>
            {/if}
          </div>
        </div>
      </header>

      {#if errorNotice}
        <div
          class="error-strip"
          role="alert"
          transition:macosPop={{ y: -6, scale: 0.96, duration: 220 }}
        >
          <span>{errorNotice}</span>
          <button class="error-close" onclick={clearError} aria-label={i18n.t.closeError}>
            <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
              <path d="M3 3l6 6M9 3L3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
          </button>
        </div>
      {/if}

      <!-- Content Stage: Active Conversation or Zen Minimalist Draft Stage -->
      <div class="canvas-body">
        {#if activeTask}
          {#key activeTask.task_id}
            <div class="canvas-layer" in:macosCanvasReveal={{ duration: 210 }}>
              <VirtualMessageList
                {items}
                taskId={activeTask.task_id}
                cliType={activeTask.cli_type}
                cliName={cliGroupName(activeTask.cli_type)}
                modelLabel={currentModelLabel}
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
            </div>
          {/key}
        {:else}
          <div class="draft-stage" in:macosCanvasReveal={{ duration: 230 }}>
            <div class="draft-inner">
              <button class="draft-dir-link mono" onclick={handlePickFolder}>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.2" />
                </svg>
                <span>
                  {draftDir
                    ? draftDir.replace(/^\/Users\/[^/]+/, '~')
                    : i18n.t.selectFolder}
                </span>
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                  <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>

              <h1 class="draft-title">{i18n.t.draftHeadline}</h1>

              <!-- Showstopper: Draggable WebGL2 Liquid Glass Refracting Engine Lens -->
              {#if visibleClis.length > 0}
                <div
                  class="engine-seg"
                  role="radiogroup"
                  aria-label={i18n.t.selectCliAria}
                  data-glass-host=""
                >
                  <GlassLens value={selectedCli} />
                  {#each visibleClis as c (c.cli_type)}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selectedCli === c.cli_type}
                      disabled={!c.available}
                      class="engine-opt {selectedCli === c.cli_type ? 'is-selected' : ''}"
                      onclick={() => (selectedCli = c.cli_type)}
                    >
                      {#if selectedCli === c.cli_type}
                        <span aria-hidden="true" data-glass-highlight="" class="engine-highlight"></span>
                      {/if}
                      <span class="engine-content">
                        <CliIcon type={c.cli_type} size={14} />
                        <span>{cliGroupName(c.cli_type)}</span>
                      </span>
                    </button>
                  {/each}
                </div>
              {/if}

              <div class="draft-prompts">
                {#each i18n.t.draftChips as chip}
                  <button
                    class="draft-chip"
                    onclick={() => handleQuickPrompt(chip.prompt)}
                  >
                    <span>{chip.label}</span>
                    <svg class="chip-arrow" viewBox="0 0 12 12" width="10.5" height="10.5" fill="none">
                      <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>
                {/each}
              </div>
            </div>
          </div>
        {/if}
      </div>

      <div class="bottom-fade" aria-hidden="true"></div>

      <!-- Floating Liquid Glass Composer Capsule (Refracts scrolled messages beneath) -->
      <footer class="composer-dock">
        <div class="composer-col">
          {#if slashCommands.length > 0}
            <div
              class="slash-wrap"
              transition:macosPopover={{ origin: 'bottom left', y: 6, duration: 220 }}
            >
              <GlassCard class="slash-menu" blur={10} tint={0.82} shadow="float" role="menu">
                {#each slashCommands as item, idx}
                  <button
                    class="slash-item {idx === Math.min(slashIndex, slashCommands.length - 1) ? 'active' : ''}"
                    onclick={() => item.run()}
                  >
                    <span class="slash-cmd mono">{item.cmd}</span>
                    <span class="slash-desc">{item.desc}</span>
                  </button>
                {/each}
              </GlassCard>
            </div>
          {/if}

          {#if pendingAttachments.length > 0}
            <div
              class="attach-strip"
              transition:macosPop={{ y: 4, scale: 0.95, duration: 200 }}
            >
              {#each pendingAttachments as att, idx}
                <span class="att-pill mono" title={att}>
                  <span>{folderName(att)}</span>
                  <button
                    class="att-remove"
                    aria-label={i18n.t.removeAria}
                    onclick={() =>
                      (pendingAttachments = pendingAttachments.filter(
                        (_, i) => i !== idx
                      ))}
                  >
                    <svg viewBox="0 0 12 12" width="9.5" height="9.5" fill="none">
                      <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                    </svg>
                  </button>
                </span>
              {/each}
            </div>
          {/if}

          <GlassCard class="pill-box" blur={8} tint={0.8} shadow="card">
            <input
              type="file"
              multiple
              hidden
              bind:this={fileInputEl}
              onchange={handleFilePick}
            />

            <textarea
              bind:this={textareaEl}
              class="composer-input"
              rows="1"
              bind:value={draftText}
              oninput={autoResizeComposer}
              onpaste={handlePaste}
              onkeydown={handleKeydown}
              placeholder={currentDir
                ? i18n.t.composerPlaceholderReady
                : i18n.t.composerPlaceholderNoDir}
            ></textarea>

            <div class="pill-toolbar">
              <div class="pill-left">
                <button
                  class="pill-plus"
                  title={i18n.t.attachTitle}
                  aria-label={i18n.t.attachAria}
                  onclick={() => fileInputEl?.click()}
                >
                  <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none">
                    <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                  </svg>
                </button>

                <button
                  class="dir-chip mono"
                  title={activeTask ? i18n.t.openDirInFinder : i18n.t.switchProjectFolder}
                  onclick={() =>
                    activeTask
                      ? handleOpenLocalPath(activeTask.project_dir)
                      : handlePickFolder()}
                >
                  <span>{currentDir ? folderName(currentDir) : i18n.t.chooseDir}</span>
                  {#if !activeTask}
                    <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                      <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  {/if}
                </button>
              </div>

              <div class="pill-right">
                <div class="cli-select-wrap">
                  <button
                    class="cli-select-btn {showCliMenu ? 'is-open' : ''}"
                    title={activeTask
                      ? i18n.t.switchEngineNewTask
                      : i18n.t.switchEngineDraft}
                    onclick={(e) => {
                      e.stopPropagation();
                      if (showCliMenu) {
                        showCliMenu = false;
                        configMenuPage = 'root';
                      } else {
                        configMenuPage = 'root';
                        showCliMenu = true;
                      }
                    }}
                  >
                    <CliIcon type={currentCliType} size={13.5} />
                    <span class="cli-btn-model">
                      <GlassSwap text={currentModelLabel} />
                    </span>
                    {#if currentEffort}
                      <span class="cli-btn-effort">
                        <GlassSwap text={formatEffort(currentEffort)} />
                      </span>
                    {/if}
                    {#if currentFastMode}
                      <svg class="cli-btn-fast" viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-label={i18n.t.popFast}>
                        <path d="M6.8 1L2.2 6.8h3.2L4.9 11l4.9-6H6.5L6.8 1z" />
                      </svg>
                    {/if}
                    <svg
                      class="cli-chev {showCliMenu ? 'is-open' : ''}"
                      viewBox="0 0 12 12"
                      width="10"
                      height="10"
                      fill="none"
                    >
                      <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>

                  {#if showCliMenu}
                    <div
                      class="cfg-popover-wrap"
                      transition:macosPopover={{ origin: 'bottom right', y: 8, duration: 240 }}
                    >
                      <GlassCard
                        class="cfg-popover"
                        blur={12}
                        tint={0.82}
                        shadow="float"
                        role="menu"
                        tabindex={-1}
                        onclick={(e) => e.stopPropagation()}
                        onkeydown={(e) => {
                          if (e.key === 'Escape') {
                            showCliMenu = false;
                            configMenuPage = 'root';
                          }
                        }}
                      >
                        {#key configMenuPage}
                          <div
                            class="cfg-page"
                            in:macosPageSlide={{ direction: configSlideDir, duration: 200 }}
                          >
                            {#if configMenuPage === 'root'}
                              {#if activeCliInfo?.supports_fast}
                                <div
                                  class="cfg-row cfg-row-switch"
                                  role="button"
                                  tabindex="0"
                                  onclick={() => applyModelConfig({ fast_mode: !currentFastMode })}
                                  onkeydown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      applyModelConfig({ fast_mode: !currentFastMode });
                                    }
                                  }}
                                >
                                  <span class="cfg-label">{i18n.t.popFast}</span>
                                  <GlassSwitch
                                    checked={currentFastMode}
                                    size="sm"
                                    color={theme === 'dark' ? '#3b9eff' : '#171719'}
                                    ariaLabel={i18n.t.popFast}
                                    onChange={(next) => applyModelConfig({ fast_mode: next })}
                                  />
                                </div>
                              {/if}

                              {#if activeModelEfforts.length > 0}
                                <button
                                  class="cfg-row"
                                  onclick={() => setConfigPage('effort')}
                                >
                                  <span class="cfg-label">{i18n.t.popEffort}</span>
                                  <span class="cfg-val">
                                    <span>{formatEffort(currentEffort)}</span>
                                    <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-chev-ico">
                                      <path d="M4.5 2.75L7.75 6L4.5 9.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                                    </svg>
                                  </span>
                                </button>
                              {/if}

                              {#if activeCliModels.length > 0}
                                <button
                                  class="cfg-row"
                                  onclick={() => setConfigPage('model')}
                                >
                                  <span class="cfg-label">{i18n.t.popModel}</span>
                                  <span class="cfg-val">
                                    <span class="cfg-val-text">{currentModelLabel}</span>
                                    <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-chev-ico">
                                      <path d="M4.5 2.75L7.75 6L4.5 9.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                                    </svg>
                                  </span>
                                </button>
                              {/if}

                              <div class="cfg-divider"></div>

                              <button
                                class="cfg-row"
                                onclick={() => setConfigPage('agent')}
                              >
                                <span class="cfg-label">{i18n.t.popAgent}</span>
                                <span class="cfg-val">
                                  <CliIcon type={currentCliType} size={13} />
                                  <span>{activeCliInfo ? activeCliInfo.label : cliLabel(currentCliType)}</span>
                                  <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-chev-ico">
                                    <path d="M4.5 2.75L7.75 6L4.5 9.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                                  </svg>
                                </span>
                              </button>
                            {:else if configMenuPage === 'model'}
                              <button
                                class="cfg-back"
                                onclick={() => setConfigPage('root')}
                              >
                                <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                                  <path d="M7.5 2.75L4.25 6L7.5 9.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                                </svg>
                                <span>{i18n.t.popModel}</span>
                              </button>
                              <div class="cfg-sublist">
                                {#each activeCliModels as m (m.id)}
                                  <button
                                    class="cfg-opt {currentModelId === m.id ? 'selected' : ''}"
                                    onclick={() => {
                                      applyModelConfig({ model: m.id });
                                      setConfigPage('root');
                                    }}
                                  >
                                    <span class="cfg-opt-label">{m.label}</span>
                                    {#if currentModelId === m.id}
                                      <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-check">
                                        <path d="M2.5 6.3l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                                      </svg>
                                    {/if}
                                  </button>
                                {/each}
                              </div>
                            {:else if configMenuPage === 'effort'}
                              <button
                                class="cfg-back"
                                onclick={() => setConfigPage('root')}
                              >
                                <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                                  <path d="M7.5 2.75L4.25 6L7.5 9.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                                </svg>
                                <span>{i18n.t.popEffort}</span>
                              </button>
                              <div class="cfg-sublist">
                                {#each activeModelEfforts as eff (eff)}
                                  <button
                                    class="cfg-opt {currentEffort === eff ? 'selected' : ''}"
                                    onclick={() => {
                                      applyModelConfig({ effort: eff });
                                      setConfigPage('root');
                                    }}
                                  >
                                    <span class="cfg-opt-label">{formatEffort(eff)}</span>
                                    {#if currentEffort === eff}
                                      <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-check">
                                        <path d="M2.5 6.3l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                                      </svg>
                                    {/if}
                                  </button>
                                {/each}
                              </div>
                            {:else if configMenuPage === 'agent'}
                              <button
                                class="cfg-back"
                                onclick={() => setConfigPage('root')}
                              >
                                <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                                  <path d="M7.5 2.75L4.25 6L7.5 9.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                                </svg>
                                <span>{i18n.t.popAgent}</span>
                              </button>
                              <div class="cfg-sublist">
                                {#each visibleClis as c (c.cli_type)}
                                  <button
                                    class="cfg-opt {currentCliType === c.cli_type ? 'selected' : ''}"
                                    disabled={!c.available}
                                    onclick={() => handleSelectCli(c.cli_type)}
                                  >
                                    <span class="cli-menu-left">
                                      <CliIcon type={c.cli_type} size={13.5} />
                                      <span>{c.label}</span>
                                    </span>
                                    <span class="cfg-agent-right">
                                      {#if !c.available}
                                        <span class="cli-mb">{i18n.t.notInstalled}</span>
                                      {/if}
                                      {#if currentCliType === c.cli_type}
                                        <svg viewBox="0 0 12 12" width="11" height="11" fill="none" class="cfg-check">
                                          <path d="M2.5 6.3l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                                        </svg>
                                      {/if}
                                    </span>
                                  </button>
                                {/each}
                              </div>
                            {/if}
                          </div>
                        {/key}
                      </GlassCard>
                    </div>
                  {/if}
                </div>

                {#if activeTask?.status === 'running'}
                  <GlassButton
                    material="tinted"
                    class="pill-send pill-stop"
                    title={i18n.t.stopTitle}
                    ariaLabel={i18n.t.stopTitle}
                    onclick={handleStop}
                  >
                    <svg viewBox="0 0 14 14" width="10" height="10" fill="currentColor">
                      <rect x="2.5" y="2.5" width="9" height="9" rx="1.8" />
                    </svg>
                  </GlassButton>
                {:else}
                  <GlassButton
                    material="tinted"
                    class="pill-send"
                    title={sending ? i18n.t.sendStarting : i18n.t.sendTitle}
                    ariaLabel={i18n.t.sendTitle}
                    disabled={sending || !draftText.trim()}
                    onclick={handleSend}
                  >
                    <svg viewBox="0 0 14 14" width="13" height="13" fill="none">
                      <path d="M7 11.2V2.8M3.4 6.2L7 2.6l3.6 3.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </GlassButton>
                {/if}
              </div>
            </div>
          </GlassCard>
        </div>
      </footer>
    </main>
  </div>

  <!-- Native macOS Clear Liquid Glass Zoom HUD -->
  {#if showZoomHud}
    <div class="zoom-hud-wrap" transition:macosPop={{ y: 8, scale: 0.88, duration: 220 }}>
      <GlassCard class="zoom-hud mono" blur={8} tint={0.68} shadow="float">
        {Math.round(uiZoom * 100)}%
      </GlassCard>
    </div>
  {/if}

  <!-- Cmd+K Liquid Glass Spotlight Command Palette -->
  {#if showPalette}
    <div
      class="palette-backdrop"
      role="presentation"
      transition:macosBackdrop={{ duration: 200 }}
      onclick={closePalette}
    >
      <div
        class="palette-sheet"
        transition:macosSheet={{ y: -12, scale: 0.94, duration: 260 }}
      >
        <GlassCard
          class="palette-box"
          blur={14}
          tint={0.82}
          shadow="float"
          role="dialog"
          ariaLabel={i18n.t.paletteAria}
          tabindex={-1}
          onclick={(e) => e.stopPropagation()}
          onkeydown={(e) => {
            if (e.key === 'Escape') closePalette();
            if (e.key === 'ArrowDown' && paletteItems.length > 0) {
              e.preventDefault();
              paletteIndex = (paletteIndex + 1) % paletteItems.length;
            }
            if (e.key === 'ArrowUp' && paletteItems.length > 0) {
              e.preventDefault();
              paletteIndex =
                (paletteIndex - 1 + paletteItems.length) % paletteItems.length;
            }
            if (e.key === 'Enter' && paletteItems.length > 0) {
              e.preventDefault();
              runPaletteItem(
                paletteItems[Math.min(paletteIndex, paletteItems.length - 1)]
              );
            }
          }}
        >
          <div class="palette-input-row">
            <svg class="palette-search-ico" viewBox="0 0 16 16" width="15" height="15" fill="none">
              <circle cx="7.2" cy="7.2" r="4.3" stroke="currentColor" stroke-width="1.35" />
              <path d="M10.5 10.5L13.6 13.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <input
              bind:this={paletteInputEl}
              class="palette-input"
              type="text"
              bind:value={paletteQuery}
              oninput={() => (paletteIndex = 0)}
              placeholder={i18n.t.palettePlaceholder}
            />
          </div>
          <div class="palette-list">
            {#if paletteItems.length === 0}
              <div class="palette-empty">{i18n.t.paletteEmpty}</div>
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
        </GlassCard>
      </div>
    </div>
  {/if}
</div>

<style>
  .stage-root {
    position: relative;
    height: 100%;
    width: 100%;
    overflow: hidden;
    background: var(--bg-canvas);
  }

  .shell {
    display: flex;
    height: 100%;
    width: 100%;
    background: var(--bg-canvas);
    transform-origin: center center;
    transition:
      transform 320ms var(--ease-spring-smooth),
      border-radius 320ms var(--ease-spring-smooth);
  }

  /* Subtle native macOS Sheet depth recess when Cmd+K Spotlight opens */
  .shell.is-recessed {
    transform: scale(0.991);
    border-radius: 10px;
  }

  /* Fluid Spring Sidebar Wrapper — 6px top + 1px border + 34px chrome = exact 24.0px traffic-light axis */
  .sidebar-wrap {
    width: 276px;
    flex-shrink: 0;
    height: 100%;
    padding: 6px 0 6px 6px;
    overflow: hidden;
    transition:
      width 360ms var(--ease-spring-smooth),
      padding 360ms var(--ease-spring-smooth);
  }

  .sidebar-wrap.is-collapsed {
    width: 0;
    padding-left: 0;
  }

  /* macOS Tahoe Floating Rounded Sidebar Island */
  .sidebar {
    width: 270px;
    height: 100%;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    border-radius: 14px;
    box-shadow: var(--sidebar-shadow);
    display: flex;
    flex-direction: column;
    position: relative;
    user-select: none;
    transform: translate3d(0, 0, 0) scale(1);
    opacity: 1;
    transition:
      transform 360ms var(--ease-spring-smooth),
      opacity 220ms ease;
  }

  .sidebar-wrap.is-collapsed .sidebar {
    transform: translate3d(-16px, 0, 0) scale(0.985);
    opacity: 0;
    pointer-events: none;
  }

  .sidebar-chrome {
    height: 34px;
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
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .chrome-btn:hover:not(:disabled),
  .chrome-btn.is-on {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .sidebar-top-controls {
    padding: 4px 10px 8px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    flex-shrink: 0;
  }

  .nav-row {
    width: 100%;
    height: 34px;
    padding: 0 10px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
  }

  .nav-row:hover,
  .nav-row.is-active-draft {
    background: var(--bg-surface-hover);
  }

  .nav-row svg {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .nav-kbd {
    margin-left: auto;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-faint);
  }

  .waiting-banner {
    width: 100%;
    padding: 7px 10px;
    border-radius: 9px;
    border: 1px solid var(--border-strong);
    background: var(--bg-sidebar-elevated);
    color: var(--text-primary);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
  }

  .waiting-banner:hover {
    background: var(--bg-active);
  }

  .waiting-left {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  /* Segmented Liquid Glass Lens Switcher Row — level 32px height, zero vertical swell */
  .seg-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .glass-seg {
    position: relative;
    isolation: isolate;
    flex: 1;
    height: 32px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    align-items: center;
    padding: 3px;
    border-radius: 999px;
    background: var(--glass-track-bg);
  }

  .seg-opt {
    position: relative;
    height: 26px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--fs-ui);
    line-height: 1;
    font-weight: 500;
    color: var(--text-muted);
    transition: color 180ms ease;
  }

  .seg-opt:hover {
    color: var(--text-primary);
  }

  .seg-opt.is-selected {
    color: var(--text-primary);
  }

  :global([data-glass-traveling]) .seg-opt.is-selected {
    color: var(--text-muted);
  }

  .seg-highlight {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: var(--glass-highlight-bg);
    box-shadow: var(--active-row-shadow);
  }

  .seg-label {
    position: relative;
    z-index: 20;
  }

  .seg-folder-btn {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .seg-folder-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .sidebar-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 2px 10px 10px;
  }

  .sidebar-view {
    display: flex;
    flex-direction: column;
  }

  .group-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .side-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .group-head {
    height: 32px;
    padding: 0 7px 0 8px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    color: var(--text-muted);
    transition: background-color 140ms ease, color 140ms ease;
  }

  .group-head:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .group-head.is-disabled {
    opacity: 0.45;
    cursor: default;
  }

  .group-chev {
    color: var(--text-faint);
    flex-shrink: 0;
    transform: rotate(0deg);
    transition: transform 240ms var(--ease-spring-crisp), color 140ms ease;
  }

  .group-chev.is-open {
    transform: rotate(90deg);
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
    width: 5.5px;
    height: 5.5px;
    border-radius: 50%;
    border: 1.5px solid var(--bg-sidebar);
  }

  .session-row.active .ico-pip {
    border-color: var(--bg-active);
  }

  .pip-running {
    background: var(--dot-running);
  }

  .pip-waiting {
    background: var(--dot-waiting);
  }

  .pip-unread {
    background: var(--dot-done);
  }

  .pip-error {
    background: var(--dot-error);
  }

  .group-title {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: inherit;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .group-children {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 4px;
  }

  .session-row {
    height: 34px;
    padding: 0 7px 0 8px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    min-width: 0;
    transition:
      background-color 140ms ease,
      box-shadow 180ms ease,
      transform 220ms var(--ease-spring-crisp);
  }

  .session-row:hover {
    background: var(--bg-surface-hover);
  }

  .session-row:active {
    transform: scale(0.985);
  }

  .session-row.active {
    background: var(--bg-active);
    box-shadow: var(--active-row-shadow);
  }

  .is-draft-row .row-label {
    font-style: italic;
    color: var(--text-secondary);
  }

  .row-label {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 400;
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
    padding: 1px 6px;
    border-radius: 5px;
    border: 1px solid var(--border-focus);
    background: var(--bg-code);
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    outline: none;
  }

  .row-pill,
  .row-time-static {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-faint);
    max-width: 74px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Zero-jitter overlapping right action slot */
  .row-right {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 22px;
    height: 22px;
    flex-shrink: 0;
  }

  .row-meta {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-faint);
    max-width: 70px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition:
      opacity 130ms ease,
      transform 200ms var(--ease-spring-crisp);
  }

  .row-action {
    position: absolute;
    right: 0;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    transform: scale(0.82);
    pointer-events: none;
    transition:
      opacity 130ms ease,
      transform 200ms var(--ease-spring-crisp),
      background-color 130ms ease,
      color 130ms ease;
  }

  .group-head:hover .row-meta,
  .session-row:hover .row-meta {
    opacity: 0;
    transform: scale(0.86);
  }

  .group-head:hover .row-action,
  .session-row:hover .row-action {
    opacity: 1;
    transform: scale(1);
    pointer-events: auto;
  }

  .row-action:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .row-close:hover {
    background: var(--bg-error);
    color: var(--red);
  }

  .idle-repos {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .repo-row {
    width: 100%;
    height: 32px;
    padding: 0 7px 0 8px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
    text-align: left;
  }

  .repo-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .repo-row .row-label {
    font-size: var(--fs-ui);
    color: inherit;
  }

  .repo-icon {
    color: var(--text-faint);
    flex-shrink: 0;
  }

  .repo-plus {
    opacity: 0;
    color: var(--text-muted);
    transform: scale(0.85);
    transition:
      opacity 130ms ease,
      transform 200ms var(--ease-spring-crisp);
  }

  .repo-row:hover .repo-plus {
    opacity: 1;
    transform: scale(1);
  }

  .repo-more {
    padding: 6px 8px;
    text-align: left;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-faint);
  }

  .repo-more:hover {
    color: var(--text-secondary);
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-draft {
    border: 1.4px solid var(--dot-idle);
    background: transparent;
  }

  .dot-idle {
    background: var(--dot-idle);
  }

  .dot-running {
    background: var(--dot-running);
  }

  .dot-waiting {
    background: var(--dot-waiting);
  }

  .dot-unread {
    background: var(--dot-done);
  }

  .dot-error {
    background: var(--dot-error);
  }

  /* Quiet Minimal Sidebar Footer */
  .sidebar-footer {
    height: 42px;
    padding: 0 9px;
    border-top: 1px solid var(--border);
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
    border-radius: 8px;
    color: var(--text-muted);
  }

  .mem-status:hover,
  .mem-status.is-open {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .mem-num {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    font-weight: 500;
  }

  .footer-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .lang-btn {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    font-weight: 500;
  }

  .metrics-pop-wrap {
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 48px;
    z-index: 40;
  }

  .metrics-pop-wrap :global(.metrics-popover) {
    border-radius: 14px;
    padding: 11px 13px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-secondary);
  }

  .mp-row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  .mp-head {
    color: var(--text-primary);
    font-weight: 600;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }

  .mp-green {
    color: var(--green);
  }

  /* Main Workspace */
  .main-pane {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
    background-image: var(--canvas-ambient);
  }

  /* Whisper-soft scroll feather masks under floating Liquid Glass bars */
  .top-fade {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 62px;
    background: var(--canvas-fade-top);
    pointer-events: none;
    z-index: 15;
  }

  .bottom-fade {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 118px;
    background: var(--canvas-fade-bottom);
    pointer-events: none;
    z-index: 15;
  }

  /* Floating Transparent Liquid Glass Topbar */
  .main-chrome {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: var(--chrome-height);
    padding: 0 16px 0 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    z-index: 25;
    user-select: none;
    transition: padding-left 360ms var(--ease-spring-smooth);
  }

  .main-chrome.with-lights {
    padding-left: 86px;
  }

  .main-chrome-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
  }

  .active-tab-pill {
    position: relative;
    isolation: isolate;
    height: 30px;
    padding: 0 13px;
    border-radius: 999px;
    background: var(--glass-btn-bg);
    border: 1px solid var(--glass-fallback-border);
    box-shadow: var(--glass-shadow-subtle);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    min-width: 0;
    max-width: min(420px, 100%);
  }

  .tab-pill-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .main-chrome-right {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-shrink: 0;
  }

  .main-chrome :global(.glass-icon-btn) {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: var(--text-secondary);
  }

  .main-chrome :global(.glass-icon-btn:hover),
  .main-chrome :global(.glass-icon-btn.is-on) {
    color: var(--text-primary);
  }

  .main-chrome :global(.glass-top-pill) {
    height: 30px;
    padding: 0 13px;
    border-radius: 999px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-secondary);
    gap: 5px;
  }

  .main-chrome :global(.glass-top-pill:hover) {
    color: var(--text-primary);
  }

  .main-chrome :global(.glass-top-preview) {
    color: var(--green);
  }

  .more-wrap {
    position: relative;
  }

  .more-menu-wrap {
    position: absolute;
    right: 0;
    top: 38px;
    z-index: 45;
  }

  .more-menu-wrap :global(.more-menu) {
    min-width: 204px;
    padding: 5px;
    border-radius: 14px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .menu-sep {
    height: 1px;
    background: var(--border);
    margin: 4px 7px;
  }

  .more-item {
    width: 100%;
    padding: 7px 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-primary);
    text-align: left;
  }

  .more-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .more-kbd {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
  }

  .error-strip {
    position: absolute;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    width: min(680px, calc(100% - 48px));
    padding: 9px 14px;
    border-radius: 12px;
    background: var(--bg-error);
    border: 1px solid var(--red-border);
    color: var(--red);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    z-index: 30;
    -webkit-backdrop-filter: blur(14px);
    backdrop-filter: blur(14px);
  }

  .error-close {
    color: var(--red);
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .error-close:hover {
    background: var(--bg-error);
  }

  .canvas-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    position: relative;
  }

  .canvas-layer {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* Zen Minimalist Draft Stage */
  .draft-stage {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 48px 28px 144px;
  }

  .draft-inner {
    width: 100%;
    max-width: 560px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 18px;
  }

  .draft-dir-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    border-radius: 999px;
    color: var(--text-muted);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .draft-dir-link:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .draft-title {
    font-size: var(--fs-display);
    line-height: var(--lh-display);
    font-weight: 600;
    letter-spacing: var(--ls-display);
    color: var(--text-primary);
  }

  /* Showstopper: WebGL2 Refracting GlassLens Engine Picker */
  .engine-seg {
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 4px;
    border-radius: 999px;
    background: var(--glass-track-bg);
    border: 1px solid var(--border);
  }

  .engine-opt {
    position: relative;
    height: 36px;
    padding: 0 16px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-muted);
    transition: color 180ms ease;
  }

  .engine-opt:hover:not(:disabled) {
    color: var(--text-primary);
  }

  .engine-opt.is-selected {
    color: var(--text-primary);
  }

  :global([data-glass-traveling]) .engine-opt.is-selected {
    color: var(--text-muted);
  }

  .engine-highlight {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: var(--glass-highlight-bg);
    box-shadow: var(--active-row-shadow);
  }

  .engine-content {
    position: relative;
    z-index: 20;
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .draft-prompts {
    margin-top: 2px;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .draft-chip {
    padding: 7px 14px;
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .draft-chip:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .chip-arrow {
    color: var(--text-faint);
    transition: transform 220ms var(--ease-spring-crisp), color 140ms ease;
  }

  .draft-chip:hover .chip-arrow {
    color: var(--text-secondary);
    transform: translate(1.5px, -1.5px);
  }

  /* Floating Liquid Glass Composer Dock */
  .composer-dock {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 0 28px 18px;
    pointer-events: none;
    z-index: 22;
  }

  .composer-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 7px;
    pointer-events: auto;
  }

  .attach-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 6px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--glass-fallback-bg);
    border: 1px solid var(--border-strong);
    color: var(--text-secondary);
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
  }

  .att-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    color: var(--text-muted);
  }

  .att-remove:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .composer-col :global(.pill-box) {
    border-radius: 22px;
    padding: 13px 12px 10px 15px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }

  .composer-input {
    width: 100%;
    height: 26px;
    max-height: 184px;
    resize: none;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    letter-spacing: var(--ls-body);
    padding: 0 2px;
    transition: height 180ms var(--ease-spring-crisp);
  }

  .composer-input::placeholder {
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
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .dir-chip {
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .dir-chip:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .cli-select-wrap {
    position: relative;
  }

  .cli-select-btn {
    height: 30px;
    padding: 0 11px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-primary);
    white-space: nowrap;
  }

  .cli-select-btn:hover,
  .cli-select-btn.is-open {
    background: var(--bg-surface-hover);
  }

  .cli-btn-model {
    font-weight: 500;
    color: var(--text-primary);
  }

  .cli-btn-effort {
    color: var(--text-muted);
    font-weight: 400;
  }

  .cli-btn-fast {
    color: var(--amber);
    flex-shrink: 0;
  }

  .cli-chev {
    color: var(--text-faint);
    transition: transform 240ms var(--ease-spring-crisp);
  }

  .cli-chev.is-open {
    transform: rotate(180deg);
  }

  /* Floating Liquid Glass Config Popover — hovers cleanly above composer rim */
  .cfg-popover-wrap {
    position: absolute;
    right: 0;
    bottom: 68px;
    z-index: 45;
  }

  .cfg-popover-wrap :global(.cfg-popover) {
    width: 276px;
    padding: 6px;
    border-radius: 16px;
    overflow: hidden;
  }

  .cfg-page {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .cfg-row {
    width: 100%;
    height: 36px;
    padding: 0 10px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    transition: background-color 140ms ease;
  }

  .cfg-row:hover {
    background: var(--bg-surface-hover);
  }

  .cfg-label {
    font-weight: 400;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .cfg-val {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    min-width: 0;
  }

  .cfg-val-text {
    max-width: 132px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cfg-chev-ico {
    color: var(--text-faint);
    flex-shrink: 0;
  }

  .cfg-divider {
    height: 1px;
    background: var(--border);
    margin: 4px 8px;
  }

  .cfg-back {
    width: 100%;
    height: 34px;
    padding: 0 8px;
    margin-bottom: 3px;
    border-radius: 8px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-muted);
    text-align: left;
  }

  .cfg-back:hover {
    color: var(--text-primary);
    background: var(--bg-surface-hover);
  }

  .cfg-sublist {
    display: flex;
    flex-direction: column;
    gap: 1.5px;
    max-height: 248px;
    overflow-y: auto;
  }

  .cfg-opt {
    width: 100%;
    height: 34px;
    padding: 0 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-primary);
    text-align: left;
  }

  .cfg-opt:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .cfg-opt.selected {
    background: var(--bg-surface-hover);
    font-weight: 500;
  }

  .cfg-opt-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cfg-agent-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .cfg-check {
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .cli-menu-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .cli-mb {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
  }

  /* Tinted Liquid Glass Send / Stop Action Orb */
  .pill-right :global(.pill-send) {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--send-bg);
    color: var(--send-fg);
    flex-shrink: 0;
  }

  .pill-right :global(.pill-send:disabled) {
    opacity: 1;
    background: var(--send-disabled-bg);
    color: var(--send-disabled-fg);
  }

  .pill-right :global(.pill-send:hover:not(:disabled)) {
    background: var(--send-hover);
  }

  .pill-right :global(.pill-stop) {
    background: var(--red-solid);
    color: var(--on-solid);
  }

  .pill-right :global(.pill-stop:hover) {
    background: var(--red-solid-hover);
  }

  /* Liquid Glass Slash Command Menu */
  .slash-wrap {
    width: 100%;
  }

  .slash-wrap :global(.slash-menu) {
    border-radius: 14px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .slash-item {
    width: 100%;
    padding: 8px 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 10px;
    text-align: left;
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .slash-item:hover,
  .slash-item.active {
    background: var(--bg-surface-hover);
  }

  .slash-cmd {
    font-weight: 600;
    color: var(--text-primary);
    min-width: 92px;
  }

  .slash-desc {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-secondary);
  }

  /* Floating Native macOS Zoom HUD */
  .zoom-hud-wrap {
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 120;
    pointer-events: none;
  }

  .zoom-hud-wrap :global(.zoom-hud) {
    padding: 6px 14px;
    border-radius: 999px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    font-weight: 500;
    color: var(--text-primary);
  }

  /* Cmd+K Liquid Glass Spotlight Palette */
  .palette-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.22);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 14vh;
    z-index: 100;
  }

  .palette-sheet {
    width: min(560px, calc(100% - 32px));
  }

  .palette-sheet :global(.palette-box) {
    border-radius: 18px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .palette-input-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    border-bottom: 1px solid var(--border);
  }

  .palette-search-ico {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .palette-input {
    width: 100%;
    padding: 14px 0;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    outline: none;
  }

  .palette-input::placeholder {
    color: var(--text-faint);
  }

  .palette-list {
    max-height: 360px;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .palette-empty {
    padding: 20px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .palette-item {
    width: 100%;
    padding: 8px 10px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    gap: 10px;
    text-align: left;
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .palette-item:hover,
  .palette-item.active {
    background: var(--bg-surface-hover);
  }

  .palette-tag {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    padding: 2px 7px;
    border-radius: 5px;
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
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
    flex-shrink: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .shell,
    .sidebar-wrap,
    .sidebar,
    .main-chrome,
    .group-chev,
    .row-meta,
    .row-action,
    .cli-chev {
      transition: none;
    }
  }
</style>
