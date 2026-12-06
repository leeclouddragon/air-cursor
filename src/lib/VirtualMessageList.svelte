<script lang="ts">
  // 模块定位：Cursor 3.33 居中无框画布 × Codex 折叠活动轨虚拟滚动消息流。
  import { onDestroy, onMount, tick } from 'svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n } from './i18n.svelte';
  import type { ChatItem, ToolActivityCard } from './types';

  interface Props {
    items: ChatItem[];
    hasOlder: boolean;
    taskTitle?: string;
    projectDir?: string;
    createdAt?: number;
    isRunning?: boolean;
    canRollback?: boolean;
    onLoadOlder: () => void;
    onApprove: (approvalId: string, allow: boolean) => void;
    onOpenPreview: (url: string) => void;
    onOpenLocalPath?: (path: string) => void;
    onLoadFileDiff?: (snapshotId: string, filePath: string) => Promise<string>;
    onRollback?: () => void;
    onQuickPrompt?: (prompt: string) => void;
    onMountedCountChange?: (count: number) => void;
  }

  let {
    items,
    hasOlder,
    taskTitle = '',
    projectDir = '',
    createdAt = Date.now(),
    isRunning = false,
    canRollback = false,
    onLoadOlder,
    onApprove,
    onOpenPreview,
    onOpenLocalPath,
    onLoadFileDiff,
    onRollback,
    onQuickPrompt,
    onMountedCountChange,
  }: Props = $props();

  const DEFAULT_HEIGHT = 112;
  const OVERSCAN = 5;

  let viewportEl: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  let viewportHeight = $state(640);
  let stickToBottom = $state(true);
  let showJumpBottom = $state(false);
  let expandedThinking = $state<Record<string, boolean>>({});
  let expandedGroups = $state<Record<string, boolean>>({});
  let expandedTools = $state<Record<string, boolean>>({});
  let expandedFiles = $state<Record<string, boolean>>({});
  let openDiffs = $state<Record<string, { loading: boolean; text?: string; error?: string }>>({});
  let copiedMsgId = $state<string | null>(null);
  let heightVersion = $state(0);

  async function copyMessage(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedMsgId = id;
      window.setTimeout(() => {
        if (copiedMsgId === id) copiedMsgId = null;
      }, 1400);
    } catch {
      // ignore
    }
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

  function formatShortClock(ts: number): string {
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(ts));
    } catch {
      return '';
    }
  }

  const measuredHeights = new Map<string, number>();
  const elementToId = new WeakMap<Element, string>();
  let resizeObserver: ResizeObserver | null = null;
  let viewportObserver: ResizeObserver | null = null;
  let pendingHeightRaf: number | null = null;
  let pendingScrollRaf: number | null = null;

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
      if (changed && pendingHeightRaf === null) {
        pendingHeightRaf = window.requestAnimationFrame(() => {
          pendingHeightRaf = null;
          heightVersion++;
          if (stickToBottom && viewportEl) {
            viewportEl.scrollTop = viewportEl.scrollHeight;
          }
        });
      }
    });

    if (viewportEl) {
      viewportHeight = viewportEl.clientHeight || 640;
      viewportObserver = new ResizeObserver((entries) => {
        const h = entries[0]?.contentRect.height;
        if (h && Math.abs(h - viewportHeight) > 1) {
          viewportHeight = h;
        }
      });
      viewportObserver.observe(viewportEl);
    }
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
    viewportObserver?.disconnect();
    if (pendingHeightRaf !== null) window.cancelAnimationFrame(pendingHeightRaf);
    if (pendingScrollRaf !== null) window.cancelAnimationFrame(pendingScrollRaf);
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
    if (pendingScrollRaf !== null) return;
    pendingScrollRaf = window.requestAnimationFrame(() => {
      pendingScrollRaf = null;
      scrollTop = el.scrollTop;
      const distanceToBottom = el.scrollHeight - (el.scrollTop + el.clientHeight);
      stickToBottom = distanceToBottom < 72;
      showJumpBottom = distanceToBottom > 180;

      if (el.scrollTop < 80 && hasOlder) {
        onLoadOlder();
      }
    });
  }

  function scrollToBottom() {
    if (!viewportEl) return;
    stickToBottom = true;
    showJumpBottom = false;
    viewportEl.scrollTop = viewportEl.scrollHeight;
  }

  function isThinkingOpen(item: ChatItem): boolean {
    if (item.id in expandedThinking) return expandedThinking[item.id];
    return isRunning && item.id === lastAssistantId && !item.text;
  }

  function toggleThinking(item: ChatItem) {
    expandedThinking[item.id] = !isThinkingOpen(item);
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

  async function toggleFileDiff(itemId: string, snapshotId: string | null, filePath: string) {
    const key = `${itemId}:${filePath}`;
    if (key in openDiffs) {
      const next = { ...openDiffs };
      delete next[key];
      openDiffs = next;
      return;
    }
    if (!snapshotId || !onLoadFileDiff) return;
    openDiffs = { ...openDiffs, [key]: { loading: true } };
    try {
      const diffText = await onLoadFileDiff(snapshotId, filePath);
      openDiffs = {
        ...openDiffs,
        [key]: { loading: false, text: diffText || i18n.t.noTextDiff },
      };
    } catch (err) {
      openDiffs = {
        ...openDiffs,
        [key]: {
          loading: false,
          error: typeof err === 'string' ? err : err instanceof Error ? err.message : i18n.t.failedDiff,
        },
      };
    }
  }

  function basename(p: string): string {
    const clean = p.replace(/\/+$/, '');
    const parts = clean.split('/');
    return parts[parts.length - 1] || p;
  }

  function shortPath(dir: string): string {
    return dir.replace(/^\/Users\/[^/]+/, '~');
  }

  function formatDateStamp(ts: number): string {
    try {
      return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(ts));
    } catch {
      return '';
    }
  }

  function groupSummary(tools: ToolActivityCard[]): string {
    const running = tools.find((t) => t.status === 'running');
    if (running) return running.action_label;
    const failed = tools.filter((t) => t.status === 'failed').length;
    if (tools.length === 1) return tools[0].action_label;
    return i18n.t.stepsRunning(tools.length, failed);
  }

  function normalizeThinking(raw: string): string {
    return raw.replace(/\*\*\*\*/g, '**\n\n**');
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
      <!-- Cursor 3.33 Centered Project Hero Header -->
      {#if !hasOlder}
        <section class="thread-hero">
          <div class="hero-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none">
              <path d="M7 18V12M12 18V6M17 18V10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            </svg>
          </div>
          <h2 class="hero-title">{taskTitle || basename(projectDir) || 'New Chat'}</h2>
          {#if projectDir}
            {#if onOpenLocalPath}
              <button
                class="hero-sub hero-sub-btn mono"
                title={i18n.t.openInFinder}
                onclick={() => onOpenLocalPath?.(projectDir)}
              >
                {shortPath(projectDir)}
              </button>
            {:else}
              <p class="hero-sub mono">{shortPath(projectDir)}</p>
            {/if}
          {/if}
          <div class="hero-divider">
            <span class="divider-line"></span>
            <span class="divider-date">{formatDateStamp(items[0]?.created_at ?? createdAt)}</span>
            <span class="divider-line"></span>
          </div>
        </section>
      {:else}
        <div class="older-bar">
          <button class="btn-older" onclick={onLoadOlder}>{i18n.t.loadEarlier}</button>
        </div>
      {/if}

      {#if items.length === 0}
        <div class="welcome-prose">
          <p>{i18n.t.welcomeLead}</p>
          <ul>
            {#each i18n.t.welcomeBullets as bullet}
              <li>{bullet}</li>
            {/each}
          </ul>
          {#if onQuickPrompt}
            <div class="quick-links">
              {#each i18n.t.welcomeChips as chip}
                <button
                  class="quick-link"
                  onclick={() => onQuickPrompt?.(chip.prompt)}
                >
                  {chip.label}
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
              <div class="user-row">
                <div class="user-col">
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
                  <div class="turn-actions turn-actions-user">
                    <button
                      class="turn-act-btn"
                      onclick={() => copyMessage(item.id, item.text)}
                    >
                      {copiedMsgId === item.id ? i18n.t.copied : i18n.t.copy}
                    </button>
                    {#if onQuickPrompt}
                      <button
                        class="turn-act-btn"
                        onclick={() => onQuickPrompt?.(item.text)}
                      >
                        {i18n.t.reuse}
                      </button>
                    {/if}
                  </div>
                </div>
              </div>
            {:else if item.role === 'system'}
              <div class="sys-row">
                <div class="sys-pill">{item.text}</div>
              </div>
            {:else}
              <article class="assistant-turn">
                {#if item.thinking}
                  {@const thinkOpen = isThinkingOpen(item)}
                  <div class="activity-group">
                    <button
                      class="activity-toggle"
                      onclick={() => toggleThinking(item)}
                    >
                      <span class="dot {isRunning && item.id === lastAssistantId && !item.text ? 'dot-running' : 'dot-think'}"></span>
                      <span class="activity-title">
                        {isRunning && item.id === lastAssistantId && !item.text ? i18n.t.thinkingActive : i18n.t.thinkingDone}
                      </span>
                      <span class="activity-chevron">{thinkOpen ? '▾' : '▸'}</span>
                    </button>
                    {#if thinkOpen}
                      <div class="thinking-rail">
                        <LiteMarkdown
                          text={normalizeThinking(item.thinking)}
                          onOpenUrl={onOpenPreview}
                          {onOpenLocalPath}
                        />
                      </div>
                    {/if}
                  </div>
                {/if}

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
                            <div class="rail-row">
                              <button
                                class="rail-btn"
                                onclick={() => toggleTool(tool.tool_id)}
                              >
                                <span class="rail-dot dot-{tool.status}"></span>
                                <span class="rail-label">{tool.action_label}</span>
                                {#if tool.tail_lines.length > 0}
                                  <span class="rail-hint mono">
                                    {expandedTools[tool.tool_id] ? i18n.t.collapse : i18n.t.tailLines(tool.tail_lines.length)}
                                  </span>
                                {/if}
                              </button>
                              {#if tool.log_file_path && onOpenLocalPath}
                                <button
                                  class="rail-open-log mono"
                                  title={i18n.t.openFullLog}
                                  onclick={() => onOpenLocalPath?.(tool.log_file_path!)}
                                >
                                  {i18n.t.logLink}
                                </button>
                              {/if}
                            </div>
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
                    <LiteMarkdown
                      text={item.text}
                      onOpenUrl={onOpenPreview}
                      {onOpenLocalPath}
                    />
                  </div>
                {:else if isRunning && item.id === lastAssistantId}
                  <div class="thinking-hint">{i18n.t.workingHint}</div>
                {/if}

                {#if item.approval}
                  <div class="approval-card">
                    <div class="approval-head">
                      <span class="approval-badge">{i18n.t.approvalBadge}</span>
                      <span class="approval-reason">{item.approval.reason}</span>
                    </div>
                    <code class="approval-cmd mono">{item.approval.command}</code>
                    {#if item.approval.resolved === 'pending'}
                      <div class="approval-actions">
                        <button
                          class="btn-allow btn-sm"
                          onclick={() => onApprove(item.approval!.approval_id, true)}
                        >
                          {i18n.t.allowBtn}
                        </button>
                        <button
                          class="btn-danger btn-sm"
                          onclick={() => onApprove(item.approval!.approval_id, false)}
                        >
                          {i18n.t.denyBtn}
                        </button>
                      </div>
                    {:else}
                      <div class="approval-resolved mono">
                        {item.approval.resolved === 'allowed' ? i18n.t.approvedMsg : i18n.t.deniedMsg}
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
                          {i18n.t.modifiedFiles(item.turn_summary.changed_files.length)}
                        </span>
                        {#if item.turn_summary.changed_files.length > 0}
                          <span class="activity-chevron">{filesOpen ? '▾' : '▸'}</span>
                        {/if}
                      </button>

                      <div class="summary-actions">
                        {#if canRollback && onRollback && item.id === lastAssistantId && !isRunning}
                          <button class="btn-subtle btn-sm" onclick={onRollback}>
                            {i18n.t.rollbackTurn}
                          </button>
                        {/if}
                        {#if item.turn_summary.preview_url}
                          <button
                            class="btn-preview btn-sm"
                            onclick={() => onOpenPreview(item.turn_summary!.preview_url!)}
                          >
                            {i18n.t.openPreview}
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
                          {@const diffKey = `${item.id}:${file.path}`}
                          {@const diffState = openDiffs[diffKey]}
                          <div class="file-entry">
                            <button
                              class="file-row"
                              title={item.turn_summary.snapshot_id ? i18n.t.clickDiffTitle(file.path) : file.path}
                              onclick={() =>
                                toggleFileDiff(
                                  item.id,
                                  item.turn_summary!.snapshot_id,
                                  file.path
                                )}
                            >
                              <span class="file-mark">M</span>
                              <span class="file-path">{file.path}</span>
                              {#if file.additions !== null || file.deletions !== null}
                                <span class="file-stats">
                                  {#if file.additions !== null}
                                    <span class="stat-add">+{file.additions}</span>
                                  {/if}
                                  {#if file.deletions !== null}
                                    <span class="stat-del">-{file.deletions}</span>
                                  {/if}
                                </span>
                              {/if}
                            </button>
                            {#if diffState}
                              {#if diffState.loading}
                                <div class="diff-status">{i18n.t.loadingDiff}</div>
                              {:else if diffState.error}
                                <div class="diff-status diff-err">{diffState.error}</div>
                              {:else if diffState.text}
                                <pre class="diff-pre">{#each diffState.text.split('\n') as dLine, dIdx}{#if dIdx > 0}{'\n'}{/if}<span class="diff-line {diffLineClass(dLine)}">{dLine}</span>{/each}</pre>
                              {/if}
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.text && !(isRunning && item.id === lastAssistantId)}
                  <!-- Cursor 3.33 floating top-right message action pill -->
                  <div class="float-actions">
                    {#if onQuickPrompt}
                      <button
                        class="float-act-btn"
                        title={i18n.t.quoteToComposer}
                        aria-label={i18n.t.quoteToComposer}
                        onclick={() => onQuickPrompt?.(item.text)}
                      >
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                          <path d="M6.2 4.2L2.8 7.5l3.4 3.3M3 7.5h6.5a3.7 3.7 0 0 1 3.7 3.7v.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                    {/if}
                    <button
                      class="float-act-btn {copiedMsgId === item.id ? 'is-copied' : ''}"
                      title={copiedMsgId === item.id ? i18n.t.copiedShort : i18n.t.copyReply}
                      aria-label={i18n.t.copyReply}
                      onclick={() => copyMessage(item.id, item.text)}
                    >
                      {#if copiedMsgId === item.id}
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                          <path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      {:else}
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                          <rect x="5.2" y="5.2" width="7.6" height="7.6" rx="1.5" stroke="currentColor" stroke-width="1.25" />
                          <path d="M10.8 5.2V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5.3A1.5 1.5 0 0 0 4 10.8h1.2" stroke="currentColor" stroke-width="1.25" />
                        </svg>
                      {/if}
                    </button>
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

  {#if showJumpBottom && items.length > 0}
    <button
      class="jump-bottom"
      title={i18n.t.jumpBottom}
      aria-label={i18n.t.jumpBottom}
      onclick={scrollToBottom}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
        <path d="M8 3.2v9.4M4.3 9.2L8 12.8l3.7-3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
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
    padding: 8px 28px 36px;
    contain: strict;
  }

  .stream-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
  }

  /* Cursor 3.33 Centered Hero Header */
  .thread-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 18px 0 26px;
    gap: 6px;
  }

  .hero-icon {
    color: var(--text-muted);
    margin-bottom: 4px;
  }

  .hero-title {
    font-size: var(--fs-xl);
    line-height: var(--lh-xl);
    font-weight: 600;
    letter-spacing: var(--ls-xl);
    color: var(--text-primary);
  }

  .hero-sub {
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    color: var(--text-muted);
  }

  .hero-sub-btn {
    padding: 2px 7px;
    border-radius: var(--radius-sm);
  }

  .hero-sub-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .hero-divider {
    margin-top: 22px;
    width: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .divider-line {
    flex: 1;
    height: 1px;
    background: var(--border);
  }

  .divider-date {
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    letter-spacing: var(--ls-xs);
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .older-bar {
    display: flex;
    justify-content: center;
    padding: 8px 0 16px;
  }

  .btn-older {
    font-size: var(--fs-sm);
    padding: 4px 12px;
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-muted);
  }

  .btn-older:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  /* Welcome prose matching exact Cursor 3.33 molten transcript scale (15px / 24px) */
  .welcome-prose {
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: var(--fs-transcript);
    line-height: var(--lh-transcript);
    letter-spacing: var(--ls-transcript);
    font-weight: 400;
    color: var(--text-primary);
  }

  .welcome-prose ul {
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .quick-links {
    margin-top: 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .quick-link {
    padding: 5px 12px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    color: var(--text-secondary);
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    letter-spacing: var(--ls-base);
  }

  .quick-link:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .row-wrap {
    padding-bottom: 20px;
  }

  .user-row {
    display: flex;
    justify-content: flex-end;
    padding-left: 56px;
  }

  .user-col {
    max-width: 100%;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }

  .turn-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    opacity: 0;
    transition: opacity 100ms ease;
    padding-top: 2px;
  }

  .assistant-turn:hover .turn-actions,
  .user-col:hover .turn-actions,
  .turn-actions:focus-within {
    opacity: 1;
  }

  .turn-actions-user {
    justify-content: flex-end;
  }

  .turn-act-btn {
    padding: 2px 7px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .turn-act-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .turn-act-btn.is-copied {
    color: var(--green);
  }

  .turn-time {
    font-size: var(--fs-2xs);
    color: var(--text-faint);
  }

  .user-bubble {
    max-width: 100%;
    width: fit-content;
    background: var(--bg-user-bubble);
    border-radius: 16px;
    padding: 9px 14px;
    color: var(--text-primary);
  }

  .user-text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    letter-spacing: var(--ls-body);
  }

  .attach-list {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-bottom: 6px;
  }

  .attach-chip {
    padding: 1px 7px;
    border-radius: 5px;
    background: var(--bg-canvas);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }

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
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .assistant-turn {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  /* Cursor 3.33 floating white top-right message toolbar */
  .float-actions {
    position: absolute;
    top: -12px;
    right: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 9px;
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    box-shadow: var(--float-shadow);
    opacity: 0;
    pointer-events: none;
    transition: opacity 100ms ease;
    z-index: 5;
  }

  .assistant-turn:hover .float-actions,
  .float-actions:focus-within {
    opacity: 1;
    pointer-events: auto;
  }

  .float-act-btn {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
  }

  .float-act-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .float-act-btn.is-copied {
    color: var(--green);
  }

  .activity-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .activity-toggle {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 3px 8px 3px 2px;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
  }

  .activity-toggle:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .activity-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 560px;
  }

  .activity-chevron {
    font-size: var(--fs-2xs);
    color: var(--text-faint);
  }

  .activity-rail {
    margin-left: 5px;
    padding-left: 14px;
    border-left: 1px solid var(--rail);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .rail-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .rail-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .rail-btn {
    flex: 1;
    min-width: 0;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    text-align: left;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
  }

  .rail-open-log {
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .rail-open-log:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .thinking-rail {
    margin-left: 5px;
    padding: 4px 0 4px 14px;
    border-left: 1px solid var(--rail);
  }

  .thinking-rail :global(.md) {
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    color: var(--text-muted);
    gap: 6px;
  }

  .thinking-rail :global(.md strong) {
    font-weight: 500;
    color: var(--text-secondary);
  }

  .dot-think {
    background: var(--dot-idle);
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
    font-size: var(--fs-2xs);
    flex-shrink: 0;
  }

  .rail-log {
    margin: 0 0 4px 14px;
    padding: 7px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-code);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    overflow-x: auto;
    white-space: pre-wrap;
  }

  .assistant-prose {
    padding: 0 1px;
  }

  .thinking-hint {
    font-size: var(--fs-sm);
    color: var(--text-muted);
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-running {
    background: var(--dot-running);
  }

  .dot-done {
    background: var(--dot-done);
  }

  .dot-failed {
    background: var(--dot-error);
  }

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
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--amber);
    flex-shrink: 0;
  }

  .approval-reason {
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    color: var(--text-primary);
  }

  .approval-cmd {
    display: block;
    padding: 7px 10px;
    border-radius: var(--radius-md);
    background: var(--bg-code);
    border: 1px solid var(--border);
    color: var(--text-primary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }

  .approval-actions {
    display: flex;
    gap: 8px;
  }

  .approval-resolved {
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .summary-bar {
    margin-top: 2px;
    padding: 9px 12px;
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
    padding: 2px 6px 2px 2px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-sm);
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
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    color: var(--text-secondary);
  }

  .file-list {
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .file-entry {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .file-row {
    width: 100%;
    padding: 3px 5px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-xs);
    color: var(--text-secondary);
    text-align: left;
  }

  .file-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .file-mark {
    color: var(--amber);
    font-weight: 600;
  }

  .file-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-stats {
    display: inline-flex;
    gap: 5px;
    flex-shrink: 0;
    font-size: var(--fs-2xs);
  }

  .stat-add {
    color: var(--green);
  }

  .stat-del {
    color: var(--red);
  }

  .diff-status {
    padding: 4px 8px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .diff-err {
    color: var(--red);
  }

  .diff-pre {
    padding: 8px 0;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-code);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    line-height: var(--lh-xs);
    max-height: 300px;
    overflow: auto;
    white-space: pre;
  }

  .diff-line {
    display: inline-block;
    min-width: 100%;
    padding: 0 10px;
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

  .btn-sm {
    padding: 3px 9px;
    font-size: var(--fs-xs);
    border-radius: var(--radius-sm);
  }

  .btn-subtle {
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    color: var(--text-secondary);
  }

  .btn-subtle:hover {
    color: var(--text-primary);
  }

  .btn-preview {
    background: var(--bg-summary);
    border: 1px solid var(--green-border);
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
    bottom: 10px;
    left: 50%;
    transform: translateX(-50%);
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--bg-composer);
    border: 1px solid var(--border-strong);
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: var(--float-shadow);
  }

  .jump-bottom:hover {
    color: var(--text-primary);
    border-color: var(--border-focus);
  }
</style>
