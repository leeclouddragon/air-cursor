<script lang="ts">
  // AirCursor — Restrained macOS Tahoe Liquid Glass × 120Hz ProMotion Multi-CLI Console.
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import { i18n } from './lib/i18n.svelte';
  import { cliShort, folderName, shortPath, sortByUrgency, store } from './lib/helpers';
  import CliIcon from './lib/CliIcon.svelte';
  import Icon from './lib/Icon.svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Composer, { type SlashCmd } from './lib/Composer.svelte';
  import CommandPalette, { type PaletteItem } from './lib/CommandPalette.svelte';
  import AppearanceModal, { type AppearanceState } from './lib/AppearanceModal.svelte';
  import UsagePopover from './lib/UsagePopover.svelte';
  import ImageLightbox from './lib/ImageLightbox.svelte';
  import VirtualMessageList from './lib/VirtualMessageList.svelte';
  import { GlassSurface, GlassSwap } from './lib/liquid-glass';
  import {
    SPRING,
    SpringValue,
    createStreamSmoother,
    macosCanvasReveal,
    macosPop,
    macosPopover,
    probeEffectiveFps,
    withThemeTransition,
  } from './lib/motion';
  import type {
    ChatItem,
    CliInfo,
    CliType,
    ExecutionMode,
    LocalSkill,
    QueuedMessage,
    SystemMetrics,
    TaskEventEnvelope,
    TaskSummary,
    UsageOverview,
  } from './lib/types';

  const K_THEME = 'aircursor-theme-v2';
  const K_APPEARANCE = 'aircursor-appearance-v1';
  const K_SIDEBAR = 'aircursor-sidebar-collapsed';
  const K_TASK = 'aircursor-last-task';
  const K_CLI = 'aircursor-last-cli';
  const K_PREFS = 'aircursor-cli-configs-v1';
  const K_ZOOM = 'aircursor-zoom';

  interface CliPrefs {
    model?: string;
    effort?: string;
    fast_mode?: boolean;
    execution_mode?: ExecutionMode;
  }

  function loadInitialAppearance(): AppearanceState {
    try {
      const savedAp = store.get(K_APPEARANCE);
      if (savedAp) {
        const parsed = JSON.parse(savedAp) as Partial<AppearanceState>;
        return {
          mode: parsed.mode === 'light' || parsed.mode === 'dark' || parsed.mode === 'system' ? parsed.mode : 'system',
          preset: parsed.preset === 'cursor' || parsed.preset === 'codex' || parsed.preset === 'antigravity' ? parsed.preset : 'cursor',
          accent: parsed.accent === 'default' || parsed.accent === 'orange' || parsed.accent === 'graphite' || parsed.accent === 'emerald' || parsed.accent === 'indigo' ? parsed.accent : 'default',
          contrast: parsed.contrast === 'strong' ? 'strong' : 'default',
        };
      }
      const legacy = store.get(K_THEME);
      if (legacy === 'light' || legacy === 'dark') {
        return { mode: legacy, preset: 'cursor', accent: 'default', contrast: 'default' };
      }
    } catch {
      // ignore corrupt appearance cache
    }
    return { mode: 'system', preset: 'cursor', accent: 'default', contrast: 'default' };
  }

  function loadInitialCli(): CliType {
    const c = store.get(K_CLI);
    return c === 'codex' || c === 'claude' || c === 'agy' ? c : 'codex';
  }

  let appearance = $state<AppearanceState>(loadInitialAppearance());
  let systemPrefersDark = $state(
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );
  const theme = $derived<'light' | 'dark'>(
    appearance.mode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : appearance.mode
  );
  let showAppearance = $state(false);
  let uiZoom = $state(1);
  let committedZoom = $state(1);
  let visualZoom = $state(1);
  let hudText = $state<string | null>(null);
  let dragDepth = $state(0);
  let displayHz = $state(120);

  let sidebarCollapsed = $state(store.get(K_SIDEBAR) === '1');
  let agentFilter = $state<CliType | null>(null);
  let showAgentFilter = $state(false);
  let showUsage = $state(false);
  let usage = $state<UsageOverview | null>(null);
  let usageLoading = $state(false);
  let showPalette = $state(false);
  let paletteQuery = $state('');
  let showMoreMenu = $state(false);
  let showCliMenu = $state(false);
  let cliPrefs = $state<Record<string, CliPrefs>>({});

  let clis = $state<CliInfo[]>([]);
  let repos = $state<string[]>([]);
  let tasks = $state<TaskSummary[]>([]);
  let activeTaskId = $state<string | null>(null);
  let draftDir = $state<string>('');
  let selectedCli = $state<CliType>(loadInitialCli());
  let items = $state<ChatItem[]>([]);
  let nextCursor = $state<number | null>(null);
  let totalCount = $state(0);
  let unreadTaskIds = $state<Record<string, boolean>>({});
  let metrics = $state<SystemMetrics>({ app_mb: 92.4, cli_mb: 0, total_mb: 92.4, active_clis: 0, swap_used_mb: 0 });

  let sending = $state(false);
  let errorNotice = $state<string | null>(null);
  let draftText = $state('');
  let pendingAttachments = $state<string[]>([]);
  let draftsByKey = $state<Record<string, { text: string; attachments: string[] }>>({});
  let queuedByTask = $state<Record<string, QueuedMessage[]>>({});
  let localSkills = $state<LocalSkill[]>([]);
  let lightboxPath = $state<string | null>(null);
  let composerRef: ReturnType<typeof Composer> | undefined = $state();
  let messageListRef: ReturnType<typeof VirtualMessageList> | undefined = $state();

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let errorTimer: number | null = null;
  let zoomHudTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  const zoomSpring = new SpringValue(1, SPRING.ZOOM, (val, settled) => {
    visualZoom = val;
    if (settled) {
      committedZoom = val;
      document.documentElement.style.zoom = String(val);
    }
  });
  const zoomScaleRatio = $derived(committedZoom > 0 ? visualZoom / committedZoom : 1);

  const streamSmoother = createStreamSmoother((entries) => {
    for (const e of entries) {
      if (e.taskId !== activeTaskId) continue;
      const idx = findMsgTail(e.messageId);
      if (idx >= 0) {
        items[idx] =
          e.field === 'thinking'
            ? { ...items[idx], thinking: (items[idx].thinking ?? '') + e.delta }
            : { ...items[idx], text: items[idx].text + e.delta };
      } else {
        totalCount++;
        items = [
          ...items,
          {
            id: e.messageId,
            seq: e.seq,
            role: 'assistant',
            text: e.field === 'text' ? e.delta : '',
            thinking: e.field === 'thinking' ? e.delta : undefined,
            created_at: e.timestamp,
          },
        ];
      }
    }
  });

  const activeTask = $derived(tasks.find((t) => t.task_id === activeTaskId) ?? null);
  const currentDir = $derived(activeTask ? activeTask.project_dir : draftDir);
  const draftProjects = $derived([...new Set([draftDir, ...tasks.map((task) => task.project_dir), ...repos].filter(Boolean))]);
  const sortedTasks = $derived(sortByUrgency(tasks));
  const visibleClis = $derived(clis.filter((c) => c.cli_type !== 'grok_build'));
  const currentCliType = $derived(activeTask?.cli_type ?? selectedCli);
  const activeCliInfo = $derived(clis.find((c) => c.cli_type === currentCliType) ?? null);
  const activeCliModels = $derived(activeCliInfo?.models ?? []);
  const currentModelId = $derived(
    activeTask?.model ?? cliPrefs[currentCliType]?.model ?? activeCliInfo?.default_model ?? activeCliModels[0]?.id ?? null
  );
  const currentModelObj = $derived(activeCliModels.find((m) => m.id === currentModelId) ?? null);
  const currentModelLabel = $derived(currentModelObj?.label ?? currentModelId ?? activeCliInfo?.label ?? cliShort(currentCliType));
  const activeModelEfforts = $derived(currentModelObj?.efforts ?? []);
  const currentEffort = $derived.by(() => {
    const exp = activeTask?.effort ?? cliPrefs[currentCliType]?.effort;
    if (exp && (!activeModelEfforts.length || activeModelEfforts.includes(exp))) return exp;
    const def = activeCliInfo?.default_effort;
    if (def && currentModelId === activeCliInfo?.default_model && (!activeModelEfforts.length || activeModelEfforts.includes(def))) return def;
    return currentModelObj?.default_effort ?? def ?? activeModelEfforts[0] ?? null;
  });
  const currentFastMode = $derived(
    Boolean(activeCliInfo?.supports_fast && (activeTask ? activeTask.fast_mode : cliPrefs[currentCliType]?.fast_mode))
  );
  const currentMode = $derived<ExecutionMode>(
    activeTask?.execution_mode ?? cliPrefs[currentCliType]?.execution_mode ?? 'default'
  );
  const activeQueue = $derived<QueuedMessage[]>(activeTaskId ? queuedByTask[activeTaskId] ?? [] : []);
  const promptHistory = $derived<string[]>(
    items.filter((m) => m.role === 'user' && m.text.trim()).map((m) => m.text)
  );

  const slashCommands = $derived.by((): SlashCmd[] => {
    const trimmed = draftText.trimStart();
    if (!trimmed.startsWith('/') || /[\n ]/.test(trimmed)) return [];
    const q = trimmed.slice(1).toLowerCase();
    const clear = (fn: () => void) => () => {
      draftText = '';
      fn();
    };
    const all: SlashCmd[] = [
      { cmd: '/new', desc: i18n.t.slashNew, run: clear(() => startDraft(currentDir)) },
      { cmd: '/open', desc: i18n.t.slashOpen, run: clear(() => currentDir && openLocal(currentDir)) },
      { cmd: '/plan', desc: i18n.t.modePlanDesc, run: clear(() => void setModeWithHud('plan')) },
      { cmd: '/auto', desc: i18n.t.modeAutoDesc, run: clear(() => void setModeWithHud('auto')) },
      { cmd: '/ask', desc: i18n.t.modeDefaultDesc, run: clear(() => void setModeWithHud('default')) },
      { cmd: '/find', desc: i18n.t.slashFind, run: clear(() => activeTask && messageListRef?.openFind()) },
      { cmd: '/copy', desc: i18n.t.slashCopy, run: clear(() => void copyLastReply()) },
      { cmd: '/export', desc: i18n.t.slashExport, run: clear(() => void exportConversationMarkdown()) },
      { cmd: '/usage', desc: i18n.t.usageTitle, run: clear(() => { showUsage = true; void refreshUsage(false); }) },
      { cmd: '/appearance', desc: i18n.t.slashAppearance, run: clear(() => (showAppearance = true)) },
      { cmd: '/theme', desc: theme === 'light' ? i18n.t.slashThemeDark : i18n.t.slashThemeLight, run: clear(toggleTheme) },
      { cmd: '/lang', desc: i18n.t.slashLang, run: clear(() => i18n.toggle()) },
      { cmd: '/folder', desc: i18n.t.slashFolder, run: clear(handlePickFolder) },
      ...(activeTask?.status === 'running' ? [{ cmd: '/stop', desc: i18n.t.slashStop, run: clear(() => void stopWithHud()) }] : []),
    ];
    return all.filter((c) => c.cmd.slice(1).includes(q) || c.desc.toLowerCase().includes(q));
  });

  const paletteItems = $derived.by((): PaletteItem[] => {
    const q = paletteQuery.trim().toLowerCase();
    const list: PaletteItem[] = [
      { id: 'act-new', group: i18n.t.paletteGroupActions, label: i18n.t.paletteNewTask, meta: '⌘N', run: () => startDraft('') },
      ...(activeTask ? [{ id: 'act-find', group: i18n.t.paletteGroupActions, label: i18n.t.findInChat, meta: '⌘F', run: () => messageListRef?.openFind() }] : []),
      ...(items.some((m) => m.role === 'assistant' && m.text.trim()) ? [{ id: 'act-copy', group: i18n.t.paletteGroupActions, label: i18n.t.copyLastReply, meta: '⌘⇧C', run: () => void copyLastReply() }] : []),
      ...(items.length > 0 ? [{ id: 'act-export', group: i18n.t.paletteGroupActions, label: i18n.t.exportMarkdown, run: () => void exportConversationMarkdown() }] : []),
      { id: 'act-usage', group: i18n.t.paletteGroupActions, label: i18n.t.usageTitle, run: () => { showUsage = true; void refreshUsage(false); } },
      { id: 'act-appearance', group: i18n.t.paletteGroupActions, label: i18n.t.appearanceTitle, meta: '⌘,', run: () => (showAppearance = true) },
      { id: 'act-folder', group: i18n.t.paletteGroupActions, label: i18n.t.palettePickFolder, run: handlePickFolder },
      { id: 'act-theme', group: i18n.t.paletteGroupActions, label: theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight, run: toggleTheme },
      { id: 'act-lang', group: i18n.t.paletteGroupActions, label: i18n.t.paletteSwitchLang, meta: i18n.locale === 'en' ? 'EN / 中' : '中 / EN', run: () => i18n.toggle() },
      { id: 'act-zi', group: i18n.t.paletteGroupActions, label: i18n.t.zoomCurrent(Math.round(uiZoom * 100)), meta: '⌘+', run: () => adjustZoom(0.05) },
      { id: 'act-zo', group: i18n.t.paletteGroupActions, label: i18n.t.zoomOut, meta: '⌘-', run: () => adjustZoom(-0.05) },
      ...tasks.map((t) => ({ id: `t-${t.task_id}`, group: i18n.t.paletteGroupTasks, label: t.title, meta: `${cliShort(t.cli_type)} · ${t.project_dir ? folderName(t.project_dir) : i18n.t.noProject}`, run: () => selectTask(t.task_id) })),
      ...repos.map((r) => ({ id: `r-${r}`, group: i18n.t.paletteGroupProjects, label: folderName(r), meta: shortPath(r), run: () => startDraft(r) })),
    ];
    const filtered = q ? list.filter((i) => i.label.toLowerCase().includes(q) || (i.meta?.toLowerCase().includes(q) ?? false)) : list;
    return filtered.slice(0, 18);
  });

  $effect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.preset = appearance.preset;
    root.dataset.accent = appearance.accent;
    root.dataset.contrast = appearance.contrast;
    void ipc.setWindowTheme(theme);
    store.set(K_THEME, theme);
    store.set(K_APPEARANCE, JSON.stringify(appearance));
  });
  $effect(() => store.set(K_SIDEBAR, sidebarCollapsed ? '1' : '0'));
  $effect(() => store.set(K_CLI, selectedCli));
  $effect(() => {
    const dir = currentDir;
    void ipc.listLocalSkills(dir).then((skills) => (localSkills = skills)).catch(() => {});
  });
  $effect(() => {
    const n = tasks.filter((t) => t.status === 'waiting_approval').length;
    document.title = n > 0 ? i18n.t.pendingTitle(n) : 'AirCursor';
  });

  function showError(err: unknown, fallback = i18n.t.errDefault) {
    errorNotice = (typeof err === 'string' ? err : err instanceof Error ? err.message : fallback) || fallback;
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    errorTimer = window.setTimeout(() => (errorNotice = null), 6500);
  }

  function clearError() {
    errorNotice = null;
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    errorTimer = null;
  }

  function applyAppearance(next: AppearanceState) {
    withThemeTransition(() => {
      appearance = next;
    });
  }

  function toggleTheme() {
    applyAppearance({ ...appearance, mode: theme === 'light' ? 'dark' : 'light' });
  }

  function showHud(text: string, ms = 1100) {
    hudText = text;
    if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
    zoomHudTimer = window.setTimeout(() => (hudText = null), ms);
  }

  function setZoomTarget(raw: number, hud = true) {
    const next = Math.min(1.25, Math.max(0.85, Math.round(raw * 100) / 100));
    uiZoom = next;
    zoomSpring.setTarget(next);
    store.set(K_ZOOM, String(next));
    if (hud) showHud(`${Math.round(next * 100)}%`, 950);
  }

  async function setModeWithHud(mode: ExecutionMode) {
    await applyConfig({ execution_mode: mode });
    showHud(mode === 'plan' ? i18n.t.modePlan : mode === 'auto' ? i18n.t.modeAuto : i18n.t.modeDefault);
  }

  function cycleExecutionMode() {
    const next: ExecutionMode = currentMode === 'default' ? 'plan' : currentMode === 'plan' ? 'auto' : 'default';
    void setModeWithHud(next);
  }

  async function copyLastReply() {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].role === 'assistant' && items[i].text.trim()) {
        try {
          await navigator.clipboard.writeText(items[i].text);
          showHud(i18n.t.hudCopied);
        } catch {
          // ignore clipboard denial
        }
        return;
      }
    }
  }

  async function exportConversationMarkdown() {
    if (!items.length) return;
    const title = activeTask?.title || folderName(currentDir) || i18n.t.newTask;
    const parts: string[] = [`# ${title}`];
    for (const m of items) {
      if (m.role === 'user') parts.push(`## User\n\n${m.text}`);
      else if (m.role === 'assistant' && m.text.trim()) parts.push(`## Assistant\n\n${m.text}`);
    }
    try {
      await navigator.clipboard.writeText(parts.join('\n\n'));
      showHud(i18n.t.hudExported);
    } catch {
      // ignore clipboard denial
    }
  }

  async function stopWithHud() {
    await handleStop();
    showHud(i18n.t.hudStopped);
  }

  function stepTask(delta: -1 | 1) {
    if (!sortedTasks.length) return;
    const idx = sortedTasks.findIndex((t) => t.task_id === activeTaskId);
    const nextIdx = idx < 0 ? 0 : (idx + delta + sortedTasks.length) % sortedTasks.length;
    void selectTask(sortedTasks[nextIdx].task_id);
  }

  const adjustZoom = (d: number) => setZoomTarget(Math.round((uiZoom + d) * 20) / 20, true);
  const findMsgTail = (id: string) => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].id === id) return i;
    return -1;
  };
  const refreshMetrics = () => void ipc.getMetrics().then((m) => (metrics = m)).catch(() => {});

  async function refreshUsage(force = false) {
    if (usageLoading) return;
    usageLoading = true;
    try {
      usage = await ipc.getProviderUsage(force);
    } catch {
      // keep previous snapshot on transient read errors
    } finally {
      usageLoading = false;
    }
  }

  let colorSchemeMedia: MediaQueryList | null = null;
  const onColorSchemeChange = (e: MediaQueryListEvent) => (systemPrefersDark = e.matches);

  onMount(async () => {
    colorSchemeMedia = window.matchMedia('(prefers-color-scheme: dark)');
    systemPrefersDark = colorSchemeMedia.matches;
    colorSchemeMedia.addEventListener('change', onColorSchemeChange);

    const z = Number(store.get(K_ZOOM));
    if (z >= 0.85 && z <= 1.25) {
      uiZoom = committedZoom = visualZoom = z;
      zoomSpring.jump(z);
      document.documentElement.style.zoom = String(z);
    }
    try {
      const p = store.get(K_PREFS);
      if (p) cliPrefs = JSON.parse(p);
    } catch {
      // ignore corrupt cache
    }

    void Promise.all([ipc.getDisplayRefreshRate(), probeEffectiveFps(18)]).then(([a, b]) => (displayHz = Math.max(a, b)));
    void refreshUsage(false);

    try {
      const [det, initTasks, initMetrics, wsRepos] = await Promise.all([
        ipc.detectClis(),
        ipc.listTasks(),
        ipc.getMetrics(),
        ipc.listWorkspaceRepos(),
      ]);
      clis = det;
      tasks = initTasks;
      metrics = initMetrics;
      repos = wsRepos;
      if (!det.some((x) => x.cli_type === selectedCli && x.available)) {
        const first = det.find((x) => x.available);
        if (first) selectedCli = first.cli_type;
      }
      if (initTasks.length) {
        const last = store.get(K_TASK);
        await selectTask(last && initTasks.some((x) => x.task_id === last) ? last : initTasks[0].task_id);
      } else {
        composerRef?.focus();
      }
      unlistenEvents = await ipc.onTaskEventsBatch(enqueueBatch);
      unlistenDrop = await ipc.onFileDrop(onNativeDrop);
    } catch (err) {
      showError(err, i18n.t.errInit);
    }

    window.addEventListener('keydown', onGlobalKey);
    window.addEventListener('click', closeMenus);
    window.addEventListener('wheel', onPinchWheel, { passive: false });
    metricsTimer = window.setInterval(refreshMetrics, 5000);
  });

  onDestroy(() => {
    unlistenEvents?.();
    unlistenDrop?.();
    streamSmoother.destroy();
    zoomSpring.cancel();
    colorSchemeMedia?.removeEventListener('change', onColorSchemeChange);
    window.removeEventListener('keydown', onGlobalKey);
    window.removeEventListener('click', closeMenus);
    window.removeEventListener('wheel', onPinchWheel);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
  });

  function closeMenus() {
    showCliMenu = showMoreMenu = showAgentFilter = showUsage = false;
  }

  function onPinchWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const d = -e.deltaY * 0.004;
    if (Math.abs(d) >= 0.001) setZoomTarget(uiZoom + d, true);
  }

  function saveCurrentDraft() {
    const key = activeTaskId ?? '__draft__';
    draftsByKey = {
      ...draftsByKey,
      [key]: { text: draftText, attachments: [...pendingAttachments] },
    };
  }

  function restoreDraftFor(key: string) {
    const saved = draftsByKey[key];
    draftText = saved?.text ?? '';
    pendingAttachments = saved?.attachments ? [...saved.attachments] : [];
    if (!draftText) composerRef?.resetHeight();
  }

  function startDraft(dir: string, cli?: CliType) {
    saveCurrentDraft();
    streamSmoother.flush();
    clearError();
    if (cli) selectedCli = cli;
    activeTaskId = null;
    draftDir = dir.trim();
    items = [];
    nextCursor = null;
    totalCount = 0;
    restoreDraftFor('__draft__');
    composerRef?.focus();
  }

  async function selectTask(taskId: string) {
    if (activeTaskId !== taskId) saveCurrentDraft();
    streamSmoother.flush();
    clearError();
    activeTaskId = taskId;
    restoreDraftFor(taskId);
    if (unreadTaskIds[taskId]) {
      const next = { ...unreadTaskIds };
      delete next[taskId];
      unreadTaskIds = next;
    }
    store.set(K_TASK, taskId);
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

  async function loadOlder() {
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

  function enqueueBatch(batch: TaskEventEnvelope[]) {
    queuedEvents.push(...batch);
    if (rafHandle === null) {
      rafHandle = window.requestAnimationFrame(() => {
        rafHandle = null;
        const snap = queuedEvents;
        queuedEvents = [];
        for (const ev of snap) handleEvent(ev);
      });
    }
  }

  function handleEvent(ev: TaskEventEnvelope) {
    const { task_id, payload } = ev;
    if (payload.kind === 'task_title_changed') {
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, title: payload.title, updated_at: ev.timestamp } : t));
      return;
    }
    if (payload.kind === 'task_status_changed') {
      if (payload.status !== 'running') streamSmoother.flush(task_id);
      tasks = tasks.map((t) =>
        t.task_id === task_id
          ? { ...t, status: payload.status, preview_url: payload.preview_url !== undefined ? payload.preview_url : t.preview_url, updated_at: ev.timestamp }
          : t
      );
      if (payload.status === 'idle' && (queuedByTask[task_id]?.length ?? 0) > 0) {
        void drainQueuedForTask(task_id);
      }
      return;
    }
    if (task_id !== activeTaskId) {
      if (payload.kind === 'turn_completed') unreadTaskIds = { ...unreadTaskIds, [task_id]: true };
      return;
    }
    if (payload.kind === 'text_delta' && !payload.delta) {
      if (findMsgTail(payload.message_id) < 0) {
        totalCount++;
        items = [...items, { id: payload.message_id, seq: ev.seq, role: 'assistant', text: '', created_at: ev.timestamp }];
      }
      return;
    }
    if (payload.kind === 'thinking_delta' || payload.kind === 'text_delta') {
      streamSmoother.push(task_id, payload.message_id, payload.kind === 'thinking_delta' ? 'thinking' : 'text', payload.delta, ev.seq, ev.timestamp);
      return;
    }
    streamSmoother.flush(task_id);
    if (payload.kind === 'tool_activity') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) {
        const list = items[idx].tools ?? [];
        const ti = list.findIndex((x) => x.tool_id === payload.tool.tool_id);
        items[idx] = { ...items[idx], tools: ti >= 0 ? list.map((x, i) => (i === ti ? payload.tool : x)) : [...list, payload.tool] };
      }
    } else if (payload.kind === 'steps_updated') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) {
        items[idx] = { ...items[idx], steps: payload.steps };
      }
    } else if (payload.kind === 'approval_required') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], approval: payload.approval };
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, status: 'waiting_approval' } : t));
    } else if (payload.kind === 'turn_completed') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], turn_summary: payload.summary };
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, last_summary: payload.summary.plain_summary, preview_url: payload.summary.preview_url ?? t.preview_url } : t));
    } else if (payload.kind === 'error') {
      totalCount++;
      items = [...items, { id: payload.message_id, seq: ev.seq, role: 'system', text: `${i18n.t.errExecPrefix}${payload.error}`, created_at: ev.timestamp }];
    }
  }

  async function handlePickFolder() {
    clearError();
    try {
      const dir = await ipc.pickDirectory();
      if (dir) {
        if (!repos.includes(dir)) repos = [dir, ...repos];
        startDraft(dir);
      }
    } catch (err) {
      showError(err, i18n.t.errPickFolder);
    }
  }

  async function applyConfig(patch: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }) {
    const nextModel = patch.model !== undefined ? patch.model : currentModelId;
    const mObj = activeCliModels.find((m) => m.id === nextModel) ?? null;
    let nextEff = patch.effort !== undefined ? patch.effort : currentEffort;
    if (mObj?.efforts.length && (!nextEff || !mObj.efforts.includes(nextEff))) nextEff = mObj.default_effort || mObj.efforts[0];
    const nextFast = patch.fast_mode !== undefined ? patch.fast_mode : currentFastMode;
    const nextMode = patch.execution_mode !== undefined ? patch.execution_mode : currentMode;

    cliPrefs = {
      ...cliPrefs,
      [currentCliType]: {
        ...(cliPrefs[currentCliType] ?? {}),
        model: nextModel ?? undefined,
        effort: nextEff ?? undefined,
        fast_mode: nextFast,
        execution_mode: nextMode,
      },
    };
    store.set(K_PREFS, JSON.stringify(cliPrefs));
    if (!activeTask) return;
    const tid = activeTask.task_id;
    tasks = tasks.map((t) => (t.task_id === tid ? { ...t, model: nextModel, effort: nextEff, fast_mode: nextFast, execution_mode: nextMode } : t));
    try {
      const updated = await ipc.updateTaskConfig(tid, { model: nextModel, effort: nextEff, fast_mode: nextFast, execution_mode: nextMode });
      tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
    } catch (err) {
      showError(err, i18n.t.errUpdateConfig);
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
        if (tasks.length) await selectTask(tasks[0].task_id);
        else startDraft(closed?.project_dir ?? '');
      }
      refreshMetrics();
    } catch (err) {
      showError(err, i18n.t.errCloseTask);
    }
  }

  async function sendPayload(rawText: string, attach: string[], targetOverride?: TaskSummary | null) {
    const text = rawText.trim();
    if (sending || (!text && !attach.length)) return;
    clearError();
    let target = targetOverride !== undefined ? targetOverride : activeTask;
    if (target?.status === 'running') return;
    const dir = target ? target.project_dir : draftDir.trim();

    const pendingId = crypto.randomUUID();
    const isActiveTarget = !target || target.task_id === activeTaskId;
    if (isActiveTarget) {
      items = [...items, { id: pendingId, seq: (items.at(-1)?.seq ?? 0) + 1, role: 'user', text, attachments: attach.length ? attach : undefined, created_at: Date.now() }];
    }
    sending = true;
    let created = false;
    try {
      if (!target) {
        const cli = clis.find((c) => c.cli_type === selectedCli && c.available)?.cli_type ?? clis.find((c) => c.available)?.cli_type ?? selectedCli;
        const info = clis.find((c) => c.cli_type === cli);
        const prefs = cliPrefs[cli] ?? {};
        target = await ipc.createTask(dir, cli, undefined, {
          model: prefs.model ?? info?.default_model ?? null,
          effort: prefs.effort ?? info?.default_effort ?? null,
          fast_mode: Boolean(info?.supports_fast && prefs.fast_mode),
          execution_mode: prefs.execution_mode ?? 'default',
        });
        created = true;
        tasks = [target, ...tasks];
        activeTaskId = target.task_id;
        store.set(K_TASK, target.task_id);
        refreshMetrics();
      }
      const saved = await ipc.sendMessage(target.task_id, text, attach);
      if (target.external) {
        const adoptedId = target.task_id;
        tasks = tasks.map((t) => (t.task_id === adoptedId ? { ...t, external: false, updated_at: Date.now() } : t));
      }
      if (ipc.isTauri) {
        if (activeTaskId === target.task_id) {
          items = items.map((m) => (m.id === pendingId ? saved : m));
          totalCount++;
        }
      } else if (activeTaskId === target.task_id) {
        const page = await ipc.getMessages(target.task_id, null, 80);
        items = page.items;
        nextCursor = page.next_cursor;
        totalCount = page.total_count;
      }
    } catch (err) {
      if (isActiveTarget) items = items.filter((m) => m.id !== pendingId);
      if (created && target) {
        tasks = tasks.filter((t) => t.task_id !== target!.task_id);
        if (activeTaskId === target.task_id) activeTaskId = null;
      }
      if (isActiveTarget && !draftText) {
        draftText = text;
        pendingAttachments = attach;
      }
      showError(err, i18n.t.errSend);
    } finally {
      sending = false;
    }
  }

  async function handleSend() {
    if (sending || (!draftText.trim() && !pendingAttachments.length) || activeTask?.status === 'running') return;
    const text = draftText.trim();
    const attach = [...pendingAttachments];
    draftText = '';
    pendingAttachments = [];
    saveCurrentDraft();
    composerRef?.resetHeight();
    await sendPayload(text, attach);
  }

  function handleQueueMessage() {
    if (!activeTaskId || (!draftText.trim() && !pendingAttachments.length)) return;
    const qm: QueuedMessage = {
      id: crypto.randomUUID(),
      text: draftText.trim(),
      attachments: [...pendingAttachments],
    };
    queuedByTask = {
      ...queuedByTask,
      [activeTaskId]: [...(queuedByTask[activeTaskId] ?? []), qm],
    };
    draftText = '';
    pendingAttachments = [];
    saveCurrentDraft();
    composerRef?.resetHeight();
  }

  function handleRemoveQueued(id: string) {
    if (!activeTaskId) return;
    queuedByTask = {
      ...queuedByTask,
      [activeTaskId]: (queuedByTask[activeTaskId] ?? []).filter((m) => m.id !== id),
    };
  }

  function handleEditQueued(id: string) {
    if (!activeTaskId) return;
    const list = queuedByTask[activeTaskId] ?? [];
    const target = list.find((m) => m.id === id);
    if (!target) return;
    queuedByTask = { ...queuedByTask, [activeTaskId]: list.filter((m) => m.id !== id) };
    draftText = target.text;
    pendingAttachments = [...target.attachments];
    composerRef?.focus();
  }

  async function handleSendQueuedNow(id: string) {
    if (!activeTaskId || !activeTask) return;
    const list = queuedByTask[activeTaskId] ?? [];
    const targetMsg = list.find((m) => m.id === id);
    if (!targetMsg) return;
    queuedByTask = { ...queuedByTask, [activeTaskId]: list.filter((m) => m.id !== id) };
    if (activeTask.status === 'running') {
      await handleStop();
      await new Promise((r) => window.setTimeout(r, 120));
    }
    const freshTask = tasks.find((t) => t.task_id === activeTaskId) ?? activeTask;
    await sendPayload(targetMsg.text, targetMsg.attachments, { ...freshTask, status: 'idle' });
  }

  async function drainQueuedForTask(taskId: string) {
    const list = queuedByTask[taskId] ?? [];
    if (!list.length) return;
    const [next, ...rest] = list;
    queuedByTask = { ...queuedByTask, [taskId]: rest };
    const task = tasks.find((t) => t.task_id === taskId);
    if (!task) return;
    await sendPayload(next.text, next.attachments, task);
  }

  function handleQuoteSelection(selected: string) {
    const quoted = selected
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    draftText = draftText.trim() ? `${draftText.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`;
    composerRef?.focus();
  }

  async function handleRetryFrom(errorSeq: number) {
    if (!activeTask || activeTask.status === 'running' || sending) return;
    let lastUser: ChatItem | null = null;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].seq < errorSeq && items[i].role === 'user') {
        lastUser = items[i];
        break;
      }
    }
    if (!lastUser) return;
    await sendPayload(lastUser.text, lastUser.attachments ?? [], activeTask);
  }

  async function handleApproval(approvalId: string, allow: boolean) {
    if (!activeTask) return;
    clearError();
    const idx = items.findIndex((m) => m.approval?.approval_id === approvalId);
    const prev = idx >= 0 ? items[idx].approval?.resolved : undefined;
    if (idx >= 0 && items[idx].approval) items[idx] = { ...items[idx], approval: { ...items[idx].approval!, resolved: allow ? 'allowed' : 'denied' } };
    try {
      await ipc.respondApproval(activeTask.task_id, approvalId, allow);
    } catch (err) {
      if (idx >= 0 && items[idx].approval && prev) items[idx] = { ...items[idx], approval: { ...items[idx].approval!, resolved: prev } };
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

  const openPreview = (url: string) => void ipc.openExternalUrl(url).catch((e) => showError(e, i18n.t.errOpenPreview));
  const openLocal = (path: string) => void ipc.openLocalPath(path).catch((e) => showError(e, i18n.t.errOpenPath));

  async function handleRename(taskId: string, title: string) {
    try {
      const updated = await ipc.renameTask(taskId, title);
      tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
    } catch (err) {
      showError(err, i18n.t.errRename);
    }
  }

  async function saveFiles(files: FileList, fallbackErr: string) {
    try {
      for (const f of Array.from(files)) {
        const saved = await ipc.saveClipboardAttachment(f.name || 'paste.png', new Uint8Array(await f.arrayBuffer()));
        pendingAttachments = [...pendingAttachments, saved];
      }
    } catch (err) {
      showError(err, fallbackErr);
    }
  }

  function onNativeDrop(paths: string[]) {
    if (!paths.length) return;
    if (!/\.[a-zA-Z0-9]{1,8}$/.test(paths[0].split('/').pop() || '') && !activeTask) {
      if (!repos.includes(paths[0])) repos = [paths[0], ...repos];
      return startDraft(paths[0]);
    }
    pendingAttachments = [...pendingAttachments, ...paths];
  }

  function onGlobalKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (lightboxPath) {
        e.preventDefault();
        lightboxPath = null;
      } else if (showAppearance) {
        e.preventDefault();
        showAppearance = false;
      } else if (showPalette) {
        e.preventDefault();
        showPalette = false;
      } else if (messageListRef?.isFindOpen()) {
        e.preventDefault();
        messageListRef.closeFind();
      } else closeMenus();
      return;
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === '.' && !e.shiftKey && activeTask?.status === 'running') {
      e.preventDefault();
      void stopWithHud();
    } else if (k === 'c' && e.shiftKey && activeTask) {
      e.preventDefault();
      void copyLastReply();
    } else if (e.key === '[' && !e.shiftKey) {
      e.preventDefault();
      stepTask(-1);
    } else if (e.key === ']' && !e.shiftKey) {
      e.preventDefault();
      stepTask(1);
    } else if (k === 'f' && !e.shiftKey && activeTask) {
      e.preventDefault();
      messageListRef?.openFind();
    } else if (k === ',' && !e.shiftKey) {
      e.preventDefault();
      showPalette = false;
      showMoreMenu = false;
      showAppearance = !showAppearance;
    } else if (k === 'k' && !e.shiftKey) {
      e.preventDefault();
      showPalette = !showPalette;
      paletteQuery = '';
    } else if (k === '=' || k === '+') {
      e.preventDefault();
      adjustZoom(0.05);
    } else if (k === '-') {
      e.preventDefault();
      adjustZoom(-0.05);
    } else if (k === '0') {
      e.preventDefault();
      setZoomTarget(1, true);
    } else if (k === 'n' && !e.shiftKey) {
      e.preventDefault();
      startDraft('');
    } else if (k === 'b' && !e.shiftKey) {
      e.preventDefault();
      sidebarCollapsed = !sidebarCollapsed;
    } else if (/^[1-9]$/.test(e.key)) {
      const target = sortedTasks[Number(e.key) - 1];
      if (target) {
        e.preventDefault();
        selectTask(target.task_id);
      }
    }
  }
