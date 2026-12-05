<script lang="ts">
  // 模块定位：Cursor 3.33 Glass 外壳 × Codex 对话流极轻主界面（支持暗/亮双主题、原生选目录、分组侧栏与零静默报错）。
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

  const CODEX_DESKTOP_BASELINE_MB = 1503; // Measured on Apple Silicon macOS
  const THEME_STORAGE_KEY = 'aircursor-theme';
  const SIDEBAR_STORAGE_KEY = 'aircursor-sidebar-collapsed';
  const LAST_TASK_STORAGE_KEY = 'aircursor-last-task';

  type Theme = 'dark' | 'light';

  let theme = $state<Theme>('dark');
  let sidebarCollapsed = $state(false);
  let showMetricsPopover = $state(false);
  let searchQuery = $state('');
  let collapsedRepos = $state<Record<string, boolean>>({});

  let clis = $state<CliInfo[]>([]);
  let tasks = $state<TaskSummary[]>([]);
  let activeTaskId = $state<string | null>(null);
  let items = $state<ChatItem[]>([]);
  let nextCursor = $state<number | null>(null);
  let totalCount = $state(0);
  let mountedDomRows = $state(0);

  let metrics = $state<SystemMetrics>({
    app_mb: 92.4,
    cli_mb: 0,
    total_mb: 92.4,
    active_clis: 0,
    swap_used_mb: 0,
  });

  // UI toggles, forms & feedback
  let showNewTaskForm = $state(false);
  let newDir = $state('');
  let newTitle = $state('');
  let newCli = $state<CliType>('codex');
  let creatingTask = $state(false);
  let pickingDir = $state(false);
  let errorNotice = $state<string | null>(null);

  let showSummaryDrawer = $state(false);
  let draftText = $state('');
  let pendingAttachments = $state<string[]>([]);

  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let errorTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  const activeTask = $derived(
    tasks.find((t) => t.task_id === activeTaskId) ?? null
  );

  const waitingTasks = $derived(
    tasks.filter((t) => t.status === 'waiting_approval')
  );

  const savedPercent = $derived(
    Math.max(
      0,
      Math.round((1 - metrics.total_mb / CODEX_DESKTOP_BASELINE_MB) * 100)
    )
  );

  // Filter and group tasks by repository folder (Cursor 3.33 Glass sidebar pattern)
  const groupedTasks = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? tasks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.project_dir.toLowerCase().includes(q) ||
            t.cli_type.toLowerCase().includes(q)
        )
      : tasks;

    const map = new Map<string, TaskSummary[]>();
    for (const t of filtered) {
      const key = t.project_dir || '未分组';
      const arr = map.get(key);
      if (arr) arr.push(t);
      else map.set(key, [t]);
    }
    return Array.from(map.entries()).map(([dir, list]) => ({
      dir,
      name: folderName(dir),
      tasks: list,
    }));
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage failure
    }
  });

  $effect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage failure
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

  function shortPath(dir: string): string {
    return dir.replace(/^\/Users\/[^/]+/, '~');
  }

  function formatRelTime(ts: number): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    return `${Math.floor(diffSec / 86400)}d`;
  }

  function toggleTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
  }

  function autoResizeComposer() {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    const next = Math.min(200, Math.max(44, textareaEl.scrollHeight));
    textareaEl.style.height = `${next}px`;
  }

  onMount(async () => {
    try {
      const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
      if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme;
      sidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
    } catch {
      // ignore
    }

    try {
      const [detectedClis, initialTasks, initialMetrics, defaultDir] =
        await Promise.all([
          ipc.detectClis(),
          ipc.listTasks(),
          ipc.getMetrics(),
          ipc.getDefaultDir(),
        ]);
      clis = detectedClis;
      tasks = initialTasks;
      metrics = initialMetrics;
      newDir = defaultDir;

      const firstAvailable = detectedClis.find((c) => c.available);
      if (firstAvailable) newCli = firstAvailable.cli_type;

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
      }

      unlistenEvents = await ipc.onTaskEventsBatch(enqueueStreamBatch);
      unlistenDrop = await ipc.onFileDrop(handleNativeFileDrop);
    } catch (err) {
      showError(err, '初始化失败，请重试');
    }

    window.addEventListener('keydown', handleGlobalShortcuts);

    // Low-frequency 5s telemetry check (<= 0.1% CPU)
    metricsTimer = window.setInterval(async () => {
      try {
        metrics = await ipc.getMetrics();
      } catch {
        // ignore transient telemetry failure
      }
    }, 5000);
  });

  onDestroy(() => {
    unlistenEvents?.();
    unlistenDrop?.();
    window.removeEventListener('keydown', handleGlobalShortcuts);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
    if (errorTimer !== null) window.clearTimeout(errorTimer);
  });

  async function refreshMetrics() {
    try {
      metrics = await ipc.getMetrics();
    } catch {
      // ignore
    }
  }

  async function selectTask(taskId: string) {
    activeTaskId = taskId;
    showSummaryDrawer = false;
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

  // Align UI state mutations strictly with display VSync (requestAnimationFrame)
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
      tasks = tasks.map((task) => task.task_id === task_id
        ? { ...task, title: payload.title, updated_at: ev.timestamp }
        : task);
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

    if (task_id !== activeTaskId) return;

    if (payload.kind === 'thinking_delta') {
      const idx = items.findIndex((m) => m.id === payload.message_id);
      if (idx >= 0) items[idx] = { ...items[idx], thinking: (items[idx].thinking ?? '') + payload.delta };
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

  async function handlePickDirectory(autoStart = false) {
    if (pickingDir) return;
    pickingDir = true;
    clearError();
    try {
      const chosen = await ipc.pickDirectory();
      if (chosen) {
        newDir = chosen;
        if (autoStart) {
          await handleCreateTask();
        }
      }
    } catch (err) {
      showError(err, '打开目录选择器失败');
    } finally {
      pickingDir = false;
    }
  }

  async function handleCreateTask() {
    if (creatingTask) return;
    if (!newDir.trim()) {
      showError('请先选择一个存在的项目文件夹');
      return;
    }
    const chosenCli = clis.find((c) => c.cli_type === newCli);
    if (chosenCli && !chosenCli.available) {
      showError(`${chosenCli.label} 未安装，请切换其他可用引擎`);
      return;
    }

    creatingTask = true;
    clearError();
    try {
      const created = await ipc.createTask(
        newDir.trim(),
        newCli,
        newTitle.trim() || undefined
      );
      tasks = [created, ...tasks];
      newTitle = '';
      showNewTaskForm = false;
      await selectTask(created.task_id);
      await refreshMetrics();
    } catch (err) {
      showError(err, '启动任务失败，请确认目录存在且 CLI 已登录');
    } finally {
      creatingTask = false;
    }
  }

  async function handleCloseTask(e: MouseEvent, taskId: string) {
    e.stopPropagation();
    clearError();
    try {
      await ipc.closeTask(taskId);
      tasks = tasks.filter((t) => t.task_id !== taskId);
      if (activeTaskId === taskId) {
        if (tasks.length > 0) {
          await selectTask(tasks[0].task_id);
        } else {
          activeTaskId = null;
          items = [];
        }
      }
      await refreshMetrics();
    } catch (err) {
      showError(err, '关闭任务失败');
    }
  }

  async function handleSend() {
    if (!activeTask || !draftText.trim()) return;
    clearError();
    const text = draftText.trim();
    const attach = [...pendingAttachments];
    draftText = '';
    pendingAttachments = [];
    if (textareaEl) textareaEl.style.height = '44px';

    const taskId = activeTask.task_id;
    if (ipc.isTauri) {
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
      try {
        const saved = await ipc.sendMessage(taskId, text, attach);
        if (activeTaskId === taskId) {
          items = items.map((item) => (item.id === pendingId ? saved : item));
          totalCount++;
        }
      } catch (error) {
        if (activeTaskId === taskId) {
          items = items.filter((item) => item.id !== pendingId);
          if (!draftText) {
            draftText = text;
            pendingAttachments = attach;
          }
        }
        showError(error, '发送消息失败');
      }
      return;
    }

    try {
      await ipc.sendMessage(taskId, text, attach);
      const page = await ipc.getMessages(activeTask.task_id, null, 80);
      items = page.items;
      nextCursor = page.next_cursor;
      totalCount = page.total_count;
    } catch (error) {
      showError(error, '发送消息失败');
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
      showError(err, '停止任务失败');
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

  async function handleStressBenchmark() {
    if (!activeTask) return;
    ipc.injectBenchmarkMessages(activeTask.task_id, 2000);
    const page = await ipc.getMessages(activeTask.task_id, null, 2500);
    items = page.items;
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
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
    if ((showNewTaskForm || !activeTask) && !looksLikeFile) {
      newDir = first;
      showNewTaskForm = true;
      return;
    }
    if (activeTask) {
      pendingAttachments = [...pendingAttachments, ...paths];
    }
  }

  function handleQuickPrompt(prompt: string) {
    draftText = prompt;
    window.requestAnimationFrame(() => {
      autoResizeComposer();
      textareaEl?.focus();
    });
  }

  function handleGlobalShortcuts(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'n' && !e.shiftKey) {
      e.preventDefault();
      sidebarCollapsed = false;
      showNewTaskForm = !showNewTaskForm;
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
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  }

  function cliShortLabel(type: CliType): string {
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

  function statusLabel(s: TaskSummary['status']): string {
    switch (s) {
      case 'running':
        return '运行中';
      case 'waiting_approval':
        return '等你确认';
      case 'error':
        return '出错';
      default:
        return '就绪';
    }
  }
</script>

<div class="shell">
  <!-- Left Sidebar: Cursor 3.33 Glass Navigation -->
  {#if !sidebarCollapsed}
    <aside class="sidebar">
      <header class="sidebar-header">
        <div class="brand">
          <svg class="brand-icon" viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
            <path d="M8 1.5L14 5v6l-6 3.5L2 11V5l6-3.5z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
            <path d="M8 1.5V8m0 0l6-3M8 8L2 5" stroke="currentColor" stroke-width="1.1" stroke-opacity="0.55" />
          </svg>
          <span class="brand-name">AirCursor</span>
        </div>

        <div class="sidebar-header-actions">
          <button
            class="icon-btn"
            title="新建任务 (Cmd+N)"
            aria-label="新建任务"
            onclick={() => (showNewTaskForm = !showNewTaskForm)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
            </svg>
          </button>
          <button
            class="icon-btn"
            title="收起侧边栏 (Cmd+B)"
            aria-label="收起侧边栏"
            onclick={() => (sidebarCollapsed = true)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" />
              <path d="M6 2.5v11" stroke="currentColor" stroke-width="1.3" />
            </svg>
          </button>
        </div>
      </header>

      <div class="sidebar-controls">
        <button
          class="btn-new-agent"
          onclick={() => (showNewTaskForm = !showNewTaskForm)}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
            <path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
          <span>{showNewTaskForm ? '取消新建' : '新建任务'}</span>
          <span class="shortcut mono">⌘N</span>
        </button>

        {#if tasks.length > 3 || searchQuery}
          <div class="search-box">
            <input
              type="text"
              bind:value={searchQuery}
              placeholder="筛选任务或项目…"
            />
            {#if searchQuery}
              <button
                class="search-clear"
                onclick={() => (searchQuery = '')}
                aria-label="清空搜索"
              >
                ×
              </button>
            {/if}
          </div>
        {/if}

        {#if waitingTasks.length > 0}
          <button
            class="waiting-alert"
            onclick={() => selectTask(waitingTasks[0].task_id)}
          >
            <span class="waiting-left">
              <span class="status-dot status-waiting_approval"></span>
              <span>{waitingTasks.length} 个任务等你确认</span>
            </span>
            <span class="mono">→</span>
          </button>
        {/if}
      </div>

      {#if showNewTaskForm}
        <div class="new-task-panel">
          <div class="field-group">
            <span class="field-label">项目文件夹</span>
            <div class="dir-row">
              <input
                type="text"
                class="mono dir-input"
                bind:value={newDir}
                placeholder="点右侧按钮选择或拖入文件夹"
              />
              <button
                class="btn-browse"
                disabled={pickingDir}
                onclick={() => handlePickDirectory(false)}
              >
                {pickingDir ? '打开中…' : '选择…'}
              </button>
            </div>
          </div>

          <div class="field-group">
            <span class="field-label">任务标题（可选）</span>
            <input
              type="text"
              class="text-input"
              bind:value={newTitle}
              placeholder="例如：首页改版与配色调整"
              onkeydown={(e) => e.key === 'Enter' && handleCreateTask()}
            />
          </div>

          <div class="field-group">
            <span class="field-label">CLI 引擎</span>
            <div class="cli-grid">
              {#each clis.filter((c) => c.cli_type !== 'grok_build') as c}
                <button
                  class="cli-option {newCli === c.cli_type ? 'selected' : ''}"
                  disabled={!c.available}
                  title={c.available
                    ? `${c.label} (~${c.baseline_cli_mb}MB)`
                    : `${c.label} 未安装`}
                  onclick={() => (newCli = c.cli_type)}
                >
                  <span class="cli-opt-name">{cliShortLabel(c.cli_type)}</span>
                  <span class="cli-opt-mb mono">
                    {c.available ? `${Math.round(c.baseline_cli_mb)}M` : '未装'}
                  </span>
                </button>
              {/each}
            </div>
          </div>

          <button
            class="btn-primary btn-launch"
            disabled={creatingTask || !newDir.trim()}
            onclick={handleCreateTask}
          >
            {creatingTask ? '正在启动 CLI…' : '启动任务'}
          </button>
        </div>
      {/if}

      <div class="task-list">
        {#if groupedTasks.length === 0}
          <div class="sidebar-empty">
            {tasks.length === 0 ? '还没有打开的任务' : '没有匹配的任务'}
          </div>
        {:else}
          {#each groupedTasks as group (group.dir)}
            <section class="repo-section">
              <button
                class="repo-header"
                title={group.dir}
                onclick={() =>
                  (collapsedRepos[group.dir] = !collapsedRepos[group.dir])}
              >
                <span class="repo-chevron">
                  {collapsedRepos[group.dir] ? '▸' : '▾'}
                </span>
                <span class="repo-name">{group.name}</span>
                <span class="repo-count mono">{group.tasks.length}</span>
              </button>

              {#if !collapsedRepos[group.dir]}
                <div class="repo-items">
                  {#each group.tasks as task (task.task_id)}
                    <div
                      class="task-cell {task.task_id === activeTaskId ? 'active' : ''}"
                      role="button"
                      tabindex="0"
                      onclick={() => selectTask(task.task_id)}
                      onkeydown={(e) =>
                        e.key === 'Enter' && selectTask(task.task_id)}
                    >
                      <span
                        class="status-dot status-{task.status}"
                        title={statusLabel(task.status)}
                      ></span>
                      <div class="task-cell-main">
                        <span class="task-cell-title">{task.title}</span>
                        <span class="task-cell-meta mono">
                          {cliShortLabel(task.cli_type)} · {formatRelTime(task.updated_at)}
                        </span>
                      </div>
                      <button
                        class="btn-close-task"
                        title="关闭任务并销毁对应 CLI 进程"
                        aria-label="关闭任务"
                        onclick={(e) => handleCloseTask(e, task.task_id)}
                      >
                        ×
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
            </section>
          {/each}
        {/if}
      </div>

      <!-- Compact Cursor-style Sidebar Footer -->
      <footer class="sidebar-footer">
        {#if showMetricsPopover}
          <div class="metrics-popover mono">
            <div class="mp-row mp-head">
              <span>真实物理内存</span>
              <span class="mp-green">{metrics.total_mb} MB</span>
            </div>
            <div class="mp-row">
              <span>壳子 / CLI({metrics.active_clis})</span>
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
          class="mem-pill mono"
          title="点击查看实时内存与虚拟列表 DOM 详情"
          onclick={() => (showMetricsPopover = !showMetricsPopover)}
        >
          <span class="mem-dot"></span>
          <span>{Math.round(metrics.total_mb)} MB</span>
          <span class="mem-sep">·</span>
          <span class="mem-saved">省 {savedPercent}%</span>
        </button>

        <button
          class="icon-btn"
          title={theme === 'dark' ? '切换到 Cursor Light 浅色' : '切换到 Cursor Dark 深色'}
          aria-label="切换明暗主题"
          onclick={toggleTheme}
        >
          {#if theme === 'dark'}
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.35" />
              <path
                d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
              />
            </svg>
          {:else}
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path
                d="M12.8 9.8A5.4 5.4 0 0 1 6.2 3.2a5.5 5.5 0 1 0 6.6 6.6z"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linejoin="round"
              />
            </svg>
          {/if}
        </button>
      </footer>
    </aside>
  {/if}

  <!-- Right Main Console -->
  <main class="main-pane">
    {#if errorNotice}
      <div class="error-banner" role="alert">
        <span class="error-text">{errorNotice}</span>
        <button class="error-close" onclick={clearError} aria-label="关闭提示">
          ×
        </button>
      </div>
    {/if}

    {#if activeTask}
      <header class="topbar">
        <div class="topbar-left">
          {#if sidebarCollapsed}
            <button
              class="icon-btn"
              title="展开侧边栏 (Cmd+B)"
              aria-label="展开侧边栏"
              onclick={() => (sidebarCollapsed = false)}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" />
                <path d="M6 2.5v11" stroke="currentColor" stroke-width="1.3" />
              </svg>
            </button>
          {/if}
          <span
            class="status-dot status-{activeTask.status}"
            title={statusLabel(activeTask.status)}
          ></span>
          <h1 class="pane-title">{activeTask.title}</h1>
          <span class="pane-meta mono" title={activeTask.project_dir}>
            {shortPath(activeTask.project_dir)}
          </span>
        </div>

        <div class="topbar-actions">
          {#if !ipc.isTauri}
            <button
              class="btn-top mono"
              title="注入 2000 条消息压测虚拟列表"
              onclick={handleStressBenchmark}
            >
              +2000 条
            </button>
          {/if}

          {#if activeTask.last_summary}
            <button
              class="btn-top {showSummaryDrawer ? 'is-active' : ''}"
              onclick={() => (showSummaryDrawer = !showSummaryDrawer)}
            >
              改动总结
            </button>
          {/if}

          <button
            class="btn-top"
            title="退回上一版快照 (Cmd+Shift+Z)"
            onclick={handleRollback}
            disabled={!activeTask.can_rollback || activeTask.status === 'running'}
          >
            退回上一版
          </button>

          {#if activeTask.preview_url}
            <button
              class="btn-top btn-top-preview"
              onclick={() =>
                activeTask?.preview_url &&
                handleOpenPreview(activeTask.preview_url)}
            >
              打开预览 ↗
            </button>
          {/if}

          {#if sidebarCollapsed}
            <button
              class="icon-btn"
              title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              aria-label="切换明暗主题"
              onclick={toggleTheme}
            >
              {theme === 'dark' ? '☀' : '☾'}
            </button>
          {/if}
        </div>
      </header>

      {#if showSummaryDrawer && activeTask.last_summary}
        <section class="summary-drawer">
          <div class="summary-drawer-inner">
            <span class="summary-drawer-tag">本轮总结</span>
            <span>{activeTask.last_summary}</span>
          </div>
        </section>
      {/if}

      <VirtualMessageList
        {items}
        hasOlder={nextCursor !== null}
        taskTitle={activeTask.title}
        projectDir={activeTask.project_dir}
        isRunning={activeTask.status === 'running'}
        canRollback={activeTask.can_rollback}
        onLoadOlder={loadOlderMessages}
        onApprove={handleApproval}
        onOpenPreview={handleOpenPreview}
        onRollback={handleRollback}
        onQuickPrompt={handleQuickPrompt}
        onMountedCountChange={(n) => (mountedDomRows = n)}
      />

      <!-- Cursor 3.33 Floating Rounded Composer Dock -->
      <footer class="composer-wrap">
        <div class="composer-box">
          {#if pendingAttachments.length > 0}
            <div class="composer-attachments">
              {#each pendingAttachments as att, idx}
                <span class="att-pill mono" title={att}>
                  <span>{folderName(att)}</span>
                  <button
                    class="att-remove"
                    aria-label="移除附件"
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

          <textarea
            bind:this={textareaEl}
            rows="1"
            bind:value={draftText}
            oninput={autoResizeComposer}
            onpaste={handlePaste}
            onkeydown={handleKeydown}
            placeholder="交代要做什么，支持粘贴截图或拖入文件…"
          ></textarea>

          <div class="composer-bar">
            <div class="composer-left">
              <span class="engine-pill mono">
                <span class="status-dot status-{activeTask.status}"></span>
                {cliShortLabel(activeTask.cli_type)}
              </span>

              <input
                type="file"
                multiple
                hidden
                bind:this={fileInputEl}
                onchange={handleFilePick}
              />
              <button
                class="composer-tool-btn"
                title="选择本地截图或文件（也支持直接拖入窗口或 Cmd+V 粘贴截图）"
                onclick={() => fileInputEl?.click()}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path
                    d="M11.8 6.4L7.1 11.1a2.3 2.3 0 0 1-3.25-3.25l5.4-5.4a1.55 1.55 0 0 1 2.2 2.2L6.2 9.9a.8.8 0 0 1-1.15-1.15l4.4-4.4"
                    stroke="currentColor"
                    stroke-width="1.3"
                    stroke-linecap="round"
                  />
                </svg>
                <span>附图</span>
              </button>

              <span class="composer-hint">Enter 发送 · Shift+Enter 换行</span>
            </div>

            <div class="composer-right">
              {#if activeTask.status === 'running'}
                <button
                  class="btn-circle btn-stop"
                  title="停止当前执行"
                  aria-label="停止"
                  onclick={handleStop}
                >
                  <svg viewBox="0 0 14 14" width="11" height="11" fill="currentColor">
                    <rect x="2.5" y="2.5" width="9" height="9" rx="1.6" />
                  </svg>
                </button>
              {:else}
                <button
                  class="btn-circle btn-send"
                  title="发送 (Enter)"
                  aria-label="发送"
                  disabled={!draftText.trim()}
                  onclick={handleSend}
                >
                  <svg viewBox="0 0 14 14" width="13" height="13" fill="none">
                    <path
                      d="M7 11.5V2.8M3.3 6.3L7 2.6l3.7 3.7"
                      stroke="currentColor"
                      stroke-width="1.65"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              {/if}
            </div>
          </div>
        </div>
      </footer>
    {:else}
      <!-- Clean Cursor 3.33 Onboarding State when 0 tasks exist -->
      <header class="topbar topbar-empty">
        <div class="topbar-left">
          {#if sidebarCollapsed}
            <button
              class="icon-btn"
              title="展开侧边栏 (Cmd+B)"
              aria-label="展开侧边栏"
              onclick={() => (sidebarCollapsed = false)}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" />
                <path d="M6 2.5v11" stroke="currentColor" stroke-width="1.3" />
              </svg>
            </button>
          {/if}
        </div>
        <div class="topbar-actions">
          <button
            class="icon-btn"
            title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            aria-label="切换明暗主题"
            onclick={toggleTheme}
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      <div class="welcome-stage">
        <div class="welcome-card">
          <h2 class="welcome-title">打开一个项目开始</h2>
          <p class="welcome-sub">
            选好本地目录和底层 CLI 引擎后直接用人话提需求；关闭任务会自动销毁对应进程，不留后台残留。
          </p>

          <div class="welcome-form">
            <div class="dir-row">
              <input
                type="text"
                class="mono dir-input"
                bind:value={newDir}
                placeholder="选择或拖入项目文件夹"
              />
              <button
                class="btn-browse"
                disabled={pickingDir}
                onclick={() => handlePickDirectory(false)}
              >
                {pickingDir ? '打开中…' : '选择文件夹…'}
              </button>
            </div>

            <div class="cli-grid">
              {#each clis.filter((c) => c.cli_type !== 'grok_build') as c}
                <button
                  class="cli-option {newCli === c.cli_type ? 'selected' : ''}"
                  disabled={!c.available}
                  onclick={() => (newCli = c.cli_type)}
                >
                  <span class="cli-opt-name">{c.label}</span>
                  <span class="cli-opt-mb mono">
                    {c.available ? `~${Math.round(c.baseline_cli_mb)}MB` : '未安装'}
                  </span>
                </button>
              {/each}
            </div>

            <button
              class="btn-primary welcome-start"
              disabled={creatingTask || !newDir.trim()}
              onclick={handleCreateTask}
            >
              {creatingTask ? '正在启动 CLI…' : '启动任务'}
            </button>
          </div>
        </div>
      </div>
    {/if}
  </main>
</div>

<style>
  .shell {
    display: flex;
    height: 100%;
    width: 100%;
    background: var(--bg-canvas);
  }

  /* Cursor 3.33 Glass Sidebar */
  .sidebar {
    width: 260px;
    flex-shrink: 0;
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    position: relative;
  }

  .sidebar-header {
    height: var(--chrome-height);
    padding: 0 10px 0 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--text-primary);
  }

  .brand-icon {
    color: var(--text-secondary);
  }

  .brand-name {
    font-weight: 600;
    font-size: 13.5px;
    letter-spacing: -0.01em;
  }

  .sidebar-header-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .icon-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .icon-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .sidebar-controls {
    padding: 4px 8px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex-shrink: 0;
  }

  .btn-new-agent {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 9px;
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 500;
  }

  .btn-new-agent:hover {
    background: var(--bg-surface-hover);
    border-color: var(--border-strong);
  }

  .shortcut {
    margin-left: auto;
    font-size: 11px;
    color: var(--text-faint);
  }

  .search-box {
    position: relative;
    display: flex;
    align-items: center;
  }

  .search-box input {
    width: 100%;
    padding: 5px 24px 5px 9px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-canvas);
    font-size: 12px;
    color: var(--text-primary);
  }

  .search-box input::placeholder {
    color: var(--text-faint);
  }

  .search-clear {
    position: absolute;
    right: 4px;
    border: none;
    background: transparent;
    padding: 0 5px;
    font-size: 13px;
    color: var(--text-muted);
  }

  .waiting-alert {
    width: 100%;
    padding: 6px 9px;
    border-radius: var(--radius-md);
    border: 1px solid var(--amber-border);
    background: var(--bg-approval);
    color: var(--amber);
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    font-weight: 500;
  }

  .waiting-left {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  /* New Task Form */
  .new-task-panel {
    margin: 0 8px 8px;
    padding: 10px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    display: flex;
    flex-direction: column;
    gap: 9px;
    flex-shrink: 0;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .field-label {
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .dir-row {
    display: flex;
    gap: 5px;
  }

  .dir-input,
  .text-input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-size: 12px;
  }

  .btn-browse {
    flex-shrink: 0;
    padding: 5px 9px;
    font-size: 12px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    color: var(--text-primary);
  }

  .cli-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 5px;
  }

  .cli-option {
    padding: 5px 6px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }

  .cli-option.selected {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--text-primary);
  }

  .cli-opt-name {
    font-size: 12px;
    font-weight: 500;
  }

  .cli-opt-mb {
    font-size: 10.5px;
    color: var(--text-muted);
  }

  .btn-launch {
    width: 100%;
    padding: 6px 10px;
    font-size: 12.5px;
    border-radius: var(--radius-md);
  }

  /* Grouped Task List */
  .task-list {
    flex: 1;
    overflow-y: auto;
    padding: 2px 8px 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .sidebar-empty {
    padding: 20px 8px;
    text-align: center;
    font-size: 12px;
    color: var(--text-faint);
  }

  .repo-section {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .repo-header {
    width: 100%;
    height: 24px;
    padding: 0 6px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    font-size: 11.5px;
    font-weight: 500;
  }

  .repo-header:hover {
    background: var(--bg-surface-hover);
    color: var(--text-secondary);
  }

  .repo-chevron {
    font-size: 10px;
    width: 10px;
    text-align: center;
  }

  .repo-name {
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .repo-count {
    font-size: 10.5px;
    color: var(--text-faint);
  }

  .repo-items {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .task-cell {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 7px 6px 9px;
    border-radius: var(--radius-md);
    cursor: pointer;
    position: relative;
  }

  .task-cell:hover {
    background: var(--bg-surface-hover);
  }

  .task-cell.active {
    background: var(--bg-active);
  }

  .task-cell-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .task-cell-title {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .task-cell-meta {
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .btn-close-task {
    opacity: 0;
    border: none;
    background: transparent;
    color: var(--text-muted);
    width: 20px;
    height: 20px;
    padding: 0;
    border-radius: 4px;
    font-size: 14px;
    line-height: 1;
    flex-shrink: 0;
  }

  .task-cell:hover .btn-close-task,
  .task-cell:focus-within .btn-close-task {
    opacity: 1;
  }

  .btn-close-task:hover {
    color: var(--red);
    background: var(--bg-error);
  }

  /* Status Dots */
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .status-idle {
    background: var(--green);
  }

  .status-running {
    background: var(--accent);
  }

  .status-waiting_approval {
    background: var(--amber);
  }

  .status-error {
    background: var(--red);
  }

  /* Compact Sidebar Footer */
  .sidebar-footer {
    height: 40px;
    padding: 0 10px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    position: relative;
  }

  .mem-pill {
    border: none;
    background: transparent;
    padding: 3px 6px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .mem-pill:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .mem-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--green);
  }

  .mem-sep {
    color: var(--text-faint);
  }

  .mem-saved {
    color: var(--green);
  }

  .metrics-popover {
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 46px;
    padding: 9px 10px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11.5px;
    color: var(--text-muted);
    z-index: 20;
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

  /* Main Pane */
  .main-pane {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
    position: relative;
  }

  .error-banner {
    padding: 8px 16px;
    background: var(--bg-error);
    border-bottom: 1px solid var(--red-border);
    color: var(--red);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 12.5px;
    flex-shrink: 0;
  }

  .error-text {
    flex: 1;
    word-break: break-word;
  }

  .error-close {
    border: none;
    background: transparent;
    color: var(--red);
    padding: 0 6px;
    font-size: 15px;
  }

  /* 40px Cursor Glass Topbar */
  .topbar {
    height: var(--chrome-height);
    padding: 0 14px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
  }

  .topbar-empty {
    border-bottom: none;
  }

  .topbar-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .pane-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pane-meta {
    font-size: 11.5px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .btn-top {
    padding: 3px 9px;
    font-size: 12px;
    border-radius: var(--radius-sm);
    border-color: var(--border);
    color: var(--text-secondary);
  }

  .btn-top.is-active {
    background: var(--bg-active);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .btn-top-preview {
    background: var(--bg-summary);
    border-color: var(--green-border);
    color: var(--green);
    font-weight: 500;
  }

  .btn-top-preview:hover {
    background: var(--green-solid);
    border-color: var(--green-solid);
    color: #ffffff;
  }

  .summary-drawer {
    padding: 8px 24px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-surface);
    font-size: 12.5px;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .summary-drawer-inner {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .summary-drawer-tag {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  /* Cursor 3.33 Floating Rounded Composer */
  .composer-wrap {
    padding: 8px 24px 16px;
    flex-shrink: 0;
  }

  .composer-box {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-xl);
    padding: 10px 12px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .composer-box:focus-within {
    border-color: var(--border-focus);
  }

  .composer-attachments {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-bottom: 2px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 11.5px;
  }

  .att-remove {
    border: none;
    background: transparent;
    padding: 0 2px;
    color: var(--text-muted);
    font-size: 13px;
    line-height: 1;
  }

  .att-remove:hover {
    color: var(--red);
    background: transparent;
  }

  .composer-box textarea {
    width: 100%;
    min-height: 44px;
    max-height: 200px;
    resize: none;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-primary);
    font-size: 14px;
    line-height: 1.5;
    padding: 2px 2px 4px;
  }

  .composer-box textarea::placeholder {
    color: var(--text-faint);
  }

  .composer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 2px;
  }

  .composer-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .engine-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 999px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 11.5px;
  }

  .composer-tool-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    border-color: transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: 12px;
  }

  .composer-tool-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .composer-hint {
    font-size: 11.5px;
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .composer-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .btn-circle {
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .btn-send {
    background: var(--send-bg);
    border-color: var(--send-bg);
    color: var(--send-fg);
  }

  .btn-send:hover:not(:disabled) {
    background: var(--send-hover);
    border-color: var(--send-hover);
    color: var(--send-fg);
  }

  .btn-stop {
    background: var(--red-solid);
    border-color: var(--red-solid);
    color: #ffffff;
  }

  .btn-stop:hover {
    background: var(--red-solid-hover);
    border-color: var(--red-solid-hover);
    color: #ffffff;
  }

  /* Welcome / Onboarding Stage */
  .welcome-stage {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .welcome-card {
    width: 100%;
    max-width: 480px;
    padding: 24px;
    border-radius: var(--radius-xl);
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .welcome-title {
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .welcome-sub {
    font-size: 13px;
    color: var(--text-muted);
    line-height: 1.55;
  }

  .welcome-form {
    margin-top: 6px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .welcome-start {
    padding: 8px 12px;
    font-size: 13px;
    border-radius: var(--radius-md);
  }
</style>
