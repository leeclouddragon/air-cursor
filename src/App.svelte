<script lang="ts">
  // 模块定位：极简两栏主界面（左栏任务与实时内存监控，右栏对话、授权确认与一键回滚），不持有全量历史数据。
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

  const CODEX_DESKTOP_BASELINE_MB = 1503; // Measured on M4 Pro macOS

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

  // UI toggles & inputs
  let showNewTaskForm = $state(false);
  let newDir = $state('~/codebase/my-app');
  let newTitle = $state('');
  let newCli = $state<CliType>('codex');

  let showSummaryDrawer = $state(false);
  let draftText = $state('');
  let pendingAttachments = $state<string[]>([]);

  let unlistenEvents: (() => void) | null = null;
  let unlistenDrop: (() => void) | null = null;
  let metricsTimer: number | null = null;
  let queuedEvents: TaskEventEnvelope[] = [];
  let rafHandle: number | null = null;

  const activeTask = $derived(
    tasks.find((t) => t.task_id === activeTaskId) ?? null
  );

  const waitingTasks = $derived(
    tasks.filter((t) => t.status === 'waiting_approval')
  );

  $effect(() => {
    const n = waitingTasks.length;
    document.title = n > 0 ? `(${n} 待确认) AirCursor` : 'AirCursor';
  });

  const savedPercent = $derived(
    Math.max(
      0,
      Math.round((1 - metrics.total_mb / CODEX_DESKTOP_BASELINE_MB) * 100)
    )
  );

  onMount(async () => {
    const [detectedClis, initialTasks, initialMetrics] = await Promise.all([
      ipc.detectClis(),
      ipc.listTasks(),
      ipc.getMetrics(),
    ]);
    clis = detectedClis;
    tasks = initialTasks;
    metrics = initialMetrics;

    const firstAvailable = detectedClis.find((c) => c.available);
    if (firstAvailable) newCli = firstAvailable.cli_type;

    if (initialTasks.length > 0) {
      await selectTask(initialTasks[0].task_id);
    }

    unlistenEvents = await ipc.onTaskEventsBatch(enqueueStreamBatch);
    unlistenDrop = await ipc.onFileDrop(handleNativeFileDrop);
    window.addEventListener('keydown', handleGlobalShortcuts);

    // Low-frequency 5s telemetry check (<= 0.1% CPU)
    metricsTimer = window.setInterval(async () => {
      metrics = await ipc.getMetrics();
    }, 5000);
  });

  onDestroy(() => {
    unlistenEvents?.();
    unlistenDrop?.();
    window.removeEventListener('keydown', handleGlobalShortcuts);
    if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
    if (metricsTimer !== null) window.clearInterval(metricsTimer);
  });

  async function refreshMetrics() {
    metrics = await ipc.getMetrics();
  }

  async function selectTask(taskId: string) {
    activeTaskId = taskId;
    showSummaryDrawer = false;
    const page = await ipc.getMessages(taskId, null, 80);
    items = page.items;
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
  }

  async function loadOlderMessages() {
    if (!activeTaskId || nextCursor === null) return;
    const page = await ipc.getMessages(activeTaskId, nextCursor, 80);
    items = [...page.items, ...items];
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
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
        const tIdx = existing.findIndex((x) => x.tool_id === payload.tool.tool_id);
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

  async function handleCreateTask() {
    if (!newDir.trim()) return;
    const created = await ipc.createTask(newDir, newCli, newTitle);
    tasks = [created, ...tasks];
    newTitle = '';
    showNewTaskForm = false;
    await selectTask(created.task_id);
    await refreshMetrics();
  }

  async function handleCloseTask(e: MouseEvent, taskId: string) {
    e.stopPropagation();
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
  }

  async function handleSend() {
    if (!activeTask || !draftText.trim()) return;
    const text = draftText.trim();
    const attach = [...pendingAttachments];
    draftText = '';
    pendingAttachments = [];

    const taskId = activeTask.task_id;
    if (ipc.isTauri) {
      // CLI events can arrive before the invoke resolves. Keep the user's place
      // without reading back assistant text that is also in the next IPC batch.
      const pendingId = crypto.randomUUID();
      items = [...items, {
        id: pendingId, seq: (items.at(-1)?.seq ?? 0) + 1, role: 'user',
        text, attachments: attach, created_at: Date.now(),
      }];
      try {
        const saved = await ipc.sendMessage(taskId, text, attach);
        if (activeTaskId === taskId) {
          items = items.map((item) => item.id === pendingId ? saved : item);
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
        throw error;
      }
      return;
    }

    await ipc.sendMessage(taskId, text, attach);
    const page = await ipc.getMessages(activeTask.task_id, null, 80);
    items = page.items;
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
  }

  async function handleApproval(approvalId: string, allow: boolean) {
    if (!activeTask) return;
    const idx = items.findIndex((m) => m.approval?.approval_id === approvalId);
    if (idx >= 0 && items[idx].approval) {
      items[idx] = {
        ...items[idx],
        approval: {
          ...items[idx].approval!,
          resolved: allow ? 'allowed' : 'denied',
        },
      };
    }
    await ipc.respondApproval(activeTask.task_id, approvalId, allow);
  }

  async function handleRollback() {
    if (!activeTask || !activeTask.can_rollback) return;
    const updated = await ipc.rollbackLastTurn(activeTask.task_id);
    tasks = tasks.map((t) => (t.task_id === updated.task_id ? updated : t));
    const page = await ipc.getMessages(updated.task_id, null, 80);
    items = page.items;
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
  }

  async function handleStressBenchmark() {
    if (!activeTask) return;
    ipc.injectBenchmarkMessages(activeTask.task_id, 2000);
    // Load full 2,000 items into virtual list to prove DOM node cap stays ~15-22!
    const page = await ipc.getMessages(activeTask.task_id, null, 2500);
    items = page.items;
    nextCursor = page.next_cursor;
    totalCount = page.total_count;
  }

  let fileInputEl: HTMLInputElement | undefined = $state();

  async function handleFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;
    for (const f of Array.from(files)) {
      const buf = new Uint8Array(await f.arrayBuffer());
      const savedPath = await ipc.saveClipboardAttachment(f.name, buf);
      pendingAttachments = [...pendingAttachments, savedPath];
    }
    input.value = '';
  }

  async function handlePaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      for (const f of Array.from(files)) {
        const buf = new Uint8Array(await f.arrayBuffer());
        const savedPath = await ipc.saveClipboardAttachment(
          f.name || 'paste.png',
          buf
        );
        pendingAttachments = [...pendingAttachments, savedPath];
      }
    }
  }

  function handleNativeFileDrop(paths: string[]) {
    if (paths.length === 0) return;
    // If creating a new task (or no task open yet), treat single non-extension path as project folder
    const first = paths[0];
    const looksLikeFile = /\.[a-zA-Z0-9]{1,8}$/.test(first.split('/').pop() || '');
    if ((showNewTaskForm || !activeTask) && !looksLikeFile) {
      newDir = first;
      showNewTaskForm = true;
      return;
    }
    if (activeTask) {
      pendingAttachments = [...pendingAttachments, ...paths];
    }
  }

  function handleGlobalShortcuts(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
      e.preventDefault();
      showNewTaskForm = !showNewTaskForm;
      return;
    }
    if (e.key.toLowerCase() === 'z' && e.shiftKey) {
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
  <!-- Left Sidebar: Open Tasks + Live Memory Footprint -->
  <aside class="sidebar">
    <div class="sidebar-top">
      <div class="brand">
        <span class="brand-name">AirCursor</span>
        <span class="brand-tag mono">MacBook Air</span>
      </div>
      <button
        class="btn-primary btn-new"
        title="新建任务 (Cmd+N，也可直接把项目文件夹拖进来)"
        onclick={() => (showNewTaskForm = !showNewTaskForm)}
      >
        {showNewTaskForm ? '取消' : '+ 新任务'}
      </button>
    </div>

    {#if waitingTasks.length > 0}
      <button
        class="waiting-alert"
        onclick={() => selectTask(waitingTasks[0].task_id)}
      >
        <span>● {waitingTasks.length} 个任务正等你点允许</span>
        <span class="mono">切过去 →</span>
      </button>
    {/if}

    {#if showNewTaskForm}
      <div class="new-task-panel">
        <label class="field-label">
          项目目录
          <input
            type="text"
            class="mono"
            bind:value={newDir}
            placeholder="~/codebase/my-project"
          />
        </label>
        <label class="field-label">
          任务简述（可选）
          <input
            type="text"
            bind:value={newTitle}
            placeholder="例如：首页改版"
          />
        </label>
        <label class="field-label">
          底层 CLI 引擎
          <select bind:value={newCli}>
            {#each clis as c}
              <option value={c.cli_type} disabled={!c.available}>
                {c.label} (~{c.baseline_cli_mb}MB){c.available ? '' : ' [未安装]'}
              </option>
            {/each}
          </select>
        </label>
        <button class="btn-primary" onclick={handleCreateTask}>启动任务</button>
      </div>
    {/if}

    <div class="task-list">
      {#each tasks as task (task.task_id)}
        <div
          class="task-item {task.task_id === activeTaskId ? 'active' : ''}"
          role="button"
          tabindex="0"
          onclick={() => selectTask(task.task_id)}
          onkeydown={(e) => e.key === 'Enter' && selectTask(task.task_id)}
        >
          <div class="task-row-1">
            <span class="status-dot status-{task.status}" title={statusLabel(task.status)}></span>
            <span class="task-title">{task.title}</span>
            <button
              class="btn-close-task"
              title="关闭任务并销毁对应 CLI 进程"
              onclick={(e) => handleCloseTask(e, task.task_id)}
            >
              ×
            </button>
          </div>
          <div class="task-row-2 mono">
            <span class="cli-pill">{task.cli_type}</span>
            <span class="dir-text">{task.project_dir}</span>
          </div>
        </div>
      {/each}
    </div>

    <!-- Real-time Footprint & DOM Cap Telemetry -->
    <footer class="telemetry mono">
      <div class="tele-row tele-strong">
        <span>总物理内存</span>
        <span class="tele-green">{metrics.total_mb} MB</span>
      </div>
      <div class="tele-row">
        <span>壳 {metrics.app_mb}M + CLI({metrics.active_clis}) {metrics.cli_mb}M</span>
      </div>
      <div class="tele-row">
        <span>对比 Codex 桌面端 1503M</span>
        <span class="tele-green">省 {savedPercent}%</span>
      </div>
      <div class="tele-row">
        <span>虚拟列表挂载节点</span>
        <span>{mountedDomRows} / {totalCount || items.length}</span>
      </div>
    </footer>
  </aside>

  <!-- Right Main Console -->
  <main class="main-pane">
    {#if activeTask}
      <header class="topbar">
        <div class="topbar-left">
          <h1 class="pane-title">{activeTask.title}</h1>
          <span class="pane-meta mono">
            {activeTask.cli_type} · {activeTask.project_dir} · {statusLabel(activeTask.status)}
          </span>
        </div>

        <div class="topbar-actions">
          {#if !ipc.isTauri}
            <button
              class="mono"
              title="注入 2000 条消息测试虚拟列表内存与帧率"
              onclick={handleStressBenchmark}
            >
              压测 +2000 条
            </button>
          {/if}

          <button
            onclick={() => (showSummaryDrawer = !showSummaryDrawer)}
            disabled={!activeTask.last_summary}
          >
            改了什么
          </button>

          <button
            onclick={handleRollback}
            disabled={!activeTask.can_rollback || activeTask.status === 'running'}
          >
            退回上一版
          </button>

          <button
            class="btn-primary"
            disabled={!activeTask.preview_url}
            onclick={() =>
              activeTask?.preview_url && ipc.openExternalUrl(activeTask.preview_url)}
          >
            打开预览 ↗
          </button>
        </div>
      </header>

      {#if showSummaryDrawer && activeTask.last_summary}
        <section class="summary-drawer">
          <strong>本轮人话总结：</strong>{activeTask.last_summary}
        </section>
      {/if}

      <VirtualMessageList
        {items}
        hasOlder={nextCursor !== null}
        onLoadOlder={loadOlderMessages}
        onApprove={handleApproval}
        onOpenPreview={(url) => ipc.openExternalUrl(url)}
        onMountedCountChange={(n) => (mountedDomRows = n)}
      />

      <footer class="composer">
        {#if pendingAttachments.length > 0}
          <div class="composer-attachments">
            {#each pendingAttachments as att, idx}
              <span class="att-pill mono">
                {att}
                <button
                  class="att-remove"
                  onclick={() =>
                    (pendingAttachments = pendingAttachments.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </span>
            {/each}
          </div>
        {/if}

        <div class="composer-row">
          <textarea
            rows="2"
            bind:value={draftText}
            onpaste={handlePaste}
            onkeydown={handleKeydown}
            placeholder="直接说要改什么（支持 Ctrl/Cmd+V 粘贴截图，Enter 发送，Shift+Enter 换行）"
          ></textarea>

          <div class="composer-btns">
            <input
              type="file"
              multiple
              hidden
              bind:this={fileInputEl}
              onchange={handleFilePick}
            />
            <button
              title="选择本地截图或文件（也支持直接拖入窗口或 Cmd+V 粘贴截图）"
              onclick={() => fileInputEl?.click()}
            >
              + 附图
            </button>

            {#if activeTask.status === 'running'}
              <button
                class="btn-danger"
                onclick={() => activeTask && ipc.stopTask(activeTask.task_id)}
              >
                停止
              </button>
            {:else}
              <button
                class="btn-primary"
                disabled={!draftText.trim()}
                onclick={handleSend}
              >
                发送
              </button>
            {/if}
          </div>
        </div>
      </footer>
    {:else}
      <div class="no-task">
        <p>左侧点击“+ 新任务”选一个目录即可开始。</p>
      </div>
    {/if}
  </main>
</div>

<style>
  .shell {
    display: flex;
    height: 100%;
    width: 100%;
  }

  .sidebar {
    width: 260px;
    flex-shrink: 0;
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
  }

  .sidebar-top {
    padding: 12px;
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .brand {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }

  .brand-name {
    font-weight: 700;
    font-size: 15px;
    letter-spacing: -0.01em;
  }

  .brand-tag {
    font-size: 10.5px;
    color: var(--text-muted);
  }

  .btn-new {
    padding: 4px 9px;
    font-size: 12px;
  }

  .waiting-alert {
    margin: 8px 8px 0;
    padding: 6px 9px;
    border-radius: 6px;
    border: 1px solid #92400e;
    background: var(--bg-approval);
    color: #fbbf24;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    font-weight: 500;
  }

  .new-task-panel {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .field-label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .field-label input,
  .field-label select {
    padding: 5px 7px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--bg-root);
  }

  .task-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .task-item {
    padding: 8px 9px;
    border-radius: 6px;
    border: 1px solid transparent;
    cursor: pointer;
  }

  .task-item:hover {
    background: var(--bg-surface);
  }

  .task-item.active {
    background: var(--bg-surface);
    border-color: var(--border-strong);
  }

  .task-row-1 {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 4px;
  }

  .task-title {
    flex: 1;
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .btn-close-task {
    border: none;
    background: transparent;
    color: var(--text-muted);
    padding: 0 4px;
    font-size: 14px;
    line-height: 1;
  }

  .btn-close-task:hover {
    color: var(--red);
    background: transparent;
  }

  .task-row-2 {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-muted);
    font-size: 11px;
  }

  .cli-pill {
    padding: 1px 5px;
    border-radius: 3px;
    background: var(--bg-root);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }

  .dir-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .status-running {
    background: var(--green);
  }

  .status-waiting_approval {
    background: var(--amber);
  }

  .status-idle {
    background: #64748b;
  }

  .status-error {
    background: var(--red);
  }

  .telemetry {
    padding: 10px 12px;
    border-top: 1px solid var(--border);
    background: var(--bg-root);
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11px;
    color: var(--text-muted);
  }

  .tele-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .tele-strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .tele-green {
    color: var(--green);
  }

  .main-pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .topbar {
    padding: 10px 18px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-sidebar);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }

  .topbar-left {
    min-width: 0;
  }

  .pane-title {
    font-size: 14.5px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pane-meta {
    color: var(--text-muted);
    font-size: 11.5px;
  }

  .topbar-actions {
    display: flex;
    gap: 7px;
    flex-shrink: 0;
  }

  .summary-drawer {
    padding: 9px 18px;
    background: #101f17;
    border-bottom: 1px solid #1e3a2a;
    color: #bbf7d0;
    font-size: 12.5px;
  }

  .composer {
    padding: 10px 18px 12px;
    border-top: 1px solid var(--border);
    background: var(--bg-sidebar);
  }

  .composer-attachments {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 7px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }

  .att-remove {
    border: none;
    background: transparent;
    padding: 0 2px;
    color: var(--text-muted);
  }

  .composer-row {
    display: flex;
    gap: 8px;
    align-items: flex-end;
  }

  .composer-row textarea {
    flex: 1;
    resize: none;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-root);
    outline: none;
  }

  .composer-row textarea:focus {
    border-color: var(--accent);
  }

  .composer-btns {
    display: flex;
    gap: 6px;
  }

  .no-task {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
</style>