</script>

<div class="stage-root">
  <div class="shell" style={Math.abs(zoomScaleRatio - 1) > 0.0005 ? `transform: scale(${zoomScaleRatio.toFixed(4)});` : ''}>
    <Sidebar
      collapsed={sidebarCollapsed}
      {clis}
      {tasks}
      {activeTaskId}
      {draftDir}
      {selectedCli}
      {unreadTaskIds}
      {showPalette}
      bind:agentFilter
      bind:showAgentFilter
      {showUsage}
      {usage}
      onCollapse={() => (sidebarCollapsed = true)}
      onOpenPalette={() => {
        showPalette = true;
        paletteQuery = '';
      }}
      onOpenSettings={() => {
        showUsage = false;
        showAppearance = true;
      }}
      onToggleUsage={() => {
        showUsage = !showUsage;
        if (showUsage) void refreshUsage(false);
      }}
      onPickFolder={handlePickFolder}
      onStartDraft={startDraft}
      onSelectTask={(id) => selectTask(id)}
      onCloseTask={handleCloseTask}
      onRenameTask={handleRename}
    />

    <main
      class="main-pane"
      ondragenter={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) dragDepth += 1;
      }}
      ondragover={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
      }}
      ondragleave={() => {
        dragDepth = Math.max(0, dragDepth - 1);
      }}
      ondrop={(e) => {
        dragDepth = 0;
        if (e.dataTransfer?.files?.length) {
          e.preventDefault();
          void saveFiles(e.dataTransfer.files, i18n.t.errSaveAttach);
        }
      }}
    >
      <div class="top-fade" aria-hidden="true"></div>

      <header class="main-chrome {sidebarCollapsed ? 'with-lights' : ''}" data-tauri-drag-region>
        <div class="main-chrome-left">
          {#if sidebarCollapsed}
            <div transition:macosPop={{ y: 0, scale: 0.86, duration: 200 }}>
              <GlassSurface as="button" variant="orb" shadow="subtle" class="glass-icon-btn" title={i18n.t.expandSidebar} ariaLabel={i18n.t.expandSidebar} onclick={() => (sidebarCollapsed = false)}>
                <Icon name="sidebar" size={16} />
              </GlassSurface>
            </div>
            {#if activeTask}
              <div class="collapsed-title" transition:macosPop={{ y: -2, scale: 0.96, duration: 180 }}>
                <CliIcon type={currentCliType} size={16} />
                <span class="tab-pill-title"><GlassSwap text={activeTask.title} /></span>
              </div>
            {/if}
          {/if}
        </div>

        <div class="main-chrome-right">
          {#if activeTask?.preview_url}
            <div transition:macosPop={{ y: -3, scale: 0.92, duration: 180 }}>
              <GlassSurface as="button" variant="pill" shadow="subtle" class="glass-top-pill glass-top-preview" title={i18n.t.openPreviewTooltip} onclick={() => activeTask?.preview_url && openPreview(activeTask.preview_url)}>
                <span>{i18n.t.openPreview}</span>
                <Icon name="arrow-up-right" size={12} />
              </GlassSurface>
            </div>
          {/if}

          <div class="more-wrap">
            <GlassSurface
              as="button"
              variant="orb"
              shadow="subtle"
              class="glass-icon-btn {showMoreMenu ? 'is-on' : ''}"
              title={i18n.t.moreActions}
              ariaLabel={i18n.t.moreActions}
              onclick={(e) => {
                e.stopPropagation();
                showMoreMenu = !showMoreMenu;
              }}
            >
              <Icon name="more" size={16} />
            </GlassSurface>

            {#if showMoreMenu}
              <div class="more-menu-wrap" transition:macosPopover={{ origin: 'top right', y: -6, duration: 180 }}>
                <GlassSurface variant="menu" class="more-menu" shadow="float" role="menu" tabindex={-1} onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.key === 'Escape' && (showMoreMenu = false)}>
                  <button class="more-item" disabled={!currentDir} onclick={() => { showMoreMenu = false; if (currentDir) openLocal(currentDir); }}>
                    <span>{i18n.t.openInFinder}</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; handlePickFolder(); }}>
                    <span>{i18n.t.palettePickFolder}</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; showPalette = true; paletteQuery = ''; }}>
                    <span>{i18n.t.commandPalette}</span><span class="mono more-kbd">⌘K</span>
                  </button>
                  {#if activeTask}
                    <button class="more-item" onclick={() => { showMoreMenu = false; messageListRef?.openFind(); }}>
                      <span>{i18n.t.findInChat}</span><span class="mono more-kbd">⌘F</span>
                    </button>
                  {/if}
                  {#if items.length > 0}
                    <button class="more-item" onclick={() => { showMoreMenu = false; void exportConversationMarkdown(); }}>
                      <span>{i18n.t.exportMarkdown}</span>
                    </button>
                  {/if}
                  <div class="menu-sep"></div>
                  <button class="more-item" onclick={() => { showMoreMenu = false; adjustZoom(0.05); }}>
                    <span>{i18n.t.zoomIn}</span><span class="mono more-kbd">⌘+</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; adjustZoom(-0.05); }}>
                    <span>{i18n.t.zoomOut}</span><span class="mono more-kbd">⌘-</span>
                  </button>
                  <div class="menu-sep"></div>
                  <button class="more-item" onclick={() => { showMoreMenu = false; i18n.toggle(); }}>
                    <span>{i18n.t.switchLangLabel}</span><span class="mono more-kbd">{i18n.locale === 'en' ? '中文' : 'EN'}</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; showAppearance = true; }}>
                    <span>{i18n.t.appearanceTitle}</span><span class="mono more-kbd">⌘,</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; toggleTheme(); }}>
                    <span>{theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight}</span>
                  </button>
                  <div class="menu-sep"></div>
                  <div class="menu-foot mono">
                    <span>{Math.round(metrics.total_mb)} MB</span>
                    <span>{displayHz}Hz</span>
                  </div>
                </GlassSurface>
              </div>
            {/if}
          </div>
        </div>
      </header>

      {#if errorNotice}
        <div class="error-strip" role="alert" transition:macosPop={{ y: -6, scale: 0.96, duration: 200 }}>
          <span>{errorNotice}</span>
          <button class="error-close" onclick={clearError} aria-label={i18n.t.closeError}><Icon name="close" size={14} /></button>
        </div>
      {/if}

      {#snippet projectPicker()}
        <label class="draft-project" title={draftDir || i18n.t.selectFolder}>
          {#if !draftDir}<Icon name="folder" size={14} />{/if}
          <span>{draftDir ? folderName(draftDir) : i18n.t.selectFolder}</span>
          {#if !draftDir}<Icon name="chevron-down" size={12} />{/if}
          <select
            aria-label={i18n.t.switchProjectFolder}
            value={draftDir}
            onchange={(event) => {
              const select = event.currentTarget;
              const dir = select.value;
              if (dir === 'browse') {
                select.value = draftDir;
                void handlePickFolder();
              } else {
                startDraft(dir);
              }
            }}
          >
            <option value="">{i18n.t.noProject}</option>
            {#each draftProjects as dir (dir)}
              <option value={dir}>{shortPath(dir)}</option>
            {/each}
            <option value="browse">{i18n.t.palettePickFolder}</option>
          </select>
        </label>
      {/snippet}

      <div class="canvas-body" class:draft-stage={!activeTask}>
        {#if activeTask}
          {#key activeTask.task_id}
            <div class="canvas-layer" in:macosCanvasReveal={{ duration: 190 }}>
              <VirtualMessageList
                bind:this={messageListRef}
                {items}
                taskId={activeTask.task_id}
                hasOlder={nextCursor !== null}
                taskTitle={activeTask.title}
                projectDir={activeTask.project_dir}
                isRunning={sending || activeTask.status === 'running'}
                onLoadOlder={loadOlder}
                onApprove={handleApproval}
                onOpenPreview={openPreview}
                onOpenLocalPath={openLocal}
                onPreviewImage={(p) => (lightboxPath = p)}
                onQuickPrompt={(p) => { draftText = p; composerRef?.focus(); }}
                onQuoteSelection={handleQuoteSelection}
                onRetryFrom={handleRetryFrom}
              />
            </div>
          {/key}
          <div class="bottom-fade" aria-hidden="true"></div>
        {:else}
          <h1 class="draft-title">
            {#if draftDir}
              {i18n.t.draftProjectLead}{@render projectPicker()}{i18n.t.draftProjectEnd}
            {:else}
              {i18n.t.draftHeadline}
            {/if}
          </h1>
        {/if}
        <Composer
          bind:this={composerRef}
          bind:draftText
          bind:pendingAttachments
          bind:showCliMenu
          {activeTask}
          projectDir={currentDir}
          {currentCliType}
          {activeCliInfo}
          {visibleClis}
          {currentModelId}
          {currentModelLabel}
          {activeModelEfforts}
          {currentEffort}
          {currentFastMode}
          {currentMode}
          {sending}
          {slashCommands}
          {localSkills}
          queuedMessages={activeQueue}
          {promptHistory}
          onSend={handleSend}
          onQueueMessage={handleQueueMessage}
          onSendQueuedNow={handleSendQueuedNow}
          onEditQueued={handleEditQueued}
          onRemoveQueued={handleRemoveQueued}
          onStop={handleStop}
          onApplyConfig={applyConfig}
          onSelectCli={(cli) => {
            selectedCli = cli;
            if (activeTask && activeTask.cli_type !== cli) startDraft(activeTask.project_dir, cli);
          }}
          onAttachFiles={(files) => saveFiles(files, i18n.t.errSaveAttach)}
          onPasteFiles={(files) => saveFiles(files, i18n.t.errPasteAttach)}
          onPreviewImage={(p) => (lightboxPath = p)}
          onCycleMode={cycleExecutionMode}
          isDragOver={dragDepth > 0}
        />

        {#if !activeTask}
          <div class="draft-actions">
            {#if !draftDir}{@render projectPicker()}{/if}
            <div class="draft-prompts" class:has-text={Boolean(draftText.trim())}>
              {#each (draftDir ? i18n.t.draftChips : i18n.t.generalChips) as chip}
                <button class="draft-chip" onclick={() => { draftText = chip.prompt; composerRef?.focus(); }}>
                  {chip.label}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    </main>
  </div>

  {#if hudText}
    <div class="zoom-hud-wrap" transition:macosPop={{ y: 8, scale: 0.9, duration: 180 }}>
      <GlassSurface variant="menu" shadow="float" class="zoom-hud mono">{hudText}</GlassSurface>
    </div>
  {/if}

  {#if showPalette}
    <CommandPalette items={paletteItems} bind:query={paletteQuery} onClose={() => (showPalette = false)} />
  {/if}

  {#if showUsage && !sidebarCollapsed}
    <UsagePopover
      {usage}
      loading={usageLoading}
      onRefresh={() => void refreshUsage(true)}
      onClose={() => (showUsage = false)}
    />
  {/if}

  {#if showAppearance}
    <AppearanceModal
      value={appearance}
      resolvedTheme={theme}
      onChange={applyAppearance}
      onClose={() => (showAppearance = false)}
    />
  {/if}

  {#if lightboxPath}
    <ImageLightbox
      path={lightboxPath}
      onClose={() => (lightboxPath = null)}
      onOpenLocalPath={openLocal}
    />
  {/if}
</div>

<style>
  .stage-root { position: relative; height: 100%; width: 100%; overflow: hidden; background: var(--bg-canvas); }
  .shell { display: flex; height: 100%; width: 100%; background: var(--bg-canvas); transform-origin: center center; }
  .main-pane { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg-canvas); }
  .top-fade, .bottom-fade { position: absolute; left: 0; right: 0; pointer-events: none; z-index: var(--z-fade); }
  .top-fade { top: 0; height: 44px; background: var(--canvas-fade-top); }
  .bottom-fade { bottom: 0; height: 84px; background: var(--canvas-fade-bottom); }
  .main-chrome { position: absolute; top: 0; left: 0; right: 0; height: var(--chrome-height); padding: 0 16px 0 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; z-index: var(--z-chrome); user-select: none; transition: padding-left 340ms var(--ease-spring-smooth); }
  .main-chrome.with-lights { padding-left: 86px; }
  .main-chrome-left { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
  .main-chrome-right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .collapsed-title { display: inline-flex; align-items: center; gap: 7px; color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; min-width: 0; max-width: min(380px, 100%); padding-left: 4px; }
  .tab-pill-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 5px 10px 4px; font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; color: var(--text-faint); white-space: nowrap; }
  .main-chrome :global(.glass-icon-btn) { width: 30px; height: 30px; border-radius: 50%; color: var(--text-secondary); }
  .main-chrome :global(.glass-icon-btn:hover), .main-chrome :global(.glass-icon-btn.is-on) { color: var(--text-primary); }
  .main-chrome :global(.glass-top-pill) { height: 28px; padding: 0 12px; border-radius: 999px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); gap: 5px; }
  .main-chrome :global(.glass-top-pill:hover) { color: var(--text-primary); }
  .main-chrome :global(.glass-top-preview) { color: var(--green); }
  .more-wrap { position: relative; }
  .more-menu-wrap { position: absolute; right: 0; top: 38px; z-index: var(--z-popover); }
  .more-menu-wrap :global(.more-menu) { min-width: 216px; padding: 4px; border-radius: var(--radius-lg); display: flex; flex-direction: column; gap: 1px; }
  .menu-sep { height: 1px; background: var(--border); margin: 4px 6px; }
  .more-item { width: 100%; padding: 6px 10px; border-radius: var(--radius-md); display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-primary); text-align: left; }
  .more-item:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .more-kbd { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); }
  .error-strip { position: absolute; top: 52px; left: 50%; transform: translateX(-50%); width: min(680px, calc(100% - 48px)); padding: 9px 14px; border-radius: var(--radius-lg); background: var(--bg-error-solid); border: 1px solid var(--red-border); box-shadow: var(--shadow-popover); color: var(--red); font-size: var(--fs-ui); line-height: var(--lh-ui); display: flex; align-items: center; justify-content: space-between; gap: 10px; z-index: var(--z-floating); }
  .error-close { color: var(--red); width: 22px; height: 22px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; }
  .error-close:hover { background: var(--bg-error); }
  .canvas-body, .canvas-layer { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }
  .draft-stage { align-items: center; justify-content: safe center; gap: 16px; padding: var(--chrome-height) 28px; overflow-y: auto; }
  .draft-title { max-width: 100%; margin: 0; text-align: center; font-size: var(--fs-h1); line-height: var(--lh-h1); font-weight: 500; letter-spacing: -0.022em; color: var(--text-primary); }
  .draft-project { position: relative; display: inline-flex; align-items: center; gap: 5px; max-width: 100%; border-radius: var(--radius-md); cursor: pointer; }
  .draft-project span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .draft-title .draft-project { display: inline-block; vertical-align: bottom; text-decoration: underline dotted var(--text-faint); text-underline-offset: 4px; overflow-wrap: anywhere; }
  .draft-title .draft-project span { white-space: normal; }
  .draft-project select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
  .draft-project:hover { color: var(--text-primary); }
  .draft-project:focus-within { outline: 2px solid var(--border-focus); outline-offset: 2px; }
  .draft-actions, .draft-prompts { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; }
  .draft-actions { max-width: var(--stream-max-width); color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .draft-actions .draft-project, .draft-chip { padding: 5px 11px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg-surface); }
  .draft-actions .draft-project:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); color: var(--text-primary); }
  .draft-chip { color: var(--text-secondary); }
  .draft-chip:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); color: var(--text-primary); }
  .draft-prompts.has-text { visibility: hidden; }
  .zoom-hud-wrap { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: var(--z-hud); pointer-events: none; }
  .zoom-hud-wrap :global(.zoom-hud) { padding: 6px 14px; border-radius: 999px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-primary); }
  @media (prefers-reduced-motion: reduce) {
    .main-chrome { transition: none; }
  }
</style>
