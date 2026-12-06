<script lang="ts">
  // AirCursor — Restrained macOS Tahoe Liquid Glass × 120Hz ProMotion Multi-CLI Console.
  import { onDestroy, onMount } from 'svelte';
  import { ipc } from './lib/ipc';
  import { i18n } from './lib/i18n.svelte';
  import { cliGroupName, cliShort, folderName, shortPath, sortByUrgency, store } from './lib/helpers';
  import CliIcon from './lib/CliIcon.svelte';
  import Icon from './lib/Icon.svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Composer, { type SlashCmd } from './lib/Composer.svelte';
  import CommandPalette, { type PaletteItem } from './lib/CommandPalette.svelte';
  import VirtualMessageList from './lib/VirtualMessageList.svelte';
  import { GlassLens, GlassSurface, GlassSwap } from './lib/liquid-glass';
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
  import type { ChatItem, CliInfo, CliType, SystemMetrics, TaskEventEnvelope, TaskSummary } from './lib/types';

  const K_THEME = 'aircursor-theme-v2';
  const K_SIDEBAR = 'aircursor-sidebar-collapsed';
  const K_MODE = 'aircursor-sidebar-mode-v1';
  const K_TASK = 'aircursor-last-task';
  const K_CLI = 'aircursor-last-cli';
  const K_PREFS = 'aircursor-cli-configs-v1';
  const K_ZOOM = 'aircursor-zoom';

  interface CliPrefs {
    model?: string;
    effort?: string;
    fast_mode?: boolean;
  }

  let theme = $state<'light' | 'dark'>('light');
  let uiZoom = $state(1);
  let committedZoom = $state(1);
  let visualZoom = $state(1);
  let showZoomHud = $state(false);
  let displayHz = $state(120);

  let sidebarCollapsed = $state(false);
  let sidebarMode = $state<'projects' | 'agents'>('projects');
  let showPalette = $state(false);
  let paletteQuery = $state('');
  let showMetricsPopover = $state(false);
  let showMoreMenu = $state(false);
  let showCliMenu = $state(false);
  let cliPrefs = $state<Record<string, CliPrefs>>({});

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
  let unreadTaskIds = $state<Record<string, boolean>>({});
  let metrics = $state<SystemMetrics>({ app_mb: 92.4, cli_mb: 0, total_mb: 92.4, active_clis: 0, swap_used_mb: 0 });

  let sending = $state(false);
  let errorNotice = $state<string | null>(null);
  let draftText = $state('');
  let pendingAttachments = $state<string[]>([]);
  let composerRef: ReturnType<typeof Composer> | undefined = $state();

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
  const currentDir = $derived(activeTask?.project_dir ?? draftDir);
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
      { cmd: '/rollback', desc: i18n.t.slashRollback, run: clear(handleRollback) },
      { cmd: '/open', desc: i18n.t.slashOpen, run: clear(() => currentDir && openLocal(currentDir)) },
      { cmd: '/theme', desc: theme === 'light' ? i18n.t.slashThemeDark : i18n.t.slashThemeLight, run: clear(toggleTheme) },
      { cmd: '/lang', desc: i18n.t.slashLang, run: clear(() => i18n.toggle()) },
      { cmd: '/folder', desc: i18n.t.slashFolder, run: clear(handlePickFolder) },
    ];
    return all.filter((c) => c.cmd.slice(1).includes(q) || c.desc.toLowerCase().includes(q));
  });

  const paletteItems = $derived.by((): PaletteItem[] => {
    const q = paletteQuery.trim().toLowerCase();
    const list: PaletteItem[] = [
      { id: 'act-new', group: i18n.t.paletteGroupActions, label: i18n.t.paletteNewTask, meta: '⌘N', run: () => startDraft(currentDir) },
      { id: 'act-folder', group: i18n.t.paletteGroupActions, label: i18n.t.palettePickFolder, run: handlePickFolder },
      { id: 'act-lang', group: i18n.t.paletteGroupActions, label: i18n.t.paletteSwitchLang, meta: i18n.locale === 'en' ? 'EN / 中' : '中 / EN', run: () => i18n.toggle() },
      { id: 'act-theme', group: i18n.t.paletteGroupActions, label: theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight, run: toggleTheme },
      { id: 'act-zi', group: i18n.t.paletteGroupActions, label: i18n.t.zoomCurrent(Math.round(uiZoom * 100)), meta: '⌘+', run: () => adjustZoom(0.05) },
      { id: 'act-zo', group: i18n.t.paletteGroupActions, label: i18n.t.zoomOut, meta: '⌘-', run: () => adjustZoom(-0.05) },
      ...tasks.map((t) => ({ id: `t-${t.task_id}`, group: i18n.t.paletteGroupTasks, label: t.title, meta: `${cliShort(t.cli_type)} · ${folderName(t.project_dir)}`, run: () => selectTask(t.task_id) })),
      ...repos.map((r) => ({ id: `r-${r}`, group: i18n.t.paletteGroupProjects, label: folderName(r), meta: shortPath(r), run: () => startDraft(r) })),
    ];
    const filtered = q ? list.filter((i) => i.label.toLowerCase().includes(q) || (i.meta?.toLowerCase().includes(q) ?? false)) : list;
    return filtered.slice(0, 14);
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
    void ipc.setWindowTheme(theme);
    store.set(K_THEME, theme);
  });
  $effect(() => store.set(K_SIDEBAR, sidebarCollapsed ? '1' : '0'));
  $effect(() => store.set(K_MODE, sidebarMode));
  $effect(() => store.set(K_CLI, selectedCli));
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

  function toggleTheme() {
    withThemeTransition(() => (theme = theme === 'light' ? 'dark' : 'light'));
  }

  function setZoomTarget(raw: number, hud = true) {
    const next = Math.min(1.25, Math.max(0.85, Math.round(raw * 100) / 100));
    uiZoom = next;
    zoomSpring.setTarget(next);
    store.set(K_ZOOM, String(next));
    if (hud) {
      showZoomHud = true;
      if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
      zoomHudTimer = window.setTimeout(() => (showZoomHud = false), 950);
    }
  }

  const adjustZoom = (d: number) => setZoomTarget(Math.round((uiZoom + d) * 20) / 20, true);
  const findMsgTail = (id: string) => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].id === id) return i;
    return -1;
  };
  const refreshMetrics = () => void ipc.getMetrics().then((m) => (metrics = m)).catch(() => {});

  onMount(async () => {
    const t = store.get(K_THEME);
    if (t === 'light' || t === 'dark') theme = t;
    sidebarCollapsed = store.get(K_SIDEBAR) === '1';
    const m = store.get(K_MODE);
    if (m === 'projects' || m === 'agents') sidebarMode = m;
    const c = store.get(K_CLI) as CliType | null;
    if (c === 'codex' || c === 'claude' || c === 'agy') selectedCli = c;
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
      } else if (wsRepos.length) {
        draftDir = wsRepos[0];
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
    window.removeEventListener('keydown', onGlobalKey);
    window.removeEventListener('click', closeMenus);
    window.removeEventListener('wheel', onPinchWheel);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
    if (errorTimer !== null) window.clearTimeout(errorTimer);
    if (zoomHudTimer !== null) window.clearTimeout(zoomHudTimer);
  });

  function closeMenus() {
    showCliMenu = showMoreMenu = showMetricsPopover = false;
  }

  function onPinchWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const d = -e.deltaY * 0.004;
    if (Math.abs(d) >= 0.001) setZoomTarget(uiZoom + d, true);
  }

  function startDraft(dir: string | null, cli?: CliType) {
    streamSmoother.flush();
    clearError();
    if (cli) selectedCli = cli;
    activeTaskId = null;
    draftDir = dir ?? currentDir ?? repos[0] ?? null;
    items = [];
    nextCursor = null;
    totalCount = 0;
    composerRef?.focus();
  }

  async function selectTask(taskId: string, push = true) {
    streamSmoother.flush();
    clearError();
    activeTaskId = taskId;
    if (unreadTaskIds[taskId]) {
      const next = { ...unreadTaskIds };
      delete next[taskId];
      unreadTaskIds = next;
    }
    if (push && navHistory[navIndex] !== taskId) {
      navHistory = [...navHistory.slice(0, navIndex + 1), taskId];
      navIndex = navHistory.length - 1;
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

  async function stepHistory(delta: -1 | 1) {
    const idx = navIndex + delta;
    if (idx < 0 || idx >= navHistory.length) return;
    navIndex = idx;
    const id = navHistory[idx];
    if (tasks.some((t) => t.task_id === id)) await selectTask(id, false);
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
          ? { ...t, status: payload.status, can_rollback: payload.can_rollback ?? t.can_rollback, preview_url: payload.preview_url !== undefined ? payload.preview_url : t.preview_url, updated_at: ev.timestamp }
          : t
      );
      return;
    }
    if (task_id !== activeTaskId) {
      if (payload.kind === 'turn_completed') unreadTaskIds = { ...unreadTaskIds, [task_id]: true };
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
    } else if (payload.kind === 'approval_required') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], approval: payload.approval };
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, status: 'waiting_approval' } : t));
    } else if (payload.kind === 'turn_completed') {
      const idx = findMsgTail(payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], turn_summary: payload.summary };
      tasks = tasks.map((t) => (t.task_id === task_id ? { ...t, last_summary: payload.summary.plain_summary, preview_url: payload.summary.preview_url ?? t.preview_url, can_rollback: true } : t));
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

  async function applyConfig(patch: { model?: string | null; effort?: string | null; fast_mode?: boolean }) {
    const nextModel = patch.model !== undefined ? patch.model : currentModelId;
    const mObj = activeCliModels.find((m) => m.id === nextModel) ?? null;
    let nextEff = patch.effort !== undefined ? patch.effort : currentEffort;
    if (mObj?.efforts.length && (!nextEff || !mObj.efforts.includes(nextEff))) nextEff = mObj.default_effort || mObj.efforts[0];
    const nextFast = patch.fast_mode !== undefined ? patch.fast_mode : currentFastMode;

    cliPrefs = { ...cliPrefs, [currentCliType]: { ...(cliPrefs[currentCliType] ?? {}), model: nextModel ?? undefined, effort: nextEff ?? undefined, fast_mode: nextFast } };
    store.set(K_PREFS, JSON.stringify(cliPrefs));
    if (!activeTask) return;
    const tid = activeTask.task_id;
    tasks = tasks.map((t) => (t.task_id === tid ? { ...t, model: nextModel, effort: nextEff, fast_mode: nextFast } : t));
    try {
      const updated = await ipc.updateTaskConfig(tid, { model: nextModel, effort: nextEff, fast_mode: nextFast });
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
        else startDraft(closed?.project_dir ?? repos[0] ?? null);
      }
      refreshMetrics();
    } catch (err) {
      showError(err, i18n.t.errCloseTask);
    }
  }

  async function handleSend() {
    if (sending || !draftText.trim() || activeTask?.status === 'running') return;
    clearError();
    let dir = activeTask?.project_dir ?? draftDir;
    if (!activeTask && !dir) {
      try {
        dir = await ipc.pickDirectory();
      } catch (err) {
        return showError(err, i18n.t.errPickFolder);
      }
      if (!dir) return;
      draftDir = dir;
      if (!repos.includes(dir)) repos = [dir, ...repos];
    }
    const text = draftText.trim();
    const attach = [...pendingAttachments];
    draftText = '';
    pendingAttachments = [];
    composerRef?.resetHeight();

    const pendingId = crypto.randomUUID();
    items = [...items, { id: pendingId, seq: (items.at(-1)?.seq ?? 0) + 1, role: 'user', text, attachments: attach.length ? attach : undefined, created_at: Date.now() }];
    sending = true;
    try {
      let target = activeTask;
      if (!target) {
        const cli = clis.find((c) => c.cli_type === selectedCli && c.available)?.cli_type ?? clis.find((c) => c.available)?.cli_type ?? selectedCli;
        const info = clis.find((c) => c.cli_type === cli);
        const prefs = cliPrefs[cli] ?? {};
        target = await ipc.createTask(dir!, cli, undefined, {
          model: prefs.model ?? info?.default_model ?? null,
          effort: prefs.effort ?? info?.default_effort ?? null,
          fast_mode: Boolean(info?.supports_fast && prefs.fast_mode),
        });
        tasks = [target, ...tasks];
        activeTaskId = target.task_id;
        navHistory = [...navHistory.slice(0, navIndex + 1), target.task_id];
        navIndex = navHistory.length - 1;
        store.set(K_TASK, target.task_id);
        refreshMetrics();
      }
      const saved = await ipc.sendMessage(target.task_id, text, attach);
      if (ipc.isTauri) {
        if (activeTaskId === target.task_id) {
          items = items.map((m) => (m.id === pendingId ? saved : m));
          totalCount++;
        }
      } else {
        const page = await ipc.getMessages(target.task_id, null, 80);
        items = page.items;
        nextCursor = page.next_cursor;
        totalCount = page.total_count;
      }
    } catch (err) {
      items = items.filter((m) => m.id !== pendingId);
      if (!draftText) {
        draftText = text;
        pendingAttachments = attach;
      }
      showError(err, i18n.t.errSend);
    } finally {
      sending = false;
    }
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

  async function handleRollback() {
    if (!activeTask?.can_rollback) return;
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
      if (showPalette) {
        e.preventDefault();
        showPalette = false;
      } else closeMenus();
      return;
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'k' && !e.shiftKey) {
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
      startDraft(currentDir);
    } else if (k === 'b' && !e.shiftKey) {
      e.preventDefault();
      sidebarCollapsed = !sidebarCollapsed;
    } else if (k === 'z' && e.shiftKey && activeTask?.can_rollback && activeTask.status !== 'running') {
      e.preventDefault();
      handleRollback();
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
  <div class="shell {showPalette ? 'is-recessed' : ''}" style={Math.abs(zoomScaleRatio - 1) > 0.0005 ? `transform: scale(${zoomScaleRatio.toFixed(4)});` : ''}>
    <Sidebar
      collapsed={sidebarCollapsed}
      bind:mode={sidebarMode}
      {theme}
      {clis}
      {repos}
      {tasks}
      {activeTaskId}
      {draftDir}
      {selectedCli}
      {unreadTaskIds}
      canGoBack={navIndex > 0}
      canGoForward={navIndex >= 0 && navIndex < navHistory.length - 1}
      {showPalette}
      bind:showMetricsPopover
      {metrics}
      {mountedDomRows}
      totalCount={totalCount || items.length}
      {displayHz}
      onCollapse={() => (sidebarCollapsed = true)}
      onOpenPalette={() => {
        showPalette = true;
        paletteQuery = '';
      }}
      onBack={() => stepHistory(-1)}
      onForward={() => stepHistory(1)}
      onStartDraft={startDraft}
      onPickFolder={handlePickFolder}
      onSelectTask={(id) => selectTask(id)}
      onCloseTask={handleCloseTask}
      onRenameTask={handleRename}
      onToggleTheme={toggleTheme}
    />

    <main class="main-pane">
      <div class="top-fade" aria-hidden="true"></div>

      <header class="main-chrome {sidebarCollapsed ? 'with-lights' : ''}" data-tauri-drag-region>
        <div class="main-chrome-left">
          {#if sidebarCollapsed}
            <div transition:macosPop={{ y: 0, scale: 0.86, duration: 200 }}>
              <GlassSurface as="button" variant="orb" shadow="subtle" class="glass-icon-btn" title={i18n.t.expandSidebar} ariaLabel={i18n.t.expandSidebar} onclick={() => (sidebarCollapsed = false)}>
                <Icon name="sidebar" size={14} />
              </GlassSurface>
            </div>
          {/if}

          {#if activeTask}
            <div transition:macosPop={{ y: -3, scale: 0.94, duration: 200 }}>
              <GlassSurface variant="pill" shadow="subtle" class="active-tab-pill">
                <CliIcon type={currentCliType} size={14} />
                <span class="tab-pill-title"><GlassSwap text={activeTask.title} /></span>
              </GlassSurface>
            </div>
          {/if}
        </div>

        <div class="main-chrome-right">
          {#if activeTask?.can_rollback && activeTask.status !== 'running'}
            <div transition:macosPop={{ y: -3, scale: 0.92, duration: 180 }}>
              <GlassSurface as="button" variant="pill" shadow="subtle" class="glass-top-pill" title={i18n.t.rollbackTooltip} onclick={handleRollback}>
                {i18n.t.rollback}
              </GlassSurface>
            </div>
          {/if}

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
              <Icon name="more" size={14} />
            </GlassSurface>

            {#if showMoreMenu}
              <div class="more-menu-wrap" transition:macosPopover={{ origin: 'top right', y: -6, duration: 210 }}>
                <GlassSurface class="more-menu" shadow="float" role="menu" tabindex={-1} onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.key === 'Escape' && (showMoreMenu = false)}>
                  <button class="more-item" disabled={!currentDir} onclick={() => { showMoreMenu = false; if (currentDir) openLocal(currentDir); }}>
                    <span>{i18n.t.openInFinder}</span>
                  </button>
                  <button class="more-item" onclick={() => { showMoreMenu = false; showPalette = true; paletteQuery = ''; }}>
                    <span>{i18n.t.commandPalette}</span><span class="mono more-kbd">⌘K</span>
                  </button>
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
                  <button class="more-item" onclick={() => { showMoreMenu = false; toggleTheme(); }}>
                    <span>{theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight}</span>
                  </button>
                </GlassSurface>
              </div>
            {/if}
          </div>
        </div>
      </header>

      {#if errorNotice}
        <div class="error-strip" role="alert" transition:macosPop={{ y: -6, scale: 0.96, duration: 200 }}>
          <span>{errorNotice}</span>
          <button class="error-close" onclick={clearError} aria-label={i18n.t.closeError}><Icon name="close" size={12} /></button>
        </div>
      {/if}

      <div class="canvas-body">
        {#if activeTask}
          {#key activeTask.task_id}
            <div class="canvas-layer" in:macosCanvasReveal={{ duration: 190 }}>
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
                onLoadOlder={loadOlder}
                onApprove={handleApproval}
                onOpenPreview={openPreview}
                onOpenLocalPath={openLocal}
                onLoadFileDiff={(snap, path) => activeTask ? ipc.getFileDiff(activeTask.task_id, snap, path) : Promise.reject(new Error(i18n.t.errNoActiveTask))}
                onRollback={handleRollback}
                onQuickPrompt={(p) => { draftText = p; composerRef?.focus(); }}
                onMountedCountChange={(n) => (mountedDomRows = n)}
              />
            </div>
          {/key}
        {:else}
          <div class="draft-stage" in:macosCanvasReveal={{ duration: 200 }}>
            <div class="draft-inner">
              <button class="draft-dir-link mono" onclick={handlePickFolder}>
                <Icon name="folder" size={14} />
                <span>{draftDir ? shortPath(draftDir) : i18n.t.selectFolder}</span>
                <Icon name="chevron-down" size={11} />
              </button>

              <h1 class="draft-title">{i18n.t.draftHeadline}</h1>

              {#if visibleClis.length > 0}
                <div class="engine-seg" role="radiogroup" aria-label={i18n.t.selectCliAria}>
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
                  <button class="draft-chip" onclick={() => { draftText = chip.prompt; composerRef?.focus(); }}>
                    <span>{chip.label}</span>
                    <Icon name="arrow-up-right" size={11} class="chip-arrow" />
                  </button>
                {/each}
              </div>
            </div>
          </div>
        {/if}
      </div>

      <div class="bottom-fade" aria-hidden="true"></div>

      <Composer
        bind:this={composerRef}
        bind:draftText
        bind:pendingAttachments
        bind:showCliMenu
        {currentDir}
        {activeTask}
        {currentCliType}
        {activeCliInfo}
        {visibleClis}
        {currentModelId}
        {currentModelLabel}
        {activeModelEfforts}
        {currentEffort}
        {currentFastMode}
        {sending}
        {slashCommands}
        onSend={handleSend}
        onStop={handleStop}
        onDirClick={() => (activeTask ? openLocal(activeTask.project_dir) : handlePickFolder())}
        onApplyConfig={applyConfig}
        onSelectCli={(cli) => {
          selectedCli = cli;
          if (activeTask && activeTask.cli_type !== cli) startDraft(activeTask.project_dir, cli);
        }}
        onAttachFiles={(files) => saveFiles(files, i18n.t.errSaveAttach)}
        onPasteFiles={(files) => saveFiles(files, i18n.t.errPasteAttach)}
      />
    </main>
  </div>

  {#if showZoomHud}
    <div class="zoom-hud-wrap" transition:macosPop={{ y: 8, scale: 0.88, duration: 200 }}>
      <GlassSurface variant="pill" shadow="float" class="zoom-hud mono">{Math.round(uiZoom * 100)}%</GlassSurface>
    </div>
  {/if}

  {#if showPalette}
    <CommandPalette items={paletteItems} bind:query={paletteQuery} onClose={() => (showPalette = false)} />
  {/if}
</div>

<style>
  .stage-root { position: relative; height: 100%; width: 100%; overflow: hidden; background: var(--bg-canvas); }
  .shell { display: flex; height: 100%; width: 100%; background: var(--bg-canvas); transform-origin: center center; transition: transform 300ms var(--ease-spring-smooth), border-radius 300ms var(--ease-spring-smooth); }
  .shell.is-recessed { transform: scale(0.991); border-radius: 10px; }
  .main-pane { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg-canvas); background-image: var(--canvas-ambient); }
  .top-fade, .bottom-fade { position: absolute; left: 0; right: 0; pointer-events: none; z-index: 15; }
  .top-fade { top: 0; height: 62px; background: var(--canvas-fade-top); }
  .bottom-fade { bottom: 0; height: 118px; background: var(--canvas-fade-bottom); }
  .main-chrome { position: absolute; top: 0; left: 0; right: 0; height: var(--chrome-height); padding: 0 16px 0 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; z-index: 25; user-select: none; transition: padding-left 340ms var(--ease-spring-smooth); }
  .main-chrome.with-lights { padding-left: 86px; }
  .main-chrome-left { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
  .main-chrome-right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .main-chrome :global(.active-tab-pill) { height: 30px; padding: 0 13px; border-radius: 999px; color: var(--text-primary); gap: 7px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; min-width: 0; max-width: min(420px, 100%); }
  .tab-pill-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .main-chrome :global(.glass-icon-btn) { width: 30px; height: 30px; border-radius: 50%; color: var(--text-secondary); }
  .main-chrome :global(.glass-icon-btn:hover), .main-chrome :global(.glass-icon-btn.is-on) { color: var(--text-primary); }
  .main-chrome :global(.glass-top-pill) { height: 30px; padding: 0 13px; border-radius: 999px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); gap: 5px; }
  .main-chrome :global(.glass-top-pill:hover) { color: var(--text-primary); }
  .main-chrome :global(.glass-top-preview) { color: var(--green); }
  .more-wrap { position: relative; }
  .more-menu-wrap { position: absolute; right: 0; top: 38px; z-index: 45; }
  .more-menu-wrap :global(.more-menu) { min-width: 210px; padding: 5px; border-radius: 14px; display: flex; flex-direction: column; gap: 1px; }
  .menu-sep { height: 1px; background: var(--border); margin: 4px 7px; }
  .more-item { width: 100%; padding: 7px 10px; border-radius: 8px; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-primary); text-align: left; }
  .more-item:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .more-kbd { font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); }
  .error-strip { position: absolute; top: 52px; left: 50%; transform: translateX(-50%); width: min(680px, calc(100% - 48px)); padding: 9px 14px; border-radius: 12px; background: var(--bg-error); border: 1px solid var(--red-border); color: var(--red); font-size: var(--fs-ui); line-height: var(--lh-ui); display: flex; align-items: center; justify-content: space-between; gap: 10px; z-index: 30; -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
  .error-close { color: var(--red); width: 22px; height: 22px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; }
  .canvas-body, .canvas-layer { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }
  .draft-stage { flex: 1; display: flex; align-items: center; justify-content: center; padding: 48px 28px 144px; }
  .draft-inner { width: 100%; max-width: 560px; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 18px; }
  .draft-dir-link { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px; color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .draft-dir-link:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .draft-title { font-size: var(--fs-display); line-height: var(--lh-display); font-weight: 600; letter-spacing: var(--ls-display); color: var(--text-primary); }
  .engine-seg { position: relative; isolation: isolate; display: inline-flex; align-items: center; gap: 3px; padding: 4px; border-radius: 999px; background: var(--glass-track-bg); border: 1px solid var(--border); }
  .engine-opt { position: relative; height: 36px; padding: 0 16px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-muted); transition: color 180ms ease; }
  .engine-opt:hover:not(:disabled), .engine-opt.is-selected { color: var(--text-primary); }
  .engine-content { position: relative; z-index: 2; display: inline-flex; align-items: center; gap: 7px; }
  .draft-prompts { margin-top: 2px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  .draft-chip { padding: 7px 14px; border-radius: 999px; background: var(--bg-surface); color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); display: inline-flex; align-items: center; gap: 5px; }
  .draft-chip:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .draft-chip :global(.chip-arrow) { color: var(--text-faint); transition: transform 200ms var(--ease-spring-crisp), color 140ms ease; }
  .draft-chip:hover :global(.chip-arrow) { color: var(--text-secondary); transform: translate(1.5px, -1.5px); }
  .zoom-hud-wrap { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 120; pointer-events: none; }
  .zoom-hud-wrap :global(.zoom-hud) { padding: 6px 14px; border-radius: 999px; font-size: var(--fs-meta); line-height: var(--lh-meta); font-weight: 500; color: var(--text-primary); }
  @media (prefers-reduced-motion: reduce) {
    .shell, .main-chrome { transition: none; }
  }
</style>
