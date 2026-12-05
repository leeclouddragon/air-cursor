<script lang="ts">
  // 模块定位：Cursor 3.33 × Codex 风格动态高度虚拟滚动对话流。
  // 无论历史消息几千条，真实挂载 DOM 节点始终锁在 ~20 个以内；AI 正文无外框平铺，工具步骤按 Codex 时间轨折叠。
  import { onDestroy, onMount, tick } from 'svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import type { ChatItem, ToolActivityCard } from './types';

  interface Props {
    items: ChatItem[];
    hasOlder: boolean;
    taskTitle?: string;
    projectDir?: string;
    isRunning?: boolean;
    canRollback?: boolean;
    onLoadOlder: () => void;
    onApprove: (approvalId: string, allow: boolean) => void;
    onOpenPreview: (url: string) => void;
    onRollback?: () => void;
    onQuickPrompt?: (prompt: string) => void;
    onMountedCountChange?: (count: number) => void;
  }

  let {
    items,
    hasOlder,
    taskTitle = '',
    projectDir = '',
    isRunning = false,
    canRollback = false,
    onLoadOlder,
    onApprove,
    onOpenPreview,
    onRollback,
    onQuickPrompt,
    onMountedCountChange,
  }: Props = $props();

  const DEFAULT_HEIGHT = 112;
  const OVERSCAN = 5;

  const QUICK_PROMPTS = [
    '先帮我快速看下这个项目的结构，用人话告诉我现在有什么功能',
    '检查一下当前项目有没有报错或跑不起来的地方，顺手修好',
    '帮我启动本地开发预览，把能直接打开的网址发给我',
  ];

  let viewportEl: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  let viewportHeight = $state(640);
  let stickToBottom = $state(true);
  let expandedGroups = $state<Record<string, boolean>>({});
  let expandedTools = $state<Record<string, boolean>>({});
  let expandedFiles = $state<Record<string, boolean>>({});
  let heightVersion = $state(0);

  const measuredHeights = new Map<string, number>();
  const elementToId = new WeakMap<Element, string>();
  let resizeObserver: ResizeObserver | null = null;

  onMount(() => {
    resizeObserver = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const id = elementToId.get(entry.target);
        if (!id) continue;
        const h = Math.ceil(
          entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        );
        if (h > 0 && measuredHeights.get(id) !== h) {
          measuredHeights.set(id, h);
          changed = true;
        }
      }
      if (changed) {
        heightVersion++;
        if (stickToBottom && viewportEl) {
          viewportEl.scrollTop = viewportEl.scrollHeight;
        }
      }
    });

    if (viewportEl) {
      viewportHeight = viewportEl.clientHeight || 640;
    }
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
  });

  function measureRow(node: HTMLElement, id: string) {
    elementToId.set(node, id);
    resizeObserver?.observe(node);
    return {
      update(newId: string) {
        elementToId.set(node, newId);
      },
      destroy() {
        resizeObserver?.unobserve(node);
      },
    };
  }

  const layout = $derived.by(() => {
    void heightVersion;
    const count = items.length;
    const offsets = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const h = measuredHeights.get(items[i].id) ?? DEFAULT_HEIGHT;
      offsets[i + 1] = offsets[i] + h;
    }
    return {
      offsets,
      totalHeight: offsets[count] ?? 0,
    };
  });

  function lowerBound(offsets: Float64Array, target: number): number {
    let lo = 0;
    let hi = offsets.length - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] < target) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return Math.max(0, lo);
  }

  const visibleRange = $derived.by(() => {
    const count = items.length;
    if (count === 0) return { start: 0, end: 0 };
    const { offsets } = layout;
    const rawStart = lowerBound(offsets, scrollTop);
    const maxY = scrollTop + viewportHeight;
    let rawEnd = rawStart;
    while (rawEnd < count && offsets[rawEnd] < maxY) {
      rawEnd++;
    }
    const start = Math.max(0, rawStart - OVERSCAN);
    const end = Math.min(count, rawEnd + OVERSCAN);
    return { start, end };
  });

  const visibleItems = $derived(
    items.slice(visibleRange.start, visibleRange.end)
  );
  const topSpacer = $derived(layout.offsets[visibleRange.start] ?? 0);
  const bottomSpacer = $derived(
    Math.max(0, layout.totalHeight - (layout.offsets[visibleRange.end] ?? 0))
  );
  const lastAssistantId = $derived.by(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].role === 'assistant') return items[i].id;
    }
    return null;
  });

  $effect(() => {
    onMountedCountChange?.(visibleItems.length);
  });

  // Auto-follow bottom when new messages or streaming deltas arrive
  $effect(() => {
    const len = items.length;
    const lastTextLen = len > 0 ? items[len - 1].text.length : 0;
    const lastToolsLen = len > 0 ? (items[len - 1].tools?.length ?? 0) : 0;
    void lastTextLen;
    void lastToolsLen;
    if (stickToBottom && viewportEl) {
      tick().then(() => {
        if (viewportEl && stickToBottom) {
          viewportEl.scrollTop = viewportEl.scrollHeight;
        }
      });
    }
  });

  function handleScroll(e: Event) {
    const el = e.currentTarget as HTMLDivElement;
    scrollTop = el.scrollTop;
    viewportHeight = el.clientHeight;
    const distanceToBottom = el.scrollHeight - (el.scrollTop + el.clientHeight);
    stickToBottom = distanceToBottom < 72;

    if (el.scrollTop < 80 && hasOlder) {
      onLoadOlder();
    }
  }

  function scrollToBottom() {
    if (!viewportEl) return;
    stickToBottom = true;
    viewportEl.scrollTop = viewportEl.scrollHeight;
  }

  function isGroupOpen(itemId: string, tools: ToolActivityCard[]): boolean {
    if (itemId in expandedGroups) return expandedGroups[itemId];
    return tools.some((t) => t.status === 'running' || t.status === 'failed');
  }

  function toggleGroup(itemId: string, tools: ToolActivityCard[]) {
    expandedGroups[itemId] = !isGroupOpen(itemId, tools);
  }

  function toggleTool(toolId: string) {
    expandedTools[toolId] = !expandedTools[toolId];
  }

  function toggleFiles(itemId: string) {
    expandedFiles[itemId] = !expandedFiles[itemId];
  }

  function basename(p: string): string {
    const clean = p.replace(/\/+$/, '');
    const parts = clean.split('/');
    return parts[parts.length - 1] || p;
  }

  function groupSummary(tools: ToolActivityCard[]): string {
    const running = tools.find((t) => t.status === 'running');
    if (running) return running.action_label;
    const failed = tools.filter((t) => t.status === 'failed').length;
    if (tools.length === 1) return tools[0].action_label;
    if (failed > 0) return `执行了 ${tools.length} 个步骤（${failed} 项异常）`;
    return `已完成 ${tools.length} 个执行步骤`;
  }

  function groupStatus(tools: ToolActivityCard[]): 'running' | 'done' | 'failed' {
    if (tools.some((t) => t.status === 'running')) return 'running';
    if (tools.some((t) => t.status === 'failed')) return 'failed';
    return 'done';
  }
