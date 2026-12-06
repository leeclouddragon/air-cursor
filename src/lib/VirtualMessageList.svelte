<script lang="ts">
  // 95/100 Restrained macOS Agent Conversation Stream:
  // - 120Hz damped spring scrolling & rock-steady virtualized scroll anchoring
  // - Categorized Codex / Claude Code / Agy CLI execution traces with live step status
  // - Clean compact Changed-Files & Checkpoint bar (never duplicates prose markdown)
  import { onDestroy, onMount, tick } from 'svelte';
  import CliIcon from './CliIcon.svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n, type StepCounts } from './i18n.svelte';
  import { GlassButton, GlassSwap } from './liquid-glass';
  import { createSpringScroll, macosPop, macosSlide } from './motion';
  import type { ChatItem, CliType, FileChange, ToolActivityCard } from './types';

  interface Props {
    items: ChatItem[];
    taskId?: string;
    cliType?: CliType;
    cliName?: string;
    modelLabel?: string;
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
    cliType,
    cliName = '',
    modelLabel = '',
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

  type ToolKind = 'shell' | 'edit' | 'read' | 'search' | 'web' | 'other';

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

  function classifyTool(label: string): ToolKind {
    const t = label.trim();
    const lower = t.toLowerCase();
    if (
      t.startsWith('$ ') ||
      lower.startsWith('run ') ||
      lower.startsWith('bash') ||
      lower.startsWith('exec ') ||
      lower.startsWith('shell')
    ) {
      return 'shell';
    }
    if (
      lower.startsWith('edit ') ||
      lower.startsWith('edited ') ||
      lower.startsWith('write ') ||
      lower.startsWith('updated ') ||
      lower.startsWith('patch ') ||
      lower.startsWith('create ') ||
      lower.startsWith('delete ') ||
      t.startsWith('修改') ||
      t.startsWith('更新') ||
      t.startsWith('通过 ')
    ) {
      return 'edit';
    }
    if (
      lower.startsWith('read ') ||
      lower.startsWith('inspect ') ||
      lower.startsWith('view ') ||
      lower.startsWith('open ') ||
      t.startsWith('读取')
    ) {
      return 'read';
    }
    if (
      lower.startsWith('search ') ||
      lower.startsWith('grep ') ||
      lower.startsWith('glob ') ||
      lower.startsWith('find ') ||
      lower.startsWith('list ') ||
      t.startsWith('搜索')
    ) {
      return 'search';
    }
    if (
      lower.startsWith('web ') ||
      lower.startsWith('fetch ') ||
      lower.startsWith('browse ')
    ) {
      return 'web';
    }
    return 'other';
  }

  function displayToolLabel(label: string, kind: ToolKind): string {
    const trimmed = label.trim();
    if (kind === 'shell' && trimmed.startsWith('$ ')) {
      return trimmed.slice(2);
    }
    return trimmed;
  }

  function totalDiffStats(files: FileChange[]): { additions: number; deletions: number; hasStats: boolean } {
    let additions = 0;
    let deletions = 0;
    let hasStats = false;
    for (const f of files) {
      if (f.additions !== null) {
        additions += f.additions;
        hasStats = true;
      }
      if (f.deletions !== null) {
        deletions += f.deletions;
        hasStats = true;
      }
    }
    return { additions, deletions, hasStats };
  }

  function resolveProjectFile(filePath: string): string {
    if (filePath.startsWith('/') || filePath.startsWith('~/') || !projectDir) {
      return filePath;
    }
    return `${projectDir.replace(/\/+$/, '')}/${filePath.replace(/^\/+/, '')}`;
  }

  function estimateRowHeight(item: ChatItem): number {
    const lines = Math.max(1, Math.ceil((item.text?.length ?? 0) / 68));
    const base = item.role === 'user' ? 72 : 80;
    const textH = Math.min(500, lines * 26);
    const toolH = item.tools?.length ? 42 : 0;
    const thinkH = item.thinking ? 36 : 0;
    const appH = item.approval ? 136 : 0;
    const hasSummaryCard = Boolean(
      item.turn_summary &&
        (item.turn_summary.changed_files.length > 0 || item.turn_summary.preview_url)
    );
    const sumH = hasSummaryCard ? 54 : 0;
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

  // Reset scroll & seen baseline cleanly when switching threads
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
      return new Intl.DateTimeFormat(i18n.locale === 'zh' ? 'zh-CN' : 'en-US', {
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
    if (tools.length === 1) return tools[0].action_label;
    const counts: StepCounts = {
      read: 0,
      edit: 0,
      shell: 0,
      search: 0,
      web: 0,
      other: 0,
      total: tools.length,
      failed: 0,
    };
    for (const tool of tools) {
      if (tool.status === 'failed') counts.failed += 1;
      counts[classifyTool(tool.action_label)] += 1;
    }
    return i18n.t.summarizeSteps(counts);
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

{#snippet toolKindIcon(kind: ToolKind)}
  {#if kind === 'shell'}
    <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none" aria-hidden="true">
      <path d="M2.8 4.2L5.6 7L2.8 9.8M6.8 9.8h4.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  {:else if kind === 'edit'}
    <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none" aria-hidden="true">
      <path d="M9.7 2.4l1.9 1.9-6.4 6.4-2.4.6.6-2.4 6.3-6.5z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </svg>
  {:else if kind === 'read'}
    <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none" aria-hidden="true">
      <path d="M3.2 2.2h4.7l2.9 2.9v6.7a.8.8 0 0 1-.8.8H3.2a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M7.7 2.3v2.9h2.9" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </svg>
  {:else if kind === 'search'}
    <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none" aria-hidden="true">
      <circle cx="6.2" cy="6.2" r="3.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M9 9l2.6 2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </svg>
  {:else if kind === 'web'}
    <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.2" />
      <path d="M2.4 7h9.2M7 2.2c1.4 1.3 2.1 3 2.1 4.8S8.4 10.5 7 11.8C5.6 10.5 4.9 8.8 4.9 7S5.6 3.5 7 2.2z" stroke="currentColor" stroke-width="1.15" />
    </svg>
  {:else}
    <span class="rail-dot-inner"></span>
  {/if}
{/snippet}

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
      <!-- Whisper-quiet Codex/Cursor thread metadata stamp -->
      {#if hasOlder}
        <div class="older-bar">
          <button class="btn-older" onclick={onLoadOlder}>{i18n.t.loadEarlier}</button>
        </div>
      {:else if items.length > 0}
        <div class="thread-stamp">
          {#if cliType}
            <span class="stamp-agent">
              <CliIcon type={cliType} size={12.5} />
              <span>{cliName || cliType}</span>
            </span>
            {#if modelLabel}
              <span class="stamp-dot" aria-hidden="true">·</span>
              <span>{modelLabel}</span>
            {/if}
            <span class="stamp-dot" aria-hidden="true">·</span>
          {/if}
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
          <h2 class="welcome-title">{taskTitle || basename(projectDir) || i18n.t.newTask}</h2>
          <p class="welcome-lead">{i18n.t.welcomeLead}</p>
          {#if onQuickPrompt}
            <div class="quick-links">
              {#each i18n.t.welcomeChips as chip}
                <button
                  class="quick-link"
                  onclick={() => onQuickPrompt?.(chip.prompt)}
                >
                  <span>{chip.label}</span>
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
                      <div class="thinking-rail" transition:macosSlide={{ duration: 220 }}>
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
                      <div class="activity-rail" transition:macosSlide={{ duration: 220 }}>
                        {#each item.tools as tool (tool.tool_id)}
                          {@const kind = classifyTool(tool.action_label)}
                          <div class="rail-item">
                            <div class="rail-row">
                              <button
                                class="rail-btn"
                                onclick={() => toggleTool(tool.tool_id)}
                              >
                                <span
                                  class="rail-kind-ico kind-{tool.status} {tool.status === 'running' ? 'is-pulsing' : ''}"
                                >
                                  {@render toolKindIcon(kind)}
                                </span>
                                <span class="rail-label {kind === 'shell' ? 'mono rail-shell' : ''}">
                                  {displayToolLabel(tool.action_label, kind)}
                                </span>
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
                                  class="rail-open-log"
                                  title={i18n.t.openFullLog}
                                  onclick={() => onOpenLocalPath?.(tool.log_file_path!)}
                                >
                                  <span>{i18n.t.logLink}</span>
                                  <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                                    <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                                  </svg>
                                </button>
                              {/if}
                            </div>
                            {#if expandedTools[tool.tool_id] && tool.tail_lines.length > 0}
                              <pre
                                class="rail-log mono"
                                transition:macosSlide={{ duration: 200 }}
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
                    <div class="approval-cmd-wrap">
                      <span class="approval-prompt mono" aria-hidden="true">$</span>
                      <code class="approval-cmd mono">{item.approval.command}</code>
                    </div>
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
                      <div class="approval-resolved {item.approval.resolved === 'allowed' ? 'is-allowed' : 'is-denied'}">
                        {#if item.approval.resolved === 'allowed'}
                          <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none">
                            <path d="M3 7.4l2.7 2.7 5.3-5.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                          </svg>
                          <span>{i18n.t.approvedMsg}</span>
                        {:else}
                          <svg viewBox="0 0 14 14" width="12.5" height="12.5" fill="none">
                            <path d="M3.8 3.8l6.4 6.4M10.2 3.8l-6.4 6.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                          </svg>
                          <span>{i18n.t.deniedMsg}</span>
                        {/if}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.turn_summary && (item.turn_summary.changed_files.length > 0 || item.turn_summary.preview_url)}
                  {@const filesOpen = Boolean(expandedFiles[item.id])}
                  {@const changed = item.turn_summary.changed_files}
                  {@const stats = totalDiffStats(changed)}
                  <div class="summary-bar">
                    <div class="summary-top">
                      {#if changed.length > 0}
                        <button
                          class="summary-files-btn"
                          onclick={() => toggleFiles(item.id)}
                        >
                          <span class="dot dot-done"></span>
                          <span class="summary-count">
                            {i18n.t.modifiedFiles(changed.length)}
                          </span>
                          {#if stats.hasStats}
                            <span class="summary-stats mono">
                              <span class="stat-add">+{stats.additions}</span>
                              <span class="stat-del">-{stats.deletions}</span>
                            </span>
                          {/if}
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
                        </button>
                      {:else}
                        <span class="summary-preview-label">
                          <span class="dot dot-done"></span>
                          <span>{i18n.t.previewReady}</span>
                        </span>
                      {/if}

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
                            <span>{i18n.t.openPreview}</span>
                            <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                              <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                            </svg>
                          </button>
                        {/if}
                      </div>
                    </div>

                    {#if filesOpen && changed.length > 0}
                      <div class="file-list" transition:macosSlide={{ duration: 220 }}>
                        {#each changed as file}
                          {@const diffKey = `${item.id}:${file.path}`}
                          {@const diffState = openDiffs[diffKey]}
                          <div class="file-entry">
                            <div class="file-row-wrap">
                              <button
                                class="file-row mono"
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
                              {#if onOpenLocalPath}
                                <button
                                  class="file-open-btn"
                                  title={i18n.t.openFileTitle(file.path)}
                                  aria-label={i18n.t.openFileTitle(file.path)}
                                  onclick={() => onOpenLocalPath?.(resolveProjectFile(file.path))}
                                >
                                  <svg viewBox="0 0 12 12" width="11" height="11" fill="none">
                                    <path d="M3.2 8.8L8.8 3.2M4.3 3.2h4.5v4.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                                  </svg>
                                </button>
                              {/if}
                            </div>
                            {#if diffState}
                              <div transition:macosSlide={{ duration: 200 }}>
                                {#if diffState.loading}
                                  <div class="diff-status">{i18n.t.loadingDiff}</div>
                                {:else if diffState.error}
                                  <div class="diff-status diff-err">{diffState.error}</div>
                                {:else if diffState.text}
                                  <pre class="diff-pre mono">{#each diffState.text.split('\n') as dLine, dIdx}{#if dIdx > 0}{'\n'}{/if}<span class="diff-line {diffLineClass(dLine)}">{dLine}</span>{/each}</pre>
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
    padding: 66px 28px 158px;
    contain: strict;
    overscroll-behavior-y: auto;
  }

  .stream-col {
    max-width: var(--stream-max-width);
    margin: 0 auto;
    width: 100%;
  }

  /* Quiet Codex/Cursor-grade thread context stamp */
  .thread-stamp {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 2px 0 28px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
    letter-spacing: var(--ls-meta);
  }

  .stamp-agent {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
    font-weight: 500;
  }

  .stamp-dot {
    color: var(--text-faint);
  }

  .stamp-path {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
    padding: 2px 7px;
    border-radius: 6px;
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
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    padding: 5px 14px;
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
    gap: 12px;
  }

  .welcome-title {
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    font-weight: 600;
    letter-spacing: var(--ls-title);
    color: var(--text-primary);
  }

  .welcome-lead {
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-muted);
    max-width: 480px;
  }

  .quick-links {
    margin-top: 8px;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }

  .quick-link {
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
    padding-bottom: 26px;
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
    padding: 2px 8px;
    border-radius: 6px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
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
    padding: 11px 16px;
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
    gap: 6px;
    margin-bottom: 6px;
  }

  .attach-chip {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--bg-canvas);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
  }

  .sys-row {
    display: flex;
    justify-content: center;
  }

  .sys-pill {
    max-width: 100%;
    padding: 8px 14px;
    border-radius: var(--radius-md);
    background: var(--bg-error);
    border: 1px solid var(--red-border);
    color: var(--red);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .assistant-turn {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 12px;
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
    width: 26px;
    height: 26px;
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
    gap: 5px;
  }

  .activity-toggle {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 3px 9px 3px 3px;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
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
    max-width: 580px;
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
    padding: 4px 7px;
    text-align: left;
    color: var(--text-secondary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .rail-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .rail-kind-ico {
    width: 15px;
    height: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .rail-kind-ico.kind-running {
    color: var(--dot-running);
  }

  .rail-kind-ico.kind-failed {
    color: var(--red);
  }

  .rail-dot-inner {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }

  .rail-open-log {
    padding: 3px 7px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    gap: 3px;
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
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
    gap: 7px;
  }

  .thinking-rail :global(.md strong) {
    font-weight: 500;
    color: var(--text-secondary);
  }

  .dot-think {
    background: var(--dot-idle);
  }

  .rail-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rail-shell {
    font-size: var(--fs-code);
    line-height: var(--lh-code);
  }

  .rail-hint {
    color: var(--text-faint);
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    flex-shrink: 0;
  }

  .rail-log {
    margin: 0 0 4px 14px;
    padding: 9px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-code);
    color: var(--text-secondary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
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
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
  }

  .dot {
    width: 6.5px;
    height: 6.5px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .dot-running {
    background: var(--dot-running);
  }

  .dot-waiting {
    background: var(--dot-waiting);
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
    padding: 14px 16px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .approval-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .approval-badge {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .approval-reason {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-secondary);
  }

  .approval-cmd-wrap {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-code);
    border: 1px solid var(--border);
  }

  .approval-prompt {
    color: var(--text-faint);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    user-select: none;
    flex-shrink: 0;
  }

  .approval-cmd {
    flex: 1;
    min-width: 0;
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
    height: 32px;
    padding: 0 15px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    border-radius: 999px;
  }

  .approval-resolved {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
  }

  .approval-resolved.is-allowed {
    color: var(--green);
  }

  .approval-resolved.is-denied {
    color: var(--red);
  }

  /* Compact, whisper-quiet Checkpoint & Changed Files bar (zero duplicated prose) */
  .summary-bar {
    margin-top: 2px;
    padding: 8px 12px;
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
    padding: 3px 8px 3px 4px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-primary);
  }

  .summary-files-btn:hover {
    background: var(--bg-surface-hover);
  }

  .summary-preview-label {
    padding: 3px 4px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-secondary);
  }

  .summary-stats {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    font-weight: 500;
  }

  .summary-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .file-list {
    padding-top: 6px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .file-entry {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .file-row-wrap {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .file-row {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-secondary);
    text-align: left;
  }

  .file-row:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .file-open-btn {
    width: 24px;
    height: 24px;
    border-radius: var(--radius-sm);
    color: var(--text-faint);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .file-open-btn:hover {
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
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
  }

  .stat-add {
    color: var(--green);
  }

  .stat-del {
    color: var(--red);
  }

  .diff-status {
    padding: 4px 8px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
  }

  .diff-err {
    color: var(--red);
  }

  .diff-pre {
    padding: 9px 0;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-code);
    color: var(--text-secondary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    max-height: 320px;
    overflow: auto;
    white-space: pre;
  }

  .diff-line {
    display: inline-block;
    min-width: 100%;
    padding: 0 12px;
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
    height: 28px;
    padding: 0 11px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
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
    color: var(--on-solid);
  }

  /* Clear Liquid Glass Jump-to-Bottom droplet hovering above floating composer */
  .jump-wrap {
    position: absolute;
    bottom: 136px;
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
