<script lang="ts">
  // 90/100 克制优雅消息流：120Hz 阻尼弹簧滚动 + 零抖动虚拟滚动锚定 + 液态玻璃浮动微控件 + 平滑折叠轨
  import { onDestroy, onMount, tick } from 'svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n } from './i18n.svelte';
  import { GlassButton, GlassSwap } from './liquid-glass';
  import { createSpringScroll, macosPop, macosSlide } from './motion';
  import type { ChatItem, ToolActivityCard } from './types';

  interface Props {
    items: ChatItem[];
    taskId?: string;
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
    taskId = '',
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

  const OVERSCAN = 6;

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

  // Track genuinely newly appended live IDs so only new messages softly enter (never during scroll)
  let seenIds = new Set<string>();
  let liveEnteringIds = $state<Record<string, boolean>>({});
  let lastTaskId = '';

  const measuredHeights = new Map<string, number>();
  const elementToId = new WeakMap<Element, string>();
  let resizeObserver: ResizeObserver | null = null;
  let viewportObserver: ResizeObserver | null = null;
  let pendingHeightRaf: number | null = null;
  let pendingScrollRaf: number | null = null;
  let pendingAnchorDelta = 0;

  const springScroll = createSpringScroll(
    () => viewportEl,
    (nextTop) => {
      scrollTop = nextTop;
    }
  );

  function estimateRowHeight(item: ChatItem): number {
    const lines = Math.max(1, Math.ceil((item.text?.length ?? 0) / 72));
    const base = item.role === 'user' ? 68 : 76;
    const textH = Math.min(480, lines * 25);
    const toolH = item.tools?.length ? 40 : 0;
    const thinkH = item.thinking ? 34 : 0;
    const appH = item.approval ? 130 : 0;
    const sumH = item.turn_summary ? 86 : 0;
    return base + textH + toolH + thinkH + appH + sumH;
  }

  async function copyMessage(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedMsgId = id;
      window.setTimeout(() => {
        if (copiedMsgId === id) copiedMsgId = null;
      }, 1500);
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

  onMount(() => {
    resizeObserver = new ResizeObserver((entries) => {
      let changed = false;
      const curOffsets = layout.offsets;
      const curScrollTop = viewportEl?.scrollTop ?? 0;

      for (const entry of entries) {
        const id = elementToId.get(entry.target);
        if (!id) continue;
        const h = Math.ceil(
          entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        );
        if (h <= 0) continue;

        const prev = measuredHeights.get(id);
        if (prev !== h) {
          // Scroll anchor compensation: if an item above the visible top edge changes height
          // while the user is reading history (not stuck to bottom), keep viewport rock-steady.
          if (!stickToBottom && !springScroll.isActive) {
            const idx = idToIndex.get(id);
            if (idx !== undefined) {
              const prevH = prev ?? estimateRowHeight(items[idx]);
              if (curOffsets[idx] + prevH <= curScrollTop + 2) {
                pendingAnchorDelta += h - prevH;
              }
            }
          }
          measuredHeights.set(id, h);
          changed = true;
        }
      }

      if (changed && pendingHeightRaf === null) {
        pendingHeightRaf = window.requestAnimationFrame(() => {
          pendingHeightRaf = null;
          heightVersion++;
          if (viewportEl) {
            if (stickToBottom) {
              springScroll.chaseBottom();
            } else if (pendingAnchorDelta !== 0) {
              viewportEl.scrollTop += pendingAnchorDelta;
              scrollTop = viewportEl.scrollTop;
            }
          }
          pendingAnchorDelta = 0;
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
    springScroll.destroy();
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

  const idToIndex = $derived.by(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < items.length; i++) {
      map.set(items[i].id, i);
    }
    return map;
  });

  const layout = $derived.by(() => {
    void heightVersion;
    const count = items.length;
    const offsets = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const item = items[i];
      const h = measuredHeights.get(item.id) ?? estimateRowHeight(item);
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
    const rawStart = lowerBound(offsets, Math.max(0, scrollTop - 80));
    const maxY = scrollTop + viewportHeight + 120;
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

  // Reset scroll & seen baseline cleanly when switching tasks
  $effect(() => {
    const tid = taskId;
    if (tid !== lastTaskId) {
      lastTaskId = tid;
      springScroll.cancel();
      stickToBottom = true;
      showJumpBottom = false;
      seenIds = new Set(items.map((m) => m.id));
      liveEnteringIds = {};
      tick().then(() => {
        if (viewportEl) {
          viewportEl.scrollTop = viewportEl.scrollHeight;
          scrollTop = viewportEl.scrollTop;
        }
      });
    }
  });

  // Detect live appended items & smoothly chase bottom at 120Hz during streaming
  $effect(() => {
    const len = items.length;
    const last = len > 0 ? items[len - 1] : null;
    const lastTextLen = last?.text.length ?? 0;
    const lastThinkLen = last?.thinking?.length ?? 0;
    const lastToolsLen = last?.tools?.length ?? 0;
    void lastTextLen;
    void lastThinkLen;
    void lastToolsLen;

    // Mark only tail additions (1-2 new items) as live-entering
    if (len > 0 && seenIds.size > 0) {
      const added: string[] = [];
      for (let i = Math.max(0, len - 3); i < len; i++) {
        const id = items[i].id;
        if (!seenIds.has(id)) {
          seenIds.add(id);
          added.push(id);
        }
      }
      if (added.length > 0 && added.length <= 2) {
        const next = { ...liveEnteringIds };
        for (const id of added) next[id] = true;
        liveEnteringIds = next;
        window.setTimeout(() => {
          const clean = { ...liveEnteringIds };
          for (const id of added) delete clean[id];
          liveEnteringIds = clean;
        }, 360);
      } else if (len > seenIds.size) {
        for (const m of items) seenIds.add(m.id);
      }
    } else if (len > 0 && seenIds.size === 0) {
      for (const m of items) seenIds.add(m.id);
    }

    if (stickToBottom && viewportEl) {
      tick().then(() => {
        if (viewportEl && stickToBottom) {
          springScroll.chaseBottom();
        }
      });
    }
  });

  function handleUserScrollIntent() {
    if (springScroll.isActive) {
      springScroll.cancel();
    }
  }

  function handleScroll(e: Event) {
    const el = e.currentTarget as HTMLDivElement;
    if (springScroll.isWriting) return;
    if (pendingScrollRaf !== null) return;
    pendingScrollRaf = window.requestAnimationFrame(() => {
      pendingScrollRaf = null;
      scrollTop = el.scrollTop;
      const distanceToBottom = el.scrollHeight - (el.scrollTop + el.clientHeight);
      stickToBottom = distanceToBottom < 76;
      showJumpBottom = distanceToBottom > 200;

      if (el.scrollTop < 90 && hasOlder) {
        onLoadOlder();
      }
    });
  }

  function scrollToBottom() {
    if (!viewportEl) return;
    stickToBottom = true;
    showJumpBottom = false;
    springScroll.scrollTo(viewportEl.scrollHeight);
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
          error:
            typeof err === 'string'
              ? err
              : err instanceof Error
                ? err.message
                : i18n.t.failedDiff,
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
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="viewport"
    bind:this={viewportEl}
    onscroll={handleScroll}
    onwheel={handleUserScrollIntent}
    ontouchstart={handleUserScrollIntent}
  >
    <div class="stream-col">
      <!-- Restrained Codex/Cursor-style quiet thread meta line (Less is More) -->
      {#if hasOlder}
        <div class="older-bar">
          <button class="btn-older" onclick={onLoadOlder}>{i18n.t.loadEarlier}</button>
        </div>
      {:else if items.length > 0}
        <div class="thread-stamp">
          <span>{formatDateStamp(items[0]?.created_at ?? createdAt)}</span>
          {#if projectDir}
            <span class="stamp-dot" aria-hidden="true">·</span>
            {#if onOpenLocalPath}
              <button
                class="stamp-path mono"
                title={i18n.t.openInFinder}
                onclick={() => onOpenLocalPath?.(projectDir)}
              >
                {shortPath(projectDir)}
              </button>
            {:else}
              <span class="stamp-path mono">{shortPath(projectDir)}</span>
            {/if}
          {/if}
        </div>
      {/if}

      {#if items.length === 0}
        <div class="welcome-prose">
          <h2 class="welcome-title">{taskTitle || basename(projectDir) || 'New Chat'}</h2>
          <p class="welcome-lead">{i18n.t.welcomeLead}</p>
          {#if onQuickPrompt}
            <div class="quick-links">
              {#each i18n.t.welcomeChips as chip}
                <button
                  class="quick-link"
                  onclick={() => onQuickPrompt?.(chip.prompt)}
                >
                  <span>{chip.label.replace(/\s*↗$/, '')}</span>
                  <svg class="quick-arrow" viewBox="0 0 12 12" width="11" height="11" fill="none">
                    <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div style="height: {topSpacer}px" aria-hidden="true"></div>

        {#each visibleItems as item (item.id)}
          <div
            class="row-wrap {liveEnteringIds[item.id] ? 'is-live-enter' : ''}"
            use:measureRow={item.id}
          >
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
                      class="turn-act-btn {copiedMsgId === item.id ? 'is-copied' : ''}"
                      onclick={() => copyMessage(item.id, item.text)}
                    >
                      <GlassSwap text={copiedMsgId === item.id ? i18n.t.copied : i18n.t.copy} />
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
                      <span
                        class="dot {isRunning && item.id === lastAssistantId && !item.text ? 'dot-running is-pulsing' : 'dot-think'}"
                      ></span>
                      <span class="activity-title">
                        {isRunning && item.id === lastAssistantId && !item.text
                          ? i18n.t.thinkingActive
                          : i18n.t.thinkingDone}
                      </span>
                      <svg
                        class="chev-svg {thinkOpen ? 'is-open' : ''}"
                        viewBox="0 0 12 12"
                        width="11"
                        height="11"
                        fill="none"
                      >
                        <path
                          d="M4.5 2.75L7.75 6L4.5 9.25"
                          stroke="currentColor"
                          stroke-width="1.35"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </button>
                    {#if thinkOpen}
                      <div class="thinking-rail" transition:macosSlide={{ duration: 240 }}>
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
                      <span
                        class="dot dot-{gStatus} {gStatus === 'running' ? 'is-pulsing' : ''}"
                      ></span>
                      <span class="activity-title">{groupSummary(item.tools)}</span>
                      <svg
                        class="chev-svg {open ? 'is-open' : ''}"
                        viewBox="0 0 12 12"
                        width="11"
                        height="11"
                        fill="none"
                      >
                        <path
                          d="M4.5 2.75L7.75 6L4.5 9.25"
                          stroke="currentColor"
                          stroke-width="1.35"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </button>

                    {#if open}
                      <div class="activity-rail" transition:macosSlide={{ duration: 240 }}>
                        {#each item.tools as tool (tool.tool_id)}
                          <div class="rail-item">
                            <div class="rail-row">
                              <button
                                class="rail-btn"
                                onclick={() => toggleTool(tool.tool_id)}
                              >
                                <span
                                  class="rail-dot dot-{tool.status} {tool.status === 'running' ? 'is-pulsing' : ''}"
                                ></span>
                                <span class="rail-label">{tool.action_label}</span>
                                {#if tool.tail_lines.length > 0}
                                  <span class="rail-hint mono">
                                    {expandedTools[tool.tool_id]
                                      ? i18n.t.collapse
                                      : i18n.t.tailLines(tool.tail_lines.length)}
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
                              <pre
                                class="rail-log mono"
                                transition:macosSlide={{ duration: 220 }}
                              >{tool.tail_lines.join('\n')}</pre>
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
                  <div class="thinking-hint">
                    <span class="dot dot-running is-pulsing"></span>
                    <span>{i18n.t.workingHint}</span>
                  </div>
                {/if}

                {#if item.approval}
                  <div class="approval-card">
                    <div class="approval-head">
                      <span class="dot dot-waiting"></span>
                      <span class="approval-badge">{i18n.t.approvalBadge}</span>
                      <span class="approval-reason">{item.approval.reason}</span>
                    </div>
                    <code class="approval-cmd mono">{item.approval.command}</code>
                    {#if item.approval.resolved === 'pending'}
                      <div class="approval-actions">
                        <GlassButton
                          material="tinted"
                          class="btn-allow btn-sm-pill"
                          onclick={() => onApprove(item.approval!.approval_id, true)}
                        >
                          {i18n.t.allowBtn}
                        </GlassButton>
                        <button
                          class="btn-danger btn-sm-pill"
                          onclick={() => onApprove(item.approval!.approval_id, false)}
                        >
                          {i18n.t.denyBtn}
                        </button>
                      </div>
                    {:else}
                      <div class="approval-resolved mono">
                        {item.approval.resolved === 'allowed'
                          ? i18n.t.approvedMsg
                          : i18n.t.deniedMsg}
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
                          <svg
                            class="chev-svg {filesOpen ? 'is-open' : ''}"
                            viewBox="0 0 12 12"
                            width="11"
                            height="11"
                            fill="none"
                          >
                            <path
                              d="M4.5 2.75L7.75 6L4.5 9.25"
                              stroke="currentColor"
                              stroke-width="1.35"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                          </svg>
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
                      <div class="file-list mono" transition:macosSlide={{ duration: 240 }}>
                        {#each item.turn_summary.changed_files as file}
                          {@const diffKey = `${item.id}:${file.path}`}
                          {@const diffState = openDiffs[diffKey]}
                          <div class="file-entry">
                            <button
                              class="file-row"
                              title={item.turn_summary.snapshot_id
                                ? i18n.t.clickDiffTitle(file.path)
                                : file.path}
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
                              <div transition:macosSlide={{ duration: 220 }}>
                                {#if diffState.loading}
                                  <div class="diff-status">{i18n.t.loadingDiff}</div>
                                {:else if diffState.error}
                                  <div class="diff-status diff-err">{diffState.error}</div>
                                {:else if diffState.text}
                                  <pre class="diff-pre">{#each diffState.text.split('\n') as dLine, dIdx}{#if dIdx > 0}{'\n'}{/if}<span class="diff-line {diffLineClass(dLine)}">{dLine}</span>{/each}</pre>
                                {/if}
                              </div>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.text && !(isRunning && item.id === lastAssistantId)}
                  <div class="float-actions">
                    {#if onQuickPrompt}
                      <button
                        class="float-act-btn"
                        title={i18n.t.quoteToComposer}
                        aria-label={i18n.t.quoteToComposer}
                        onclick={() => onQuickPrompt?.(item.text)}
                      >
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                          <path
                            d="M6.2 4.2L2.8 7.5l3.4 3.3M3 7.5h6.5a3.7 3.7 0 0 1 3.7 3.7v.6"
                            stroke="currentColor"
                            stroke-width="1.3"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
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
                          <path
                            d="M3.5 8.5l3 3 6-6.5"
                            stroke="currentColor"
                            stroke-width="1.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      {:else}
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                          <rect
                            x="5.2"
                            y="5.2"
                            width="7.6"
                            height="7.6"
                            rx="1.5"
                            stroke="currentColor"
                            stroke-width="1.25"
                          />
                          <path
                            d="M10.8 5.2V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5.3A1.5 1.5 0 0 0 4 10.8h1.2"
                            stroke="currentColor"
                            stroke-width="1.25"
                          />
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

  <!-- Clear Refracting Liquid Glass Jump-to-Bottom Droplet floating above Composer -->
  {#if showJumpBottom && items.length > 0}
    <div class="jump-wrap" transition:macosPop={{ y: 10, scale: 0.82, duration: 240 }}>
      <GlassButton
        material="clear"
        tint={0.42}
        blur={2}
        class="jump-bottom"
        title={i18n.t.jumpBottom}
        ariaLabel={i18n.t.jumpBottom}
        onclick={scrollToBottom}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
          <path
            d="M8 3.2v9.4M4.3 9.2L8 12.8l3.7-3.6"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </GlassButton>
    </div>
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
    /* Full-bleed scroll underneath floating Liquid Glass topbar & bottom composer */
    padding: 66px 28px 154px;
    contain: strict;
    overscroll-behavior-y: auto;
  }

  .stream-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
  }

  /* Quiet Codex/Cursor-grade thread timestamp header */
  .thread-stamp {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 2px 0 26px;
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    letter-spacing: 0.01em;
  }

  .stamp-dot {
    opacity: 0.6;
  }

  .stamp-path {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    padding: 1px 6px;
    border-radius: 5px;
  }

  .stamp-path:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .older-bar {
    display: flex;
    justify-content: center;
    padding: 4px 0 22px;
  }

  .btn-older {
    font-size: var(--fs-xs);
    padding: 4px 13px;
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-muted);
  }

  .btn-older:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  /* Serene empty-thread welcome */
  .welcome-prose {
    padding-top: 12vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 10px;
  }

  .welcome-title {
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    font-weight: 600;
    letter-spacing: var(--ls-title);
    color: var(--text-primary);
  }

  .welcome-lead {
    font-size: var(--fs-base);
    color: var(--text-muted);
    max-width: 440px;
  }

  .quick-links {
    margin-top: 10px;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .quick-link {
    padding: 6px 13px;
    border-radius: 999px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .quick-link:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .quick-arrow {
    color: var(--text-faint);
    transition: transform 220ms var(--ease-spring-crisp), color 140ms ease;
  }

  .quick-link:hover .quick-arrow {
    color: var(--text-secondary);
    transform: translate(1.5px, -1.5px);
  }

  .row-wrap {
    padding-bottom: 24px;
  }

  @keyframes turn-enter {
    from {
      opacity: 0;
      transform: translate3d(0, 7px, 0) scale(0.992);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }

  .row-wrap.is-live-enter {
    animation: turn-enter 280ms var(--ease-spring-smooth) both;
  }

  .user-row {
    display: flex;
    justify-content: flex-end;
    padding-left: 64px;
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
    gap: 4px;
    opacity: 0;
    transform: translate3d(0, -2px, 0);
    transition:
      opacity 160ms ease,
      transform 240ms var(--ease-spring-crisp);
    padding-top: 2px;
  }

  .user-col:hover .turn-actions,
  .turn-actions:focus-within {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }

  .turn-actions-user {
    justify-content: flex-end;
  }

  .turn-act-btn {
    padding: 2px 7px;
    border-radius: 6px;
    font-size: var(--fs-2xs);
    color: var(--text-muted);
  }

  .turn-act-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .turn-act-btn.is-copied {
    color: var(--green);
  }

  .user-bubble {
    max-width: 100%;
    width: fit-content;
    background: var(--bg-user-bubble);
    border: 1px solid var(--border);
    border-radius: 18px;
    padding: 10px 15px;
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
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--bg-canvas);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-2xs);
  }

  .sys-row {
    display: flex;
    justify-content: center;
  }

  .sys-pill {
    max-width: 100%;
    padding: 7px 13px;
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
    gap: 11px;
  }

  /* Restrained floating top-right message pill with spring hover reveal */
  .float-actions {
    position: absolute;
    top: -10px;
    right: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 999px;
    background: var(--glass-fallback-bg);
    border: 1px solid var(--border-strong);
    box-shadow: var(--glass-shadow-subtle);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    opacity: 0;
    transform: translate3d(0, 4px, 0) scale(0.94);
    pointer-events: none;
    transition:
      opacity 150ms ease,
      transform 240ms var(--ease-spring-crisp);
    z-index: 5;
  }

  .assistant-turn:hover .float-actions,
  .float-actions:focus-within {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
    pointer-events: auto;
  }

  .float-act-btn {
    width: 24px;
    height: 24px;
    border-radius: 50%;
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

  /* Crisp rotating SF-style disclosure chevron */
  .chev-svg {
    color: var(--text-faint);
    flex-shrink: 0;
    transform: rotate(0deg);
    transition:
      transform 240ms var(--ease-spring-crisp),
      color 140ms ease;
  }

  .chev-svg.is-open {
    transform: rotate(90deg);
  }

  .activity-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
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

  .activity-toggle:hover .chev-svg {
    color: var(--text-muted);
  }

  .activity-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 560px;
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

  .rail-btn:hover {
    background: var(--bg-surface-hover);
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
    padding: 8px 11px;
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
    display: inline-flex;
    align-items: center;
    gap: 8px;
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

  @keyframes soft-pulse {
    0%, 100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.45;
      transform: scale(0.84);
    }
  }

  /* Only animates when an agent is actively running (0% idle CPU) */
  .is-pulsing {
    animation: soft-pulse 1.5s ease-in-out infinite;
  }

  .approval-card {
    margin-top: 4px;
    padding: 13px 15px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 9px;
  }

  .approval-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .approval-badge {
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .approval-reason {
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
    color: var(--text-secondary);
  }

  .approval-cmd {
    display: block;
    padding: 8px 11px;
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
    align-items: center;
    gap: 8px;
  }

  .approval-actions :global(.btn-sm-pill),
  .btn-sm-pill {
    height: 30px;
    padding: 0 14px;
    font-size: var(--fs-xs);
    border-radius: 999px;
  }

  .approval-resolved {
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .summary-bar {
    margin-top: 4px;
    padding: 10px 13px;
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
    padding: 4px 6px;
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
    padding: 3px 10px;
    font-size: var(--fs-xs);
    border-radius: 999px;
  }

  .btn-subtle {
    border: 1px solid var(--border-strong);
    background: var(--bg-code);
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

  /* Clear Liquid Glass Jump-to-Bottom droplet hovering above floating composer */
  .jump-wrap {
    position: absolute;
    bottom: 132px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
  }

  .jump-wrap :global(.jump-bottom) {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: var(--text-primary);
  }

  @media (prefers-reduced-motion: reduce) {
    .row-wrap.is-live-enter,
    .is-pulsing {
      animation: none;
    }
    .chev-svg,
    .float-actions,
    .turn-actions {
      transition: none;
    }
  }
</style>