</script>

<div class="stream-host">
  <div class="viewport" bind:this={viewportEl} onscroll={handleScroll}>
    <div class="stream-col">
      {#if hasOlder}
        <div class="older-bar">
          <button class="btn-older" onclick={onLoadOlder}>加载更早记录</button>
        </div>
      {/if}

      {#if items.length === 0}
        <div class="empty-state">
          {#if projectDir}
            <span class="empty-dir mono" title={projectDir}>
              {basename(projectDir)}
            </span>
          {/if}
          <h2 class="empty-title">{taskTitle || '开始一个新的任务'}</h2>
          <p class="empty-sub">
            直接用人话交代要改什么，支持粘贴截图或拖入参考文件；每轮改动都会自动留快照，随时可以退回。
          </p>

          {#if onQuickPrompt}
            <div class="quick-prompts">
              {#each QUICK_PROMPTS as prompt}
                <button
                  class="quick-chip"
                  onclick={() => onQuickPrompt?.(prompt)}
                >
                  <span>{prompt}</span>
                  <span class="quick-arrow">↗</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div style="height: {topSpacer}px" aria-hidden="true"></div>

        {#each visibleItems as item (item.id)}
          <div class="row-wrap" use:measureRow={item.id}>
            {#if item.role === 'user'}
              <!-- Cursor 3.33 Glass opposed-inset filled user bubble -->
              <div class="user-row">
                <div class="user-bubble">
                  {#if item.attachments && item.attachments.length > 0}
                    <div class="attach-list">
                      {#each item.attachments as file}
                        <span class="attach-chip mono" title={file}>
                          {basename(file)}
                        </span>
                      {/each}
                    </div>
                  {/if}
                  <div class="user-text">{item.text}</div>
                </div>
              </div>
            {:else if item.role === 'system'}
              <div class="sys-row">
                <div class="sys-pill">{item.text}</div>
              </div>
            {:else}
              <!-- Codex × Cursor unboxed assistant turn -->
              <article class="assistant-turn">
                {#if item.tools && item.tools.length > 0}
                  {@const open = isGroupOpen(item.id, item.tools)}
                  {@const gStatus = groupStatus(item.tools)}
                  <div class="activity-group">
                    <button
                      class="activity-toggle"
                      onclick={() => toggleGroup(item.id, item.tools!)}
                    >
                      <span class="dot dot-{gStatus}"></span>
                      <span class="activity-title">{groupSummary(item.tools)}</span>
                      <span class="activity-chevron">{open ? '▾' : '▸'}</span>
                    </button>

                    {#if open}
                      <div class="activity-rail">
                        {#each item.tools as tool (tool.tool_id)}
                          <div class="rail-item">
                            <button
                              class="rail-btn"
                              onclick={() => toggleTool(tool.tool_id)}
                            >
                              <span class="rail-dot dot-{tool.status}"></span>
                              <span class="rail-label">{tool.action_label}</span>
                              {#if tool.tail_lines.length > 0}
                                <span class="rail-hint mono">
                                  {expandedTools[tool.tool_id] ? '收起' : `${tool.tail_lines.length} 行`}
                                </span>
                              {/if}
                            </button>
                            {#if expandedTools[tool.tool_id] && tool.tail_lines.length > 0}
                              <pre class="rail-log mono">{tool.tail_lines.join('\n')}</pre>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.text}
                  <div class="assistant-prose">
                    <LiteMarkdown text={item.text} />
                  </div>
                {:else if isRunning && item.id === lastAssistantId}
                  <div class="thinking-hint">正在处理…</div>
                {/if}

                {#if item.approval}
                  <div class="approval-card">
                    <div class="approval-head">
                      <span class="approval-badge">需要确认</span>
                      <span class="approval-reason">{item.approval.reason}</span>
                    </div>
                    <code class="approval-cmd mono">{item.approval.command}</code>
                    {#if item.approval.resolved === 'pending'}
                      <div class="approval-actions">
                        <button
                          class="btn-allow btn-sm"
                          onclick={() => onApprove(item.approval!.approval_id, true)}
                        >
                          允许执行
                        </button>
                        <button
                          class="btn-danger btn-sm"
                          onclick={() => onApprove(item.approval!.approval_id, false)}
                        >
                          拒绝
                        </button>
                      </div>
                    {:else}
                      <div class="approval-resolved mono">
                        {item.approval.resolved === 'allowed' ? '✓ 已允许执行' : '× 已拒绝'}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.turn_summary}
                  {@const filesOpen = Boolean(expandedFiles[item.id])}
                  <div class="summary-bar">
                    <div class="summary-top">
                      <button
                        class="summary-files-btn"
                        onclick={() => toggleFiles(item.id)}
                        disabled={item.turn_summary.changed_files.length === 0}
                      >
                        <span class="dot dot-done"></span>
                        <span class="summary-count">
                          改动 {item.turn_summary.changed_files.length} 个文件
                        </span>
                        {#if item.turn_summary.changed_files.length > 0}
                          <span class="activity-chevron">{filesOpen ? '▾' : '▸'}</span>
                        {/if}
                      </button>

                      <div class="summary-actions">
                        {#if canRollback && onRollback && item.id === lastAssistantId && !isRunning}
                          <button class="btn-subtle btn-sm" onclick={onRollback}>
                            退回这轮
                          </button>
                        {/if}
                        {#if item.turn_summary.preview_url}
                          <button
                            class="btn-preview btn-sm"
                            onclick={() => onOpenPreview(item.turn_summary!.preview_url!)}
                          >
                            打开预览 ↗
                          </button>
                        {/if}
                      </div>
                    </div>

                    {#if item.turn_summary.plain_summary}
                      <div class="summary-text">{item.turn_summary.plain_summary}</div>
                    {/if}

                    {#if filesOpen && item.turn_summary.changed_files.length > 0}
                      <div class="file-list mono">
                        {#each item.turn_summary.changed_files as file}
                          <div class="file-row" title={file.path}>
                            <span class="file-mark">M</span>
                            <span class="file-path">{file.path}</span>
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}
              </article>
            {/if}
          </div>
        {/each}

        <div style="height: {bottomSpacer}px" aria-hidden="true"></div>
      {/if}
    </div>
  </div>

  {#if !stickToBottom && items.length > 0}
    <button class="jump-bottom" onclick={scrollToBottom}>
      ↓ 回到底部
    </button>
  {/if}
</div>

<style>
  .stream-host {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .viewport {
    flex: 1;
    overflow-y: auto;
    padding: 20px 24px 16px;
    contain: strict;
  }

  .stream-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
  }

  .older-bar {
    display: flex;
    justify-content: center;
    padding-bottom: 14px;
  }

  .btn-older {
    font-size: 12px;
    padding: 3px 12px;
    border-radius: 999px;
    color: var(--text-muted);
  }

  /* Empty state */
  .empty-state {
    max-width: 560px;
    margin: 72px auto 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .empty-dir {
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 11.5px;
  }

  .empty-title {
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .empty-sub {
    font-size: 13.5px;
    color: var(--text-muted);
    line-height: 1.6;
  }

  .quick-prompts {
    margin-top: 10px;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .quick-chip {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 9px 12px;
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    text-align: left;
    font-size: 13px;
  }

  .quick-chip:hover {
    background: var(--bg-surface-hover);
    border-color: var(--border-strong);
    color: var(--text-primary);
  }

  .quick-arrow {
    color: var(--text-faint);
    flex-shrink: 0;
  }

  .row-wrap {
    padding-bottom: 18px;
  }

  /* User message: Cursor Glass opposed-inset bubble */
  .user-row {
    display: flex;
    justify-content: flex-end;
    padding-left: 48px;
  }

  .user-bubble {
    max-width: 100%;
    width: fit-content;
    background: var(--bg-user-bubble);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 9px 13px;
    color: var(--text-primary);
  }

  .user-text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 14px;
    line-height: 1.55;
  }

  .attach-list {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-bottom: 6px;
  }

  .attach-chip {
    padding: 1px 7px;
    border-radius: 4px;
    background: var(--bg-canvas);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 11.5px;
  }

  /* System notice */
  .sys-row {
    display: flex;
    justify-content: center;
  }

  .sys-pill {
    max-width: 100%;
    padding: 6px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-error);
    border: 1px solid var(--red-border);
    color: var(--red);
    font-size: 12.5px;
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* Assistant unboxed turn */
  .assistant-turn {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  /* Codex-style collapsible activity rail */
  .activity-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .activity-toggle {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 3px 8px 3px 4px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    font-size: 12.5px;
  }

  .activity-toggle:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .activity-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 660px;
  }

  .activity-chevron {
    font-size: 11px;
    color: var(--text-faint);
  }

  .activity-rail {
    margin-left: 7px;
    padding-left: 14px;
    border-left: 1px solid var(--rail);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .rail-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .rail-btn {
    width: 100%;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    text-align: left;
    color: var(--text-secondary);
    font-size: 12.5px;
  }

  .rail-btn:hover {
    background: var(--bg-surface-hover);
  }

  .rail-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .rail-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rail-hint {
    color: var(--text-faint);
    font-size: 11px;
    flex-shrink: 0;
  }

  .rail-log {
    margin: 0 0 4px 14px;
    padding: 6px 9px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-code);
    color: var(--text-muted);
    font-size: 11.5px;
    line-height: 1.5;
    overflow-x: auto;
    white-space: pre-wrap;
  }

  .assistant-prose {
    padding: 0 2px;
  }

  .thinking-hint {
    font-size: 13px;
    color: var(--text-muted);
    padding: 2px;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-running {
    background: var(--accent);
  }

  .dot-done {
    background: var(--green);
  }

  .dot-failed {
    background: var(--red);
  }

  /* Approval card */
  .approval-card {
    margin-top: 2px;
    padding: 11px 13px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--amber-border);
    background: var(--bg-approval);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .approval-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }

  .approval-badge {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--amber);
    flex-shrink: 0;
  }

  .approval-reason {
    font-size: 13px;
    color: var(--text-primary);
  }

  .approval-cmd {
    display: block;
    padding: 7px 10px;
    border-radius: var(--radius-md);
    background: var(--bg-code);
    border: 1px solid var(--border);
    color: var(--text-primary);
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }

  .approval-actions {
    display: flex;
    gap: 8px;
  }

  .approval-resolved {
    font-size: 12px;
    color: var(--text-muted);
  }

  /* Codex-style turn summary / changed files bar */
  .summary-bar {
    margin-top: 2px;
    padding: 9px 11px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .summary-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .summary-files-btn {
    border: none;
    background: transparent;
    padding: 2px 6px 2px 2px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text-primary);
  }

  .summary-files-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .summary-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .summary-text {
    font-size: 12.5px;
    color: var(--text-secondary);
    line-height: 1.5;
    padding-left: 2px;
  }

  .file-list {
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .file-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .file-mark {
    color: var(--amber);
    font-weight: 600;
  }

  .file-path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .btn-sm {
    padding: 3px 9px;
    font-size: 12px;
    border-radius: var(--radius-sm);
  }

  .btn-subtle {
    background: transparent;
    border-color: var(--border);
    color: var(--text-secondary);
  }

  .btn-preview {
    background: var(--bg-summary);
    border-color: var(--green-border);
    color: var(--green);
    font-weight: 500;
  }

  .btn-preview:hover {
    background: var(--green-solid);
    border-color: var(--green-solid);
    color: #ffffff;
  }

  .jump-bottom {
    position: absolute;
    bottom: 12px;
    left: 50%;
    transform: translateX(-50%);
    padding: 4px 12px;
    border-radius: 999px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    font-size: 12px;
  }

  .jump-bottom:hover {
    background: var(--bg-surface-hover);
  }
</style>
