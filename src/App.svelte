<script lang="ts">
  // AirCursor — Restrained macOS Tahoe Liquid Glass × 120Hz ProMotion Multi-CLI Console.
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import { i18n } from './lib/i18n.svelte';
  import { cliShort, copyClipboard, folderName, shortPath, sortByUrgency, store } from './lib/helpers';
  import CliIcon from './lib/CliIcon.svelte';
  import Icon, { type IconName } from './lib/Icon.svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Composer, { type SlashCmd } from './lib/Composer.svelte';
  import CommandPalette, { type PaletteItem } from './lib/CommandPalette.svelte';
  import AppearanceModal, { type AppearanceState, type SettingsTab } from './lib/AppearanceModal.svelte';
  import InspectorDrawer, { type InspectorTab } from './lib/InspectorDrawer.svelte';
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
    withThemeTransition,
  } from './lib/motion';
  import type {
    AutomationJob,
    ChatItem,
    CliInfo,
    CliType,
    CustomizationItem,
    ExecutionMode,
    GitRepoStatus,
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
  const K_PINNED = 'aircursor-pinned-v1';
  const K_ARCHIVED = 'aircursor-archived-v1';

  interface CliPrefs {
    model?: string;
    effort?: string;
    fast_mode?: boolean;
    execution_mode?: ExecutionMode;
  }

  function loadIdMap(key: string): Record<string, boolean> {
    try {
      const raw = store.get(key);
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch {
      // ignore corrupt map cache
    }
    return {};
  }

  const DEF_APP: AppearanceState = { mode: 'system', preset: 'cursor', accent: 'default', contrast: 'default', width: 'standard', notifications: true };

  function loadInitialAppearance(): AppearanceState {
    try {
      const saved = store.get(K_APPEARANCE);
      if (saved) {
        const p = JSON.parse(saved) as Partial<AppearanceState>;
        return {
          mode: p.mode === 'light' || p.mode === 'dark' || p.mode === 'system' ? p.mode : 'system',
          preset: p.preset === 'cursor' || p.preset === 'codex' || p.preset === 'antigravity' ? p.preset : 'cursor',
          accent: p.accent === 'orange' || p.accent === 'graphite' || p.accent === 'emerald' || p.accent === 'indigo' ? p.accent : 'default',
          contrast: p.contrast === 'strong' ? 'strong' : 'default',
          width: p.width === 'compact' || p.width === 'wide' ? p.width : 'standard',
          notifications: p.notifications !== false,
        };
      }
      const legacy = store.get(K_THEME);
      if (legacy === 'light' || legacy === 'dark') return { ...DEF_APP, mode: legacy };
    } catch {
      // ignore corrupt appearance cache
    }
    return { ...DEF_APP };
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
  let settingsTab = $state<SettingsTab>('appearance');
  let showInspector = $state(false);
  let inspectorTab = $state<InspectorTab>('changes');
  let gitStatus = $state<GitRepoStatus | null>(null);
  let gitLoading = $state(false);
  let customizations = $state<CustomizationItem[]>([]);
  let automations = $state<AutomationJob[]>([]);
  let pinnedIds = $state<Record<string, boolean>>(loadIdMap(K_PINNED));
  let archivedIds = $state<Record<string, boolean>>(loadIdMap(K_ARCHIVED));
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
  let unlistenAutomation: (() => void) | null = null;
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
    const sc = (cmd: string, label: string, desc: string, icon: IconName, fn: () => void, hasSubmenu = false): SlashCmd => ({
      cmd,
      label,
      desc,
      icon,
      hasSubmenu,
      run: () => {
        draftText = '';
        fn();
      },
    });
    const all: SlashCmd[] = [
      ...(activeTask ? [sc('/archive', i18n.t.archiveTask, i18n.t.slashArchiveDesc, 'archive', () => toggleArchive(activeTask.task_id))] : []),
      ...(activeTask ? [sc('/fork /branch', i18n.t.cmdBranch, i18n.t.slashFork, 'fork', () => void handleForkTask(activeTask.task_id), true)] : []),
      sc('/review /inspect', i18n.t.cmdReview, i18n.t.slashInspect, 'git-branch', () => toggleInspector('changes'), true),
      ...(activeCliInfo?.supports_fast ? [sc('/fast', i18n.t.popFast, i18n.t.slashFastDesc, 'bolt', () => void applyConfig({ fast_mode: !currentFastMode }))] : []),
      sc('/plan', i18n.t.modePlan, i18n.t.modePlanDesc, 'file', () => void setModeWithHud('plan')),
      sc('/auto', i18n.t.modeAuto, i18n.t.modeAutoDesc, 'sparkles', () => void setModeWithHud('auto')),
      sc('/init', i18n.t.cmdInit, i18n.t.slashInitDesc, 'compose', () => {
        draftText = 'Create or update AGENTS.md with concise architecture, commands, and engineering conventions for this repository.';
        composerRef?.focus();
      }),
      sc('/mcp /customizations', i18n.t.cmdMcp, i18n.t.slashCustomizations, 'code', () => openSettings('customizations'), true),
      sc('/model', i18n.t.popModel, i18n.t.switchEngine, 'settings', () => composerRef?.openModelMenu(), true),
      sc('/schedule /automations', i18n.t.cmdSchedule, i18n.t.slashAutomations, 'clock', () => openSettings('automations'), true),
      ...(activeTask ? [sc('/find', i18n.t.cmdFind, i18n.t.findPlaceholder, 'search', () => messageListRef?.openFind())] : []),
      ...(items.length ? [sc('/export', i18n.t.cmdExport, i18n.t.slashExport, 'copy', () => void exportConversationMarkdown())] : []),
      sc('/usage', i18n.t.usageLabel, i18n.t.usageTitle, 'bar-chart', () => { showUsage = true; void refreshUsage(false); }, true),
      sc('/appearance /theme', i18n.t.settingsTabAppearance, i18n.t.slashAppearance, theme === 'light' ? 'moon' : 'sun', () => openSettings('appearance'), true),
      sc('/new', i18n.t.newTask, i18n.t.slashNew, 'plus', () => startDraft(currentDir)),
      ...(activeTask?.status === 'running' ? [sc('/stop', i18n.t.stopTitle, i18n.t.slashStop, 'stop', () => void stopWithHud())] : []),
    ];
    return all.filter((c) => c.cmd.includes(q) || c.label.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q));
  });

  const paletteItems = $derived.by((): PaletteItem[] => {
    const q = paletteQuery.trim().toLowerCase();
    const act = (id: string, label: string, run: () => void, meta?: string): PaletteItem => ({
      id,
      group: i18n.t.paletteGroupActions,
      label,
      meta,
      run,
    });
    const list: PaletteItem[] = [
      act('act-new', i18n.t.newTask, () => startDraft(''), '⌘N'),
      act('act-insp', i18n.t.inspChanges, () => toggleInspector(), '⌘I'),
      ...(activeTask ? [act('act-fork', i18n.t.forkTask, () => void handleForkTask(activeTask.task_id))] : []),
      ...(activeTask ? [act('act-find', i18n.t.findPlaceholder, () => messageListRef?.openFind(), '⌘F')] : []),
      ...(items.some((m) => m.role === 'assistant' && m.text.trim()) ? [act('act-copy', i18n.t.copyLastReply, () => void copyLastReply(), '⌘⇧C')] : []),
      ...(items.length > 0 ? [act('act-export', i18n.t.exportMarkdown, () => void exportConversationMarkdown())] : []),
      act('act-cust', i18n.t.settingsTabCustomizations, () => openSettings('customizations')),
      act('act-auto', i18n.t.settingsTabAutomations, () => openSettings('automations')),
      act('act-usage', i18n.t.usageTitle, () => { showUsage = true; void refreshUsage(false); }),
      act('act-appearance', i18n.t.settingsLabel, () => openSettings('appearance'), '⌘,'),
      act('act-folder', i18n.t.palettePickFolder, handlePickFolder),
      act('act-theme', theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight, toggleTheme),
      act('act-lang', i18n.t.paletteSwitchLang, () => i18n.toggle(), i18n.locale === 'en' ? 'EN / 中' : '中 / EN'),
      act('act-zi', i18n.t.zoomCurrent(Math.round(uiZoom * 100)), () => adjustZoom(0.05), '⌘+'),
      act('act-zo', i18n.t.zoomOut, () => adjustZoom(-0.05), '⌘-'),
      ...tasks.map((t) => ({ id: `t-${t.task_id}`, group: i18n.t.sectionConversations, label: t.title, meta: `${cliShort(t.cli_type)} · ${t.project_dir ? folderName(t.project_dir) : i18n.t.noProject}`, run: () => selectTask(t.task_id) })),
      ...repos.map((r) => ({ id: `r-${r}`, group: i18n.t.sectionProjects, label: folderName(r), meta: shortPath(r), run: () => startDraft(r) })),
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
    root.style.setProperty(
      '--stream-max-width',
      appearance.width === 'compact' ? '660px' : appearance.width === 'wide' ? '880px' : '736px'
    );
    void ipc.setWindowTheme(theme);
    store.set(K_THEME, theme);
    store.set(K_APPEARANCE, JSON.stringify(appearance));
  });
  $effect(() => store.set(K_SIDEBAR, sidebarCollapsed ? '1' : '0'));
  $effect(() => store.set(K_CLI, selectedCli));
  $effect(() => store.set(K_PINNED, JSON.stringify(pinnedIds)));
  $effect(() => store.set(K_ARCHIVED, JSON.stringify(archivedIds)));
  $effect(() => {
    const dir = currentDir;
    void ipc.listLocalSkills(dir).then((skills) => (localSkills = skills)).catch(() => {});
    void ipc.listCustomizations(dir).then((list) => (customizations = list)).catch(() => {});
    void refreshGit(dir);
  });
  $effect(() => {
    const n = tasks.filter((t) => t.status === 'waiting_approval').length;
    document.title = n > 0 ? i18n.t.pendingTitle(n) : 'AirCursor';
  });

  function showError(err: unknown, fallback = i18n.t.errDefault) {
    errorNotice = (typeof err === 'string' ? err : err instanceof Error ? err.message : fallback) || fallback;
    if (errorTimer !== null) clearTimeout(errorTimer);
    errorTimer = setTimeout(() => (errorNotice = null), 6500);
  }

  function clearError() {
    errorNotice = null;
    if (errorTimer !== null) clearTimeout(errorTimer);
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
    if (zoomHudTimer !== null) clearTimeout(zoomHudTimer);
    zoomHudTimer = setTimeout(() => (hudText = null), ms);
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

  const runSafe = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      showError(err);
    }
  };

  async function copyLastReply() {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].role === 'assistant' && items[i].text.trim()) {
        if (await copyClipboard(items[i].text)) showHud(i18n.t.copied);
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
    if (await copyClipboard(parts.join('\n\n'))) showHud(i18n.t.hudExported);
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

  async function refreshGit(dir = currentDir) {
    const clean = dir.trim();
    if (!clean) {
      gitStatus = null;
      return;
    }
    gitLoading = true;
    try {
      const next = await ipc.getGitStatus(clean);
      if (currentDir.trim() === clean) gitStatus = next;
    } catch {
      if (currentDir.trim() === clean) gitStatus = null;
    } finally {
      gitLoading = false;
    }
  }

  async function refreshAutomations() {
    try {
      automations = await ipc.listAutomations();
    } catch {
      // keep previous snapshot
    }
  }

  function openSettings(tab: SettingsTab = 'appearance') {
    showUsage = false;
    showMoreMenu = false;
    showPalette = false;
    settingsTab = tab;
    showAppearance = true;
    if (tab === 'automations') void refreshAutomations();
  }

  function toggleInspector(nextTab?: InspectorTab) {
    if (nextTab) {
      inspectorTab = nextTab;
      showInspector = true;
    } else {
      showInspector = !showInspector;
    }
    if (showInspector) void refreshGit();
  }

  function toggleMap(map: Record<string, boolean>, id: string): Record<string, boolean> {
    const next = { ...map };
    if (next[id]) delete next[id];
    else next[id] = true;
    return next;
  }

  function togglePin(taskId: string) {
    pinnedIds = toggleMap(pinnedIds, taskId);
  }

  function toggleArchive(taskId: string) {
    const next = toggleMap(archivedIds, taskId);
    if (next[taskId] && pinnedIds[taskId]) pinnedIds = toggleMap(pinnedIds, taskId);
    archivedIds = next;
  }

  async function handleForkTask(taskId: string) {
    const src = tasks.find((t) => t.task_id === taskId);
    if (!src) return;
    clearError();
    try {
      const forked = await ipc.createTask(src.project_dir, src.cli_type, `Fork · ${src.title}`, {
        model: src.model ?? null,
        effort: src.effort ?? null,
        fast_mode: src.fast_mode,
        execution_mode: src.execution_mode ?? 'default',
      });
      tasks = [forked, ...tasks];
      await selectTask(forked.task_id);
      const seed = src.last_summary?.trim();
      if (seed) draftText = `> ${seed}\n\n`;
      composerRef?.focus();
    } catch (err) {
      showError(err);
    }
  }

  const handleSaveAutomation = (job: AutomationJob) => runSafe(async () => { await ipc.saveAutomation(job); await refreshAutomations(); });
  const handleDeleteAutomation = (id: string) => runSafe(async () => { await ipc.deleteAutomation(id); automations = automations.filter((a) => a.id !== id); });
  const handleRunAutomation = (id: string) =>
    runSafe(async () => {
      const task = await ipc.runAutomationNow(id);
      tasks = [task, ...tasks.filter((t) => t.task_id !== task.task_id)];
      showAppearance = false;
      await selectTask(task.task_id);
      void refreshAutomations();
    });

  function maybeNotify(taskId: string, body: string) {
    if (appearance.notifications === false) return;
    if (taskId === activeTaskId && !document.hidden) return;
    const title = tasks.find((t) => t.task_id === taskId)?.title || 'AirCursor';
    void ipc.sendDesktopNotification(title, body);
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

    void ipc.getDisplayRefreshRate().then((hz) => (displayHz = hz));
    void refreshUsage(false);
    void refreshAutomations();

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
      unlistenAutomation = await ipc.onAutomationRan((task) => {
        tasks = [task, ...tasks.filter((t) => t.task_id !== task.task_id)];
        void refreshAutomations();
        maybeNotify(task.task_id, task.title);
      });
    } catch (err) {
      showError(err);
    }

    window.addEventListener('keydown', onGlobalKey);
    window.addEventListener('click', closeMenus);
    window.addEventListener('wheel', onPinchWheel, { passive: false });
    metricsTimer = setInterval(refreshMetrics, 5000);
  });

  onDestroy(() => {
    unlistenEvents?.();
    unlistenDrop?.();
    unlistenAutomation?.();
    streamSmoother.destroy();
    zoomSpring.cancel();
    colorSchemeMedia?.removeEventListener('change', onColorSchemeChange);
    window.removeEventListener('keydown', onGlobalKey);
    window.removeEventListener('click', closeMenus);
    window.removeEventListener('wheel', onPinchWheel);
    if (rafHandle !== null) cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) clearInterval(metricsTimer);
    if (errorTimer !== null) clearTimeout(errorTimer);
    if (zoomHudTimer !== null) clearTimeout(zoomHudTimer);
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
      showError(err);
    }
  }

  async function loadOlder() {
    if (!activeTaskId || nextCursor === null) return;
    await runSafe(async () => {
      const page = await ipc.getMessages(activeTaskId!, nextCursor, 80);
      items = [...page.items, ...items];
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    });
  }

  function enqueueBatch(batch: TaskEventEnvelope[]) {
    queuedEvents.push(...batch);
    if (rafHandle === null) {
      rafHandle = requestAnimationFrame(() => {
        rafHandle = null;
        const snap = queuedEvents;
        queuedEvents = [];
        for (const ev of snap) handleEvent(ev);
      });
    }
  }

  const patchTask = (id: string, patch: Partial<TaskSummary>) => {
    tasks = tasks.map((t) => (t.task_id === id ? { ...t, ...patch } : t));
  };

  function handleEvent(ev: TaskEventEnvelope) {
    const { task_id, payload } = ev;
    if (payload.kind === 'task_title_changed') {
      patchTask(task_id, { title: payload.title, updated_at: ev.timestamp });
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
      if (payload.kind === 'turn_completed') {
        unreadTaskIds = { ...unreadTaskIds, [task_id]: true };
        maybeNotify(task_id, payload.summary.plain_summary || i18n.t.workingHint);
      } else if (payload.kind === 'approval_required') {
        maybeNotify(task_id, payload.approval.reason || payload.approval.command || i18n.t.approvalBadge);
      }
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
      if (idx >= 0) items[idx] = { ...items[idx], steps: payload.steps };
    } else if (payload.kind === 'approval_required') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], approval: payload.approval };
      patchTask(task_id, { status: 'waiting_approval' });
      maybeNotify(task_id, payload.approval.reason || payload.approval.command || i18n.t.approvalBadge);
    } else if (payload.kind === 'turn_completed') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], turn_summary: payload.summary };
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, last_summary: payload.summary.plain_summary, preview_url: payload.summary.preview_url ?? t.preview_url } : t));
      maybeNotify(task_id, payload.summary.plain_summary || i18n.t.workingHint);
      void refreshGit();
    } else if (payload.kind === 'error') {
      totalCount++;
      items = [...items, { id: payload.message_id, seq: ev.seq, role: 'system', text: `${i18n.t.errExecPrefix}${payload.error}`, created_at: ev.timestamp }];
    }
  }

  async function handlePickFolder() {
    clearError();
    await runSafe(async () => {
      const dir = await ipc.pickDirectory();
      if (dir) {
        if (!repos.includes(dir)) repos = [dir, ...repos];
        startDraft(dir);
      }
    });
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
      [currentCliType]: { ...(cliPrefs[currentCliType] ?? {}), model: nextModel ?? undefined, effort: nextEff ?? undefined, fast_mode: nextFast, execution_mode: nextMode },
    };
    store.set(K_PREFS, JSON.stringify(cliPrefs));
    if (!activeTask) return;
    const tid = activeTask.task_id;
    const cfg = { model: nextModel, effort: nextEff, fast_mode: nextFast, execution_mode: nextMode };
    patchTask(tid, cfg);
    await runSafe(async () => {
      const updated = await ipc.updateTaskConfig(tid, cfg);
      patchTask(updated.task_id, updated);
    });
  }

  async function handleCloseTask(e: MouseEvent, taskId: string) {
    e.stopPropagation();
    streamSmoother.clear(taskId);
    clearError();
    await runSafe(async () => {
      await ipc.closeTask(taskId);
      const closed = tasks.find((t) => t.task_id === taskId);
      tasks = tasks.filter((t) => t.task_id !== taskId);
      if (activeTaskId === taskId) {
        if (tasks.length) await selectTask(tasks[0].task_id);
        else startDraft(closed?.project_dir ?? '');
      }
      refreshMetrics();
    });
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
      if (target.external) patchTask(target.task_id, { external: false, updated_at: Date.now() });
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
      showError(err);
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

  const setQueue = (id: string, list: QueuedMessage[]) => {
    queuedByTask = { ...queuedByTask, [id]: list };
  };

  function handleQueueMessage() {
    if (!activeTaskId || (!draftText.trim() && !pendingAttachments.length)) return;
    setQueue(activeTaskId, [...(queuedByTask[activeTaskId] ?? []), { id: crypto.randomUUID(), text: draftText.trim(), attachments: [...pendingAttachments] }]);
    draftText = '';
    pendingAttachments = [];
    saveCurrentDraft();
    composerRef?.resetHeight();
  }

  function handleRemoveQueued(id: string) {
    if (activeTaskId) setQueue(activeTaskId, (queuedByTask[activeTaskId] ?? []).filter((m) => m.id !== id));
  }

  function handleEditQueued(id: string) {
    if (!activeTaskId) return;
    const list = queuedByTask[activeTaskId] ?? [];
    const target = list.find((m) => m.id === id);
    if (!target) return;
    setQueue(activeTaskId, list.filter((m) => m.id !== id));
    draftText = target.text;
    pendingAttachments = [...target.attachments];
    composerRef?.focus();
  }

  async function handleSendQueuedNow(id: string) {
    if (!activeTaskId || !activeTask) return;
    const list = queuedByTask[activeTaskId] ?? [];
    const targetMsg = list.find((m) => m.id === id);
    if (!targetMsg) return;
    setQueue(activeTaskId, list.filter((m) => m.id !== id));
    if (activeTask.status === 'running') {
      await handleStop();
      await new Promise((r) => setTimeout(r, 120));
    }
    const freshTask = tasks.find((t) => t.task_id === activeTaskId) ?? activeTask;
    await sendPayload(targetMsg.text, targetMsg.attachments, { ...freshTask, status: 'idle' });
  }

  async function drainQueuedForTask(taskId: string) {
    const list = queuedByTask[taskId] ?? [];
    if (!list.length) return;
    const [next, ...rest] = list;
    setQueue(taskId, rest);
    const task = tasks.find((t) => t.task_id === taskId);
    if (task) await sendPayload(next.text, next.attachments, task);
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
      showError(err);
    }
  }

  async function handleStop() {
    if (!activeTask) return;
    streamSmoother.flush(activeTask.task_id);
    await runSafe(() => ipc.stopTask(activeTask!.task_id));
  }

  const openPreview = (url: string) => void ipc.openExternalUrl(url).catch((e) => showError(e));
  const openLocal = (path: string) => void ipc.openLocalPath(path).catch((e) => showError(e));
  const handleRename = (taskId: string, title: string) => runSafe(async () => { const u = await ipc.renameTask(taskId, title); patchTask(u.task_id, u); });
  const saveFiles = (files: FileList) =>
    runSafe(async () => {
      for (const f of Array.from(files)) {
        const saved = await ipc.saveClipboardAttachment(f.name || 'paste.png', new Uint8Array(await f.arrayBuffer()));
        pendingAttachments = [...pendingAttachments, saved];
      }
    });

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
    const run = (fn: () => void) => { e.preventDefault(); fn(); };
    if (k === '.' && !e.shiftKey && activeTask?.status === 'running') run(() => void stopWithHud());
    else if (k === 'c' && e.shiftKey && activeTask) run(() => void copyLastReply());
    else if (e.key === '[' && !e.shiftKey) run(() => stepTask(-1));
    else if (e.key === ']' && !e.shiftKey) run(() => stepTask(1));
    else if (k === 'f' && !e.shiftKey && activeTask) run(() => messageListRef?.openFind());
    else if (k === ',' && !e.shiftKey) run(() => (showAppearance ? (showAppearance = false) : openSettings('appearance')));
    else if (k === 'i' && !e.shiftKey) run(() => toggleInspector());
    else if (k === 'k' && !e.shiftKey) run(() => { showPalette = !showPalette; paletteQuery = ''; });
    else if (k === '=' || k === '+') run(() => adjustZoom(0.05));
    else if (k === '-') run(() => adjustZoom(-0.05));
    else if (k === '0') run(() => setZoomTarget(1, true));
    else if (k === 'n' && !e.shiftKey) run(() => startDraft(''));
    else if (k === 'b' && !e.shiftKey) run(() => (sidebarCollapsed = !sidebarCollapsed));
    else if (/^[1-9]$/.test(e.key)) {
      const target = sortedTasks[Number(e.key) - 1];
      if (target) run(() => selectTask(target.task_id));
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
      {agentFilter}
      {showAgentFilter}
      onAgentFilter={(v) => (agentFilter = v)}
      onShowAgentFilter={(v) => (showAgentFilter = v)}
      {showUsage}
      {usage}
      {pinnedIds}
      {archivedIds}
      onCollapse={() => (sidebarCollapsed = true)}
      onOpenPalette={() => {
        showPalette = true;
        paletteQuery = '';
      }}
      onOpenSettings={() => openSettings('appearance')}
      onToggleUsage={() => {
        showUsage = !showUsage;
        if (showUsage) void refreshUsage(false);
      }}
      onPickFolder={handlePickFolder}
      onStartDraft={startDraft}
      onSelectTask={selectTask}
      onCloseTask={handleCloseTask}
      onRenameTask={handleRename}
      onTogglePin={togglePin}
      onToggleArchive={toggleArchive}
      onForkTask={handleForkTask}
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
          void saveFiles(e.dataTransfer.files);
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

          {#if gitStatus?.is_repo && gitStatus.branch}
            <GlassSurface
              as="button"
              variant="pill"
              shadow="subtle"
              class="glass-top-pill git-pill {showInspector && inspectorTab === 'changes' ? 'is-on' : ''}"
              title={i18n.t.inspToggle}
              onclick={() => toggleInspector('changes')}
            >
              <Icon name="git-branch" size={12} />
              <span class="git-pill-branch mono">{gitStatus.branch}</span>
              <span class="git-pill-count mono">{gitStatus.files.length || ''}</span>
            </GlassSurface>
          {/if}

          <GlassSurface
            as="button"
            variant="orb"
            shadow="subtle"
            class="glass-icon-btn {showInspector ? 'is-on' : ''}"
            title={i18n.t.inspToggle}
            ariaLabel={i18n.t.inspToggle}
            onclick={() => toggleInspector()}
          >
            <Icon name="panel-right" size={16} />
          </GlassSurface>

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
              {@const moreRows = [
                { label: i18n.t.openInFinder, disabled: !currentDir, run: () => currentDir && openLocal(currentDir) },
                { label: i18n.t.palettePickFolder, run: handlePickFolder },
                { label: i18n.t.commandPalette, kbd: '⌘K', run: () => { showPalette = true; paletteQuery = ''; } },
                { label: i18n.t.inspChanges, kbd: '⌘I', run: () => toggleInspector() },
                { label: i18n.t.settingsTabCustomizations, run: () => openSettings('customizations') },
                { label: i18n.t.settingsTabAutomations, run: () => openSettings('automations') },
                ...(activeTask ? [{ label: i18n.t.findPlaceholder, kbd: '⌘F', run: () => messageListRef?.openFind() }] : []),
                ...(items.length > 0 ? [{ label: i18n.t.exportMarkdown, run: () => void exportConversationMarkdown() }] : []),
                { sep: true },
                { label: i18n.t.zoomIn, kbd: '⌘+', run: () => adjustZoom(0.05) },
                { label: i18n.t.zoomOut, kbd: '⌘-', run: () => adjustZoom(-0.05) },
                { sep: true },
                { label: i18n.t.switchLangLabel, kbd: i18n.locale === 'en' ? '中文' : 'EN', run: () => i18n.toggle() },
                { label: i18n.t.settingsLabel, kbd: '⌘,', run: () => openSettings('appearance') },
                { label: theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight, run: toggleTheme },
              ]}
              <div class="more-menu-wrap" transition:macosPopover={{ origin: 'top right', y: -6, duration: 180 }}>
                <GlassSurface variant="menu" class="more-menu" shadow="float" role="menu" tabindex={-1} onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.key === 'Escape' && (showMoreMenu = false)}>
                  {#each moreRows as row}
                    {#if 'sep' in row}
                      <div class="menu-sep"></div>
                    {:else}
                      <button class="more-item" disabled={row.disabled} onclick={() => { showMoreMenu = false; row.run(); }}>
                        <span>{row.label}</span><span class="mono more-kbd">{row.kbd ?? ''}</span>
                      </button>
                    {/if}
                  {/each}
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
            <option value="" selected={!draftDir}>{i18n.t.noProject}</option>
            {#each draftProjects as dir (dir)}
              <option value={dir} selected={draftDir === dir}>{shortPath(dir)}</option>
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
          {pendingAttachments}
          {showCliMenu}
          onShowCliMenu={(v) => (showCliMenu = v)}
          onRemoveAttachment={(idx) => (pendingAttachments = pendingAttachments.filter((_, i) => i !== idx))}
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
          mentionTasks={tasks}
          {customizations}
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
          onAttachFiles={saveFiles}
          onPasteFiles={saveFiles}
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

    <InspectorDrawer
      open={showInspector}
      tab={inspectorTab}
      onTab={(t) => (inspectorTab = t)}
      projectDir={currentDir}
      {gitStatus}
      {gitLoading}
      {items}
      onRefreshGit={refreshGit}
      onClose={() => (showInspector = false)}
      onOpenLocalPath={openLocal}
      onPreviewImage={(p) => (lightboxPath = p)}
    />
  </div>

  {#if hudText}
    <div class="zoom-hud-wrap" transition:macosPop={{ y: 8, scale: 0.9, duration: 180 }}>
      <GlassSurface variant="menu" shadow="float" class="zoom-hud mono">{hudText}</GlassSurface>
    </div>
  {/if}

  {#if showPalette}
    <CommandPalette items={paletteItems} query={paletteQuery} onQuery={(q) => (paletteQuery = q)} onClose={() => (showPalette = false)} />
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
      initialTab={settingsTab}
      projectDir={currentDir}
      {clis}
      {customizations}
      {automations}
      onChange={applyAppearance}
      onOpenLocalPath={openLocal}
      onSaveAutomation={handleSaveAutomation}
      onDeleteAutomation={handleDeleteAutomation}
      onRunAutomation={handleRunAutomation}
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
  .top-fade { top: 0; height: 60px; background: var(--canvas-fade-top); }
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
  .main-chrome :global(.glass-top-pill) { height: 28px; padding: 0 10px; border-radius: 999px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-secondary); gap: 5px; }
  .main-chrome :global(.glass-top-pill:hover), .main-chrome :global(.glass-top-pill.is-on) { color: var(--text-primary); }
  .main-chrome :global(.glass-top-preview) { color: var(--green); }
  .git-pill-branch { max-width: 118px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-pill-count { padding: 0 5px; border-radius: 999px; background: var(--bg-surface-hover); color: var(--text-primary); font-variant-numeric: tabular-nums; }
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
  .git-pill-count:empty, .more-kbd:empty { display: none; }
  @media (prefers-reduced-motion: reduce) {
    .main-chrome { transition: none; }
  }
</style>
