<script lang="ts">
  // 120Hz virtualized conversation stream styled after Cursor, Codex & Antigravity:
  // zero status dots, live/historical Steps checklist, inline image thumbnails + lightbox,
  // text-selection Quote, error Retry, thinking duration, and ⌘F conversation search.
  import { onDestroy, onMount, tick } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n, type StepCounts } from './i18n.svelte';
  import { folderName } from './helpers';
  import { isImagePath, loadImageDataUrl } from './ipc';
  import { GlassSurface } from './liquid-glass';
  import { createSpringScroll, macosPop, macosPopover, macosSlide } from './motion';
  import type { ChatItem, ChangedFile, TaskStep, ToolActivityCard } from './types';

  interface Props {
    items: ChatItem[];
    taskId?: string;
    hasOlder: boolean;
    taskTitle?: string;
    projectDir?: string;
    isRunning?: boolean;
    onLoadOlder: () => void;
    onApprove: (approvalId: string, allow: boolean) => void;
    onOpenPreview: (url: string) => void;
    onOpenLocalPath?: (path: string) => void;
    onPreviewImage?: (path: string) => void;
    onQuickPrompt?: (prompt: string) => void;
    onQuoteSelection?: (text: string) => void;
    onRetryFrom?: (errorSeq: number) => void;
  }

  let {
    items,
    taskId = '',
    hasOlder,
    taskTitle = '',
    projectDir = '',
    isRunning = false,
    onLoadOlder,
    onApprove,
    onOpenPreview,
    onOpenLocalPath,
    onPreviewImage,
    onQuickPrompt,
    onQuoteSelection,
    onRetryFrom,
  }: Props = $props();

  type ToolKind = 'shell' | 'edit' | 'read' | 'search' | 'web' | 'other';
  const OVERSCAN = 6;
  const TOOL_RULES: [ToolKind, RegExp][] = [
    ['shell', /^(?:\$ |run |bash|exec |shell)/i],
    ['edit', /^(?:edit(?:ed)? |write |update[d]? |patch |create |delete |修改|更新|通过 )/i],
    ['read', /^(?:read |inspect |view |open |读取)/i],
    ['search', /^(?:search |grep |glob |find |list |搜索)/i],
    ['web', /^(?:web |fetch |browse )/i],
  ];
  const TOOL_ICONS: Record<ToolKind, IconName> = {
    shell: 'terminal',
    edit: 'compose',
    read: 'file',
    search: 'search',
    web: 'globe',
    other: 'code',
  };

  let hostEl: HTMLDivElement | undefined = $state();
  let viewportEl: HTMLDivElement | undefined = $state();
  let findInputEl: HTMLInputElement | undefined = $state();
  let scrollTop = $state(0);
  let viewportHeight = $state(640);
  let stickToBottom = $state(true);
  let showJumpBottom = $state(false);
  let expandedThinking = $state<Record<string, boolean>>({});
  let expandedGroups = $state<Record<string, boolean>>({});
  let expandedSteps = $state<Record<string, boolean>>({});
  let expandedTools = $state<Record<string, boolean>>({});
  let expandedFiles = $state<Record<string, boolean>>({});
  let copiedMsgId = $state<string | null>(null);
  let heightVersion = $state(0);
  let liveEnteringIds = $state<Record<string, boolean>>({});
  let imgDataUrls = $state<Record<string, string>>({});
  let liveThinkDurations = $state<Record<string, number>>({});
  let thinkStartedAt: Record<string, number> = {};

  // Text-selection floating Quote popover
  let quotePop = $state<{ text: string; x: number; y: number } | null>(null);

  // In-conversation ⌘F search bar
  let findOpen = $state(false);
  let findQuery = $state('');
  let findCursor = $state(0);

  let seenIds = new Set<string>();
  let lastTaskId = '';
  const measuredHeights = new Map<string, number>();
  const elementToId = new WeakMap<Element, string>();
  let resizeObserver: ResizeObserver | null = null;
  let viewportObserver: ResizeObserver | null = null;
  let pendingHeightRaf: number | null = null;
  let pendingScrollRaf: number | null = null;
  let pendingAnchorDelta = 0;

  const springScroll = createSpringScroll(() => viewportEl, (t) => (scrollTop = t));

  export function openFind() {
    findOpen = true;
    tick().then(() => {
      findInputEl?.focus();
      findInputEl?.select();
    });
  }

  export function closeFind() {
    findOpen = false;
    findQuery = '';
    findCursor = 0;
  }

  export function isFindOpen() {
    return findOpen;
  }

  const findMatches = $derived.by((): number[] => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: number[] = [];
    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      if (
        m.text.toLowerCase().includes(q) ||
        (m.thinking?.toLowerCase().includes(q) ?? false) ||
        (m.steps?.some((s) => s.title.toLowerCase().includes(q)) ?? false)
      ) {
        hits.push(i);
      }
    }
    return hits;
  });

  const activeFindItemId = $derived(
    findOpen && findMatches.length > 0 ? items[findMatches[Math.min(findCursor, findMatches.length - 1)]]?.id ?? null : null
  );

  function jumpToFindHit(indexInMatches: number) {
    if (!findMatches.length || !viewportEl) return;
    const clamped = ((indexInMatches % findMatches.length) + findMatches.length) % findMatches.length;
    findCursor = clamped;
    const rowIdx = findMatches[clamped];
    const targetY = Math.max(0, (layout.offsets[rowIdx] ?? 0) - 96);
    stickToBottom = false;
    springScroll.scrollTo(targetY);
  }

  $effect(() => {
    if (!findOpen) return;
    if (findMatches.length > 0) jumpToFindHit(0);
    else findCursor = 0;
  });

  const classifyTool = (label: string): ToolKind => {
    const t = label.trim();
    return TOOL_RULES.find(([, re]) => re.test(t))?.[0] ?? 'other';
  };
  const displayToolLabel = (label: string, kind: ToolKind) =>
    kind === 'shell' && label.trim().startsWith('$ ') ? label.trim().slice(2) : label.trim();
  const resolveFile = (p: string) =>
    p.startsWith('/') || p.startsWith('~/') || !projectDir ? p : `${projectDir.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;

  function splitDisplayPath(raw: string): { name: string; dir: string } {
    const root = projectDir.replace(/\/+$/, '');
    let rel = raw.trim();
    if (root && rel.startsWith(`${root}/`)) rel = rel.slice(root.length + 1);
    const slash = rel.lastIndexOf('/');
    if (slash < 0) return { name: rel, dir: '' };
    return { name: rel.slice(slash + 1), dir: rel.slice(0, slash) };
  }

  function extractToolImages(tools?: ToolActivityCard[]): string[] {
    if (!tools?.length) return [];
    const found: string[] = [];
    const imgPathRe = /(?:file:\/\/)?(\/[^\s"'`<>()]+?\.(?:png|jpe?g|webp|gif))/gi;
    for (const t of tools) {
      const hay = `${t.action_label}\n${t.tail_lines.join('\n')}`;
      for (const m of hay.matchAll(imgPathRe)) {
        const clean = m[1];
        if (clean && !found.includes(clean)) found.push(clean);
      }
    }
    return found.slice(0, 8);
  }

  function totalDiffStats(files: ChangedFile[]) {
    let additions = 0;
    let deletions = 0;
    let hasStats = false;
    for (const f of files) {
      if (f.additions !== null) { additions += f.additions; hasStats = true; }
      if (f.deletions !== null) { deletions += f.deletions; hasStats = true; }
    }
    return { additions, deletions, hasStats };
  }

  function estimateRowHeight(item: ChatItem): number {
    const lines = Math.max(1, Math.ceil((item.text?.length ?? 0) / 68));
    const hasCard = Boolean(item.turn_summary && (item.turn_summary.changed_files.length || item.turn_summary.preview_url));
    const hasImg = Boolean(item.attachments?.some(isImagePath));
    const hasSteps = Boolean(item.steps?.length);
    return (
      (item.role === 'user' ? 68 : 72) +
      Math.min(500, lines * 24) +
      (item.tools?.length ? 28 : 0) +
      (item.thinking ? 28 : 0) +
      (hasSteps ? 34 : 0) +
      (hasImg ? 124 : 0) +
      (item.approval ? 132 : 0) +
      (hasCard ? 42 : 0)
    );
  }

  async function copyMessage(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedMsgId = id;
      window.setTimeout(() => { if (copiedMsgId === id) copiedMsgId = null; }, 1500);
    } catch {
      // ignore
    }
  }

  function updateQuotePopover() {
    if (!onQuoteSelection || !hostEl || !viewportEl) {
      quotePop = null;
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      quotePop = null;
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2 || text.length > 2000) {
      quotePop = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const anchorEl = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
    if (!anchorEl || !viewportEl.contains(anchorEl) || !anchorEl.closest('.assistant-prose, .user-text')) {
      quotePop = null;
      return;
    }
    const rect = range.getBoundingClientRect();
    const hostRect = hostEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      quotePop = null;
      return;
    }
    const rawX = rect.left + rect.width / 2 - hostRect.left;
    const x = Math.max(48, Math.min(hostRect.width - 48, rawX));
    const y = Math.max(58, rect.top - hostRect.top - 36);
    quotePop = { text, x, y };
  }

  function applyQuoteSelection() {
    if (!quotePop) return;
    const text = quotePop.text;
    quotePop = null;
    window.getSelection()?.removeAllRanges();
    onQuoteSelection?.(text);
  }

  onMount(() => {
    resizeObserver = new ResizeObserver((entries) => {
      let changed = false;
      const curOffsets = layout.offsets;
      const curScroll = viewportEl?.scrollTop ?? 0;
      for (const entry of entries) {
        const id = elementToId.get(entry.target);
        if (!id) continue;
        const h = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
        if (h <= 0 || measuredHeights.get(id) === h) continue;
        if (!stickToBottom && !springScroll.isActive) {
          const idx = idToIndex.get(id);
          if (idx !== undefined) {
            const prevH = measuredHeights.get(id) ?? estimateRowHeight(items[idx]);
            if (curOffsets[idx] + prevH <= curScroll + 2) pendingAnchorDelta += h - prevH;
          }
        }
        measuredHeights.set(id, h);
        changed = true;
      }
      if (changed && pendingHeightRaf === null) {
        pendingHeightRaf = window.requestAnimationFrame(() => {
          pendingHeightRaf = null;
          heightVersion++;
          if (viewportEl) {
            if (stickToBottom) springScroll.chaseBottom();
            else if (pendingAnchorDelta !== 0) {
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
      viewportObserver = new ResizeObserver((e) => {
        const h = e[0]?.contentRect.height;
        if (h && Math.abs(h - viewportHeight) > 1) viewportHeight = h;
      });
      viewportObserver.observe(viewportEl);
    }
    document.addEventListener('selectionchange', updateQuotePopover);
  });

  onDestroy(() => {
    document.removeEventListener('selectionchange', updateQuotePopover);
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
      update(nextId: string) { elementToId.set(node, nextId); },
      destroy() { resizeObserver?.unobserve(node); },
    };
  }

  const idToIndex = $derived(new Map(items.map((m, i) => [m.id, i])));
  const layout = $derived.by(() => {
    void heightVersion;
    const offsets = new Float64Array(items.length + 1);
    for (let i = 0; i < items.length; i++) offsets[i + 1] = offsets[i] + (measuredHeights.get(items[i].id) ?? estimateRowHeight(items[i]));
    return { offsets, totalHeight: offsets[items.length] ?? 0 };
  });

  const visibleRange = $derived.by(() => {
    const n = items.length;
    if (!n) return { start: 0, end: 0 };
    const { offsets } = layout;
    const target = Math.max(0, scrollTop - 80);
    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] < target) lo = mid + 1;
      else hi = mid - 1;
    }
    let end = lo;
    const maxY = scrollTop + viewportHeight + 120;
    while (end < n && offsets[end] < maxY) end++;
    return { start: Math.max(0, lo - OVERSCAN), end: Math.min(n, end + OVERSCAN) };
  });

  const visibleItems = $derived(items.slice(visibleRange.start, visibleRange.end));
  const topSpacer = $derived(layout.offsets[visibleRange.start] ?? 0);
  const bottomSpacer = $derived(Math.max(0, layout.totalHeight - (layout.offsets[visibleRange.end] ?? 0)));
  const lastAssistantId = $derived.by(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].role === 'assistant') return items[i].id;
    return null;
  });

  // Lazily load data URLs for visible image attachments & tool images
  $effect(() => {
    const paths = new Set<string>();
    for (const item of visibleItems) {
      if (item.attachments) {
        for (const a of item.attachments) if (isImagePath(a)) paths.add(a);
      }
      for (const p of extractToolImages(item.tools)) paths.add(p);
    }
    for (const p of paths) {
      if (imgDataUrls[p]) continue;
      void loadImageDataUrl(p).then((url) => {
        if (url && !imgDataUrls[p]) imgDataUrls = { ...imgDataUrls, [p]: url };
      });
    }
  });

  // Track live thinking duration cleanly
  $effect(() => {
    const last = items.at(-1);
    if (!last || last.role !== 'assistant' || !last.thinking) return;
    if (isRunning && !last.text) {
      if (!thinkStartedAt[last.id]) thinkStartedAt[last.id] = Date.now();
    } else if (thinkStartedAt[last.id] && !liveThinkDurations[last.id]) {
      const elapsed = Date.now() - thinkStartedAt[last.id];
      if (elapsed >= 1000) liveThinkDurations = { ...liveThinkDurations, [last.id]: elapsed };
    }
  });

  $effect(() => {
    if (taskId !== lastTaskId) {
      lastTaskId = taskId;
      springScroll.cancel();
      stickToBottom = true;
      showJumpBottom = false;
      quotePop = null;
      closeFind();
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

  $effect(() => {
    const len = items.length;
    const last = items[len - 1];
    void last?.text.length;
    void last?.thinking?.length;
    void last?.tools?.length;
    void last?.steps?.length;
    if (len && seenIds.size) {
      const added: string[] = [];
      for (let i = Math.max(0, len - 3); i < len; i++) {
        if (!seenIds.has(items[i].id)) { seenIds.add(items[i].id); added.push(items[i].id); }
      }
      if (added.length && added.length <= 2) {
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
    } else if (len) {
      for (const m of items) seenIds.add(m.id);
    }
    if (stickToBottom && viewportEl) tick().then(() => viewportEl && stickToBottom && springScroll.chaseBottom());
  });

  function handleScroll(e: Event) {
    const el = e.currentTarget as HTMLDivElement;
    if (quotePop) quotePop = null;
    if (springScroll.isWriting || pendingScrollRaf !== null) return;
    pendingScrollRaf = window.requestAnimationFrame(() => {
      pendingScrollRaf = null;
      scrollTop = el.scrollTop;
      const dist = el.scrollHeight - (el.scrollTop + el.clientHeight);
      stickToBottom = dist < 76;
      showJumpBottom = dist > 200;
      if (el.scrollTop < 90 && hasOlder) onLoadOlder();
    });
  }

  const isThinkingOpen = (item: ChatItem) =>
    item.id in expandedThinking ? expandedThinking[item.id] : isRunning && item.id === lastAssistantId && !item.text;
  const isGroupOpen = (id: string, tools: ToolActivityCard[]) =>
    id in expandedGroups
      ? expandedGroups[id]
      : tools.some((t) => t.status === 'running') || (id === lastAssistantId && tools.some((t) => t.status === 'failed'));
  const isStepsOpen = (item: ChatItem, steps: TaskStep[]) =>
    item.id in expandedSteps
      ? expandedSteps[item.id]
      : (isRunning && item.id === lastAssistantId) || steps.some((s) => s.status === 'in_progress');

  function thinkingLabel(item: ChatItem, live: boolean): string {
    if (live) return i18n.t.thinkingActive;
    const ms = item.thinking_ms ?? liveThinkDurations[item.id];
    if (ms && ms >= 1000) return i18n.t.thoughtFor(Math.max(1, Math.round(ms / 1000)));
    return i18n.t.thinkingDone;
  }

  function summarizeStepsMeta(steps: TaskStep[]) {
    const done = steps.filter((s) => s.status === 'done').length;
    const active = steps.find((s) => s.status === 'in_progress') ?? null;
    return { done, total: steps.length, active };
  }

  function summarizeToolGroup(tools: ToolActivityCard[]): { label: string; failed: number; running: boolean } {
    const running = tools.find((t) => t.status === 'running');
    const failed = tools.filter((t) => t.status === 'failed').length;
    if (running) return { label: running.action_label, failed: 0, running: true };
    if (tools.length === 1) return { label: tools[0].action_label, failed, running: false };
    const c: StepCounts = { read: 0, edit: 0, shell: 0, search: 0, web: 0, other: 0, total: tools.length, failed };
    for (const t of tools) c[classifyTool(t.action_label)]++;
    return { label: i18n.t.summarizeSteps(c), failed, running: false };
  }
</script>

{#snippet fileRows(changed: ChangedFile[])}
  <div class="file-list" transition:macosSlide={{ duration: 180 }}>
    {#each changed as file}
      {@const parts = splitDisplayPath(file.path)}
      <button
        class="file-row"
        title={i18n.t.openFileTitle(file.path)}
        onclick={() => onOpenLocalPath?.(resolveFile(file.path))}
      >
        <Icon name="file" size={14} class="file-ico" />
        <span class="file-name">{parts.name}</span>
        {#if parts.dir}<span class="file-dir mono">{parts.dir}</span>{/if}
        {#if file.additions !== null || file.deletions !== null}
          <span class="file-stats mono">
            {#if file.additions !== null}<span class="stat-add">+{file.additions}</span>{/if}
            {#if file.deletions !== null}<span class="stat-del">-{file.deletions}</span>{/if}
          </span>
        {/if}
        <Icon name="arrow-up-right" size={12} class="file-open-ico" />
      </button>
    {/each}
  </div>
{/snippet}

<div class="stream-host" bind:this={hostEl}>
  {#if findOpen}
    <div class="find-bar-wrap" transition:macosPopover={{ origin: 'top right', y: -6, duration: 170 }}>
      <GlassSurface variant="menu" class="find-bar" shadow="float">
        <Icon name="search" size={14} class="find-ico" />
        <input
          bind:this={findInputEl}
          class="find-input"
          type="text"
          bind:value={findQuery}
          placeholder={i18n.t.findPlaceholder}
          onkeydown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              closeFind();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              jumpToFindHit(findCursor + (e.shiftKey ? -1 : 1));
            }
          }}
        />
        <span class="find-count mono">
          {findMatches.length ? `${Math.min(findCursor + 1, findMatches.length)}/${findMatches.length}` : i18n.t.findNoMatches}
        </span>
        <button class="find-nav" disabled={!findMatches.length} aria-label={i18n.t.findPrev} title={i18n.t.findPrev} onclick={() => jumpToFindHit(findCursor - 1)}>
          <Icon name="chevron-up" size={12} />
        </button>
        <button class="find-nav" disabled={!findMatches.length} aria-label={i18n.t.findNext} title={i18n.t.findNext} onclick={() => jumpToFindHit(findCursor + 1)}>
          <Icon name="chevron-down" size={12} />
        </button>
        <button class="find-nav" aria-label={i18n.t.closeError} title={i18n.t.closeError} onclick={closeFind}>
          <Icon name="close" size={12} />
        </button>
      </GlassSurface>
    </div>
  {/if}

  {#if quotePop}
    <div
      class="quote-pop-wrap"
      style="left: {quotePop.x}px; top: {quotePop.y}px;"
      transition:macosPop={{ y: 4, scale: 0.94, duration: 150 }}
    >
      <GlassSurface as="button" variant="menu" shadow="float" class="quote-pop-btn" onmousedown={(e) => e.preventDefault()} onclick={applyQuoteSelection}>
        <Icon name="quote" size={12} />
        <span>{i18n.t.quoteSelection}</span>
      </GlassSurface>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="viewport"
    bind:this={viewportEl}
    onscroll={handleScroll}
    onmouseup={updateQuotePopover}
    onwheel={() => springScroll.isActive && springScroll.cancel()}
    ontouchstart={() => springScroll.isActive && springScroll.cancel()}
  >
    <div class="stream-col">
      {#if hasOlder}
        <div class="older-bar"><button class="btn-older" onclick={onLoadOlder}>{i18n.t.loadEarlier}</button></div>
      {/if}

      {#if items.length === 0}
        <div class="welcome-prose">
          <h2 class="welcome-title">{taskTitle || folderName(projectDir) || i18n.t.newTask}</h2>
          <p class="welcome-lead">{i18n.t.welcomeLead}</p>
          {#if onQuickPrompt}
            <div class="quick-links">
              {#each i18n.t.draftChips as chip}
                <button class="quick-link" onclick={() => onQuickPrompt?.(chip.prompt)}>
                  <span>{chip.label}</span>
                  <Icon name="arrow-up-right" size={12} class="quick-arrow" />
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div style="height: {topSpacer}px" aria-hidden="true"></div>

        {#each visibleItems as item, vIdx (item.id)}
          {@const absIdx = visibleRange.start + vIdx}
          {@const nextIsAssistant = item.role === 'assistant' && items[absIdx + 1]?.role === 'assistant'}
          {@const hasSummary = Boolean(item.turn_summary && (item.turn_summary.changed_files.length || item.turn_summary.preview_url))}
          {@const compactSummary = Boolean(hasSummary && !item.text && nextIsAssistant && !item.turn_summary?.preview_url)}
          {@const userImages = item.role === 'user' ? (item.attachments ?? []).filter(isImagePath) : []}
          {@const userFiles = item.role === 'user' ? (item.attachments ?? []).filter((a) => !isImagePath(a)) : []}
          {@const toolImages = item.role === 'assistant' ? extractToolImages(item.tools) : []}
          <div
            class="row-wrap {nextIsAssistant ? 'is-continuation' : ''} {liveEnteringIds[item.id] ? 'is-live-enter' : ''} {activeFindItemId === item.id ? 'is-find-hit' : ''}"
            use:measureRow={item.id}
          >
            {#if item.role === 'user'}
              <div class="user-row">
                <div class="user-col">
                  {#if userImages.length > 0}
                    <div class="bubble-images">
                      {#each userImages as imgPath}
                        <button type="button" class="img-thumb-card" title={folderName(imgPath)} onclick={() => onPreviewImage?.(imgPath)}>
                          {#if imgDataUrls[imgPath]}
                            <img class="img-thumb" src={imgDataUrls[imgPath]} alt={folderName(imgPath)} loading="lazy" />
                          {:else}
                            <span class="img-thumb-fallback"><Icon name="image" size={16} /></span>
                          {/if}
                        </button>
                      {/each}
                    </div>
                  {/if}
                  {#if userFiles.length || item.text.trim()}
                    <div class="user-bubble">
                      {#if userFiles.length}
                        <div class="attach-list">
                          {#each userFiles as file}
                            <span class="attach-chip mono" title={file}>
                              <Icon name="file" size={12} class="attach-ico" />
                              <span>{folderName(file)}</span>
                            </span>
                          {/each}
                        </div>
                      {/if}
                      {#if item.text.trim()}<div class="user-text">{item.text}</div>{/if}
                    </div>
                  {/if}
                  {#if item.text.trim()}
                    <div class="turn-actions">
                      <button
                        class="action-ico-btn {copiedMsgId === item.id ? 'is-copied' : ''}"
                        title={copiedMsgId === item.id ? i18n.t.copied : i18n.t.copy}
                        aria-label={i18n.t.copy}
                        onclick={() => copyMessage(item.id, item.text)}
                      >
                        <Icon name={copiedMsgId === item.id ? 'check' : 'copy'} size={14} />
                      </button>
                      {#if onQuickPrompt}
                        <button
                          class="action-ico-btn"
                          title={i18n.t.reuse}
                          aria-label={i18n.t.reuse}
                          onclick={() => onQuickPrompt?.(item.text)}
                        >
                          <Icon name="reply" size={14} />
                        </button>
                      {/if}
                    </div>
                  {/if}
                </div>
              </div>
            {:else if item.role === 'system'}
              <div class="sys-row">
                <div class="sys-pill">
                  <Icon name="alert" size={14} class="sys-ico" />
                  <span class="sys-text">{item.text}</span>
                  {#if onRetryFrom}
                    <button class="sys-retry-btn" onclick={() => onRetryFrom?.(item.seq)}>
                      <Icon name="refresh" size={12} />
                      <span>{i18n.t.retryBtn}</span>
                    </button>
                  {/if}
                </div>
              </div>
            {:else}
              <article class="assistant-turn">
                {#if item.thinking || item.steps?.length || item.tools?.length || compactSummary}
                  <div class="trace-stack">
                    {#if item.thinking}
                      {@const thinkOpen = isThinkingOpen(item)}
                      {@const thinkingLive = isRunning && item.id === lastAssistantId && !item.text}
                      <div class="activity-group">
                        <button class="activity-toggle" onclick={() => (expandedThinking[item.id] = !thinkOpen)}>
                          <span class="activity-title {thinkingLive ? 'shimmer-text' : ''}">
                            {thinkingLabel(item, thinkingLive)}
                          </span>
                          <Icon name="chevron-right" size={12} class="chev-svg {thinkOpen ? 'is-open' : ''}" />
                        </button>
                        {#if thinkOpen}
                          <div class="thinking-rail" transition:macosSlide={{ duration: 180 }}>
                            <LiteMarkdown text={item.thinking.replace(/\*\*\*\*/g, '**\n\n**')} onOpenUrl={onOpenPreview} {onOpenLocalPath} {onPreviewImage} />
                          </div>
                        {/if}
                      </div>
                    {/if}

                    {#if item.steps?.length}
                      {@const stepsOpen = isStepsOpen(item, item.steps)}
                      {@const stepMeta = summarizeStepsMeta(item.steps)}
                      <div class="activity-group steps-group">
                        <button class="activity-toggle" onclick={() => (expandedSteps[item.id] = !stepsOpen)}>
                          <span class="activity-title {stepMeta.active ? 'shimmer-text' : ''}">
                            {stepMeta.active ? stepMeta.active.title : i18n.t.stepsSummary(stepMeta.done, stepMeta.total)}
                          </span>
                          {#if stepMeta.active}
                            <span class="steps-ratio mono">{stepMeta.done}/{stepMeta.total}</span>
                          {/if}
                          <Icon name="chevron-right" size={12} class="chev-svg {stepsOpen ? 'is-open' : ''}" />
                        </button>
                        {#if stepsOpen}
                          <div class="steps-rail" transition:macosSlide={{ duration: 180 }}>
                            {#each item.steps as step, sIdx (sIdx)}
                              <div class="step-row step-{step.status}">
                                <span class="step-ico">
                                  {#if step.status === 'done'}
                                    <Icon name="check" size={14} />
                                  {:else if step.status === 'failed'}
                                    <Icon name="close" size={14} />
                                  {:else}
                                    <Icon name="circle" size={14} />
                                  {/if}
                                </span>
                                <span class="step-title {step.status === 'in_progress' ? 'shimmer-text' : ''}">{step.title}</span>
                              </div>
                            {/each}
                          </div>
                        {/if}
                      </div>
                    {/if}

                    {#if item.tools?.length}
                      {@const open = isGroupOpen(item.id, item.tools)}
                      {@const meta = summarizeToolGroup(item.tools)}
                      <div class="activity-group">
                        <button class="activity-toggle" onclick={() => (expandedGroups[item.id] = !open)}>
                          <span class="activity-title {meta.running ? 'shimmer-text' : ''}">{meta.label}</span>
                          {#if meta.failed > 0}
                            <span class="activity-failed">· {i18n.t.failedSteps(meta.failed)}</span>
                          {/if}
                          <Icon name="chevron-right" size={12} class="chev-svg {open ? 'is-open' : ''}" />
                        </button>
                        {#if open}
                          <div class="activity-rail" transition:macosSlide={{ duration: 180 }}>
                            {#each item.tools as tool (tool.tool_id)}
                              {@const kind = classifyTool(tool.action_label)}
                              <div class="rail-item">
                                <div class="rail-row">
                                  <button class="rail-btn" onclick={() => (expandedTools[tool.tool_id] = !expandedTools[tool.tool_id])}>
                                    <span class="rail-kind-ico kind-{tool.status}">
                                      <Icon name={TOOL_ICONS[kind]} size={14} />
                                    </span>
                                    <span class="rail-label {kind === 'shell' ? 'mono rail-shell' : ''} {tool.status === 'running' ? 'shimmer-text' : ''}">
                                      {displayToolLabel(tool.action_label, kind)}
                                    </span>
                                    {#if tool.status === 'failed'}
                                      <span class="rail-failed-tag">{i18n.t.stepFailed}</span>
                                    {/if}
                                    {#if tool.tail_lines.length}
                                      <span class="rail-hint mono">{expandedTools[tool.tool_id] ? i18n.t.collapse : i18n.t.tailLines(tool.tail_lines.length)}</span>
                                    {/if}
                                  </button>
                                  {#if tool.log_file_path && onOpenLocalPath}
                                    <button class="rail-open-log" title={i18n.t.openFullLog} onclick={() => onOpenLocalPath?.(tool.log_file_path!)}>
                                      <span>{i18n.t.logLink}</span>
                                      <Icon name="arrow-up-right" size={12} />
                                    </button>
                                  {/if}
                                </div>
                                {#if expandedTools[tool.tool_id] && tool.tail_lines.length}
                                  <pre class="rail-log mono" transition:macosSlide={{ duration: 160 }}>{tool.tail_lines.join('\n')}</pre>
                                {/if}
                              </div>
                            {/each}
                          </div>
                        {/if}
                      </div>
                    {/if}

                    {#if compactSummary && item.turn_summary}
                      {@const filesOpen = Boolean(expandedFiles[item.id])}
                      {@const changed = item.turn_summary.changed_files}
                      {@const stats = totalDiffStats(changed)}
                      <div class="activity-group">
                        <button class="activity-toggle" onclick={() => (expandedFiles[item.id] = !filesOpen)}>
                          <span class="activity-title">{i18n.t.modifiedFiles(changed.length)}</span>
                          {#if stats.hasStats}
                            <span class="summary-stats mono"><span class="stat-add">+{stats.additions}</span><span class="stat-del">-{stats.deletions}</span></span>
                          {/if}
                          <Icon name="chevron-right" size={12} class="chev-svg {filesOpen ? 'is-open' : ''}" />
                        </button>
                        {#if filesOpen}
                          <div class="activity-rail">{@render fileRows(changed)}</div>
                        {/if}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if toolImages.length > 0}
                  <div class="turn-images">
                    {#each toolImages as imgPath}
                      <button type="button" class="img-thumb-card" title={folderName(imgPath)} onclick={() => onPreviewImage?.(imgPath)}>
                        {#if imgDataUrls[imgPath]}
                          <img class="img-thumb" src={imgDataUrls[imgPath]} alt={folderName(imgPath)} loading="lazy" />
                        {:else}
                          <span class="img-thumb-fallback"><Icon name="image" size={16} /></span>
                        {/if}
                      </button>
                    {/each}
                  </div>
                {/if}

                {#if item.text}
                  <div class="assistant-prose"><LiteMarkdown text={item.text} onOpenUrl={onOpenPreview} {onOpenLocalPath} {onPreviewImage} /></div>
                {:else if isRunning && item.id === lastAssistantId}
                  <div class="working-hint shimmer-text">{i18n.t.workingHint}</div>
                {/if}

                {#if item.approval}
                  <div class="approval-card">
                    <div class="approval-head">
                      <Icon name="shield" size={14} class="approval-ico" />
                      <span class="approval-badge">{i18n.t.approvalBadge}</span>
                      {#if item.approval.reason}<span class="approval-reason">{item.approval.reason}</span>{/if}
                    </div>
                    <div class="approval-cmd-wrap">
                      <span class="approval-prompt mono" aria-hidden="true">$</span>
                      <code class="approval-cmd mono">{item.approval.command}</code>
                    </div>
                    {#if item.approval.resolved === 'pending'}
                      <div class="approval-actions">
                        <button class="btn-allow btn-sm-pill" onclick={() => onApprove(item.approval!.approval_id, true)}>
                          {i18n.t.allowBtn}
                        </button>
                        <button class="btn-danger btn-sm-pill" onclick={() => onApprove(item.approval!.approval_id, false)}>
                          {i18n.t.denyBtn}
                        </button>
                      </div>
                    {:else}
                      <div class="approval-resolved {item.approval.resolved === 'allowed' ? 'is-allowed' : 'is-denied'}">
                        <Icon name={item.approval.resolved === 'allowed' ? 'check' : 'close'} size={14} />
                        <span>{item.approval.resolved === 'allowed' ? i18n.t.approvedMsg : i18n.t.deniedMsg}</span>
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if hasSummary && !compactSummary && item.turn_summary}
                  {@const filesOpen = Boolean(expandedFiles[item.id])}
                  {@const changed = item.turn_summary.changed_files}
                  {@const stats = totalDiffStats(changed)}
                  <div class="summary-bar">
                    <div class="summary-top">
                      {#if changed.length}
                        <button class="summary-files-btn" onclick={() => (expandedFiles[item.id] = !filesOpen)}>
                          <span class="summary-label">{i18n.t.modifiedFiles(changed.length)}</span>
                          {#if stats.hasStats}
                            <span class="summary-stats mono"><span class="stat-add">+{stats.additions}</span><span class="stat-del">-{stats.deletions}</span></span>
                          {/if}
                          <Icon name="chevron-right" size={12} class="chev-svg {filesOpen ? 'is-open' : ''}" />
                        </button>
                      {:else}
                        <span class="summary-preview-label">{i18n.t.previewReady}</span>
                      {/if}
                      {#if item.turn_summary.preview_url}
                        <button class="btn-preview" onclick={() => onOpenPreview(item.turn_summary!.preview_url!)}>
                          <span>{i18n.t.openPreview}</span>
                          <Icon name="arrow-up-right" size={12} />
                        </button>
                      {/if}
                    </div>
                    {#if filesOpen && changed.length}
                      {@render fileRows(changed)}
                    {/if}
                  </div>
                {/if}

                {#if item.text && !(isRunning && item.id === lastAssistantId)}
                  <div class="msg-actions {item.id === lastAssistantId ? 'is-latest' : ''}">
                    <button
                      class="action-ico-btn {copiedMsgId === item.id ? 'is-copied' : ''}"
                      title={copiedMsgId === item.id ? i18n.t.copied : i18n.t.copyReply}
                      aria-label={i18n.t.copyReply}
                      onclick={() => copyMessage(item.id, item.text)}
                    >
                      <Icon name={copiedMsgId === item.id ? 'check' : 'copy'} size={14} />
                    </button>
                    {#if onQuoteSelection || onQuickPrompt}
                      <button
                        class="action-ico-btn"
                        title={i18n.t.quoteToComposer}
                        aria-label={i18n.t.quoteToComposer}
                        onclick={() => (onQuoteSelection ? onQuoteSelection(item.text) : onQuickPrompt?.(item.text))}
                      >
                        <Icon name="reply" size={14} />
                      </button>
                    {/if}
                  </div>
                {/if}
              </article>
            {/if}
          </div>
        {/each}

        {#if isRunning && items.at(-1)?.role === 'user'}
          <div class="row-wrap is-live-enter">
            <div class="working-hint shimmer-text">{i18n.t.workingHint}</div>
          </div>
        {/if}

        <div style="height: {bottomSpacer}px" aria-hidden="true"></div>
      {/if}
    </div>
  </div>

  {#if showJumpBottom && items.length > 0}
    <div class="jump-wrap" transition:macosPop={{ y: 10, scale: 0.82, duration: 220 }}>
      <GlassSurface
        as="button"
        variant="orb"
        shadow="float"
        class="jump-bottom"
        title={i18n.t.jumpBottom}
        ariaLabel={i18n.t.jumpBottom}
        onclick={() => {
          if (!viewportEl) return;
          stickToBottom = true;
          showJumpBottom = false;
          springScroll.scrollTo(viewportEl.scrollHeight);
        }}
      >
        <Icon name="arrow-down" size={14} />
      </GlassSurface>
    </div>
  {/if}
</div>

<style>
  .stream-host { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .viewport { flex: 1; overflow-y: auto; padding: 52px 28px 176px; contain: strict; overscroll-behavior-y: auto; }
  .stream-col { max-width: var(--stream-max-width); margin: 0 auto; width: 100%; }

  .find-bar-wrap { position: absolute; top: 9px; right: 54px; z-index: var(--z-floating); }
  .find-bar-wrap :global(.find-bar) { height: 30px; display: flex; align-items: center; gap: 4px; padding: 0 5px 0 10px; border-radius: 999px; }
  .find-bar-wrap :global(.find-ico) { color: var(--text-muted); flex-shrink: 0; }
  .find-input { width: 188px; border: none; outline: none; background: transparent; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .find-input::placeholder { color: var(--text-faint); }
  .find-count { font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; color: var(--text-muted); padding: 0 4px; flex-shrink: 0; }
  .find-nav { width: 22px; height: 22px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--text-secondary); }
  .find-nav:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }

  .quote-pop-wrap { position: absolute; transform: translateX(-50%); z-index: var(--z-floating); }
  .quote-pop-wrap :global(.quote-pop-btn) { height: 28px; padding: 0 11px; border-radius: 999px; display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-primary); }
  .quote-pop-wrap :global(.quote-pop-btn:hover) { background: var(--bg-elevated-subtle); }

  .older-bar { display: flex; justify-content: center; padding: 4px 0 20px; }
  .btn-older { font-size: var(--fs-ui); line-height: var(--lh-ui); padding: 5px 14px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg-surface); color: var(--text-muted); }
  .btn-older:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); color: var(--text-primary); }
  .welcome-prose { padding-top: 12vh; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 12px; }
  .welcome-title { font-size: var(--fs-h1); line-height: var(--lh-h1); font-weight: 600; letter-spacing: -0.022em; color: var(--text-primary); }
  .welcome-lead { font-size: var(--fs-content); line-height: var(--lh-content); color: var(--text-muted); max-width: 480px; }
  .quick-links { margin-top: 8px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  .quick-link { padding: 6px 13px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg-surface); color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); display: inline-flex; align-items: center; gap: 5px; }
  .quick-link:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); color: var(--text-primary); }
  .quick-link :global(.quick-arrow) { color: var(--text-faint); transition: transform 180ms var(--ease-spring-crisp), color 140ms ease; }
  .quick-link:hover :global(.quick-arrow) { color: var(--text-secondary); transform: translate(1.5px, -1.5px); }

  .row-wrap { padding-bottom: 24px; border-radius: var(--radius-md); }
  .row-wrap.is-continuation { padding-bottom: 10px; }
  .row-wrap.is-find-hit .user-bubble { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .row-wrap.is-find-hit .assistant-turn { border-radius: var(--radius-md); background: var(--bg-surface); box-shadow: -2px 0 0 0 var(--accent), 0 0 0 6px var(--bg-surface); }
  .row-wrap.is-find-hit .sys-pill { box-shadow: 0 0 0 1px var(--accent); }
  @keyframes turn-enter { from { opacity: 0; transform: translate3d(0, 5px, 0); } to { opacity: 1; transform: none; } }
  .row-wrap.is-live-enter { animation: turn-enter 200ms var(--ease-spring-smooth) both; }

  .user-row { display: flex; justify-content: flex-end; padding-left: 72px; }
  .user-col { max-width: 100%; display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
  .bubble-images { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
  .turn-images { display: flex; flex-wrap: wrap; gap: 8px; }
  .img-thumb-card { padding: 0; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-strong); background: var(--bg-code); display: inline-flex; align-items: center; justify-content: center; max-width: 220px; max-height: 140px; transition: border-color 140ms ease, box-shadow 160ms ease; }
  .img-thumb-card:hover { border-color: var(--border-focus); box-shadow: var(--glass-shadow-subtle); }
  .img-thumb { display: block; max-width: 220px; max-height: 140px; object-fit: cover; }
  .img-thumb-fallback { width: 64px; height: 48px; display: inline-flex; align-items: center; justify-content: center; color: var(--text-muted); }

  .user-bubble { max-width: 100%; width: fit-content; background: var(--bg-user-bubble); border: 1px solid var(--border); border-radius: 18px; padding: 10px 16px; color: var(--text-primary); }
  .user-text { white-space: pre-wrap; word-break: break-word; font-size: var(--fs-content); line-height: var(--lh-content); letter-spacing: -0.01em; }
  .attach-list { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
  .attach-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--bg-canvas); border: 1px solid var(--border); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); }
  .attach-chip :global(.attach-ico) { color: var(--text-muted); }

  .turn-actions { display: flex; align-items: center; justify-content: flex-end; gap: 2px; opacity: 0; transition: opacity 140ms ease; }
  .user-col:hover .turn-actions, .turn-actions:focus-within { opacity: 1; }

  .sys-row { display: flex; justify-content: flex-start; }
  .sys-pill { width: 100%; padding: 9px 12px 9px 13px; border-radius: var(--radius-lg); background: var(--bg-error-solid); border: 1px solid var(--red-border); color: var(--red); font-size: var(--fs-ui); line-height: var(--lh-ui); display: flex; align-items: center; gap: 9px; }
  .sys-pill :global(.sys-ico) { flex-shrink: 0; color: var(--red); }
  .sys-text { white-space: pre-wrap; word-break: break-word; flex: 1; min-width: 0; }
  .sys-retry-btn { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 9px; border-radius: var(--radius-sm); border: 1px solid var(--red-border); background: var(--bg-elevated); color: var(--red); font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; flex-shrink: 0; }
  .sys-retry-btn:hover { background: var(--red-solid); border-color: var(--red-solid); color: var(--on-solid); }

  .assistant-turn { display: flex; flex-direction: column; gap: 10px; }
  .trace-stack { display: flex; flex-direction: column; gap: 3px; }
  .assistant-turn :global(.chev-svg) { color: var(--text-faint); transform: rotate(0deg); transition: transform 180ms var(--ease-spring-crisp), color 140ms ease; flex-shrink: 0; }
  .assistant-turn :global(.chev-svg.is-open) { transform: rotate(90deg); }

  .activity-group { display: flex; flex-direction: column; gap: 4px; max-width: 100%; }
  .activity-toggle { align-self: flex-start; max-width: 100%; display: inline-flex; align-items: center; gap: 5px; padding: 2px 4px 2px 0; color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 400; transition: color 140ms ease; }
  .activity-toggle:hover { color: var(--text-primary); }
  .activity-toggle:hover :global(.chev-svg) { color: var(--text-secondary); }
  .activity-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .activity-failed { color: var(--red); font-size: var(--fs-ui); line-height: var(--lh-ui); flex-shrink: 0; opacity: 0.85; }
  .steps-ratio { font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; color: var(--text-faint); flex-shrink: 0; }

  .activity-rail, .thinking-rail, .steps-rail { margin-left: 3px; padding-left: 12px; border-left: 1px solid var(--rail); }
  .activity-rail { display: flex; flex-direction: column; gap: 2px; padding-top: 2px; padding-bottom: 4px; }
  .thinking-rail { padding-top: 4px; padding-bottom: 4px; }
  .thinking-rail :global(.md) { font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); gap: 6px; }
  .thinking-rail :global(.md strong) { font-weight: 500; color: var(--text-secondary); }

  .steps-rail { display: flex; flex-direction: column; gap: 5px; padding-top: 4px; padding-bottom: 4px; }
  .step-row { display: flex; align-items: center; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-secondary); }
  .step-ico { width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--text-faint); }
  .step-row.step-done .step-ico { color: var(--text-muted); }
  .step-row.step-done .step-title { color: var(--text-muted); }
  .step-row.step-in_progress .step-ico { color: var(--text-primary); }
  .step-row.step-failed .step-ico { color: var(--red); }
  .step-row.step-failed .step-title { color: var(--red); }
  .step-row.step-skipped .step-title { color: var(--text-faint); text-decoration: line-through; }
  .step-title { flex: 1; min-width: 0; }

  .rail-item { display: flex; flex-direction: column; gap: 4px; }
  .rail-row { display: flex; align-items: center; gap: 4px; }
  .rail-btn { flex: 1; min-width: 0; border-radius: var(--radius-sm); display: flex; align-items: center; gap: 8px; padding: 3px 6px 3px 2px; text-align: left; color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); transition: background-color 120ms ease, color 120ms ease; }
  .rail-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .rail-kind-ico { width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--text-faint); }
  .rail-btn:hover .rail-kind-ico { color: var(--text-secondary); }
  .rail-kind-ico.kind-running { color: var(--text-secondary); }
  .rail-kind-ico.kind-failed { color: var(--red); }
  .rail-failed-tag { color: var(--red); font-size: var(--fs-code); line-height: var(--lh-code); flex-shrink: 0; opacity: 0.85; }
  .rail-open-log { padding: 2px 6px; border-radius: var(--radius-sm); font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0; }
  .rail-open-log:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .rail-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rail-shell { font-size: var(--fs-code); line-height: var(--lh-code); }
  .rail-hint { color: var(--text-faint); font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; flex-shrink: 0; }
  .rail-log { margin: 2px 0 6px 24px; max-height: 280px; overflow: auto; overscroll-behavior: contain; padding: 9px 12px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-code); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); white-space: pre-wrap; }

  .assistant-prose { padding: 0; }
  .working-hint { font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); padding: 2px 0; }

  @keyframes text-shimmer {
    0% { background-position: 120% 0; }
    100% { background-position: -120% 0; }
  }
  .shimmer-text {
    background: linear-gradient(90deg, var(--text-muted) 0%, var(--text-muted) 36%, var(--text-primary) 50%, var(--text-muted) 64%, var(--text-muted) 100%);
    background-size: 220% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    animation: text-shimmer 1.8s linear infinite;
  }

  .approval-card { margin-top: 2px; padding: 13px 15px; border-radius: var(--radius-lg); border: 1px solid var(--border-strong); background: var(--bg-elevated); box-shadow: var(--glass-shadow-subtle); display: flex; flex-direction: column; gap: 10px; }
  .approval-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .approval-head :global(.approval-ico) { color: var(--text-secondary); }
  .approval-badge { font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 600; color: var(--text-primary); }
  .approval-reason { font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); }
  .approval-cmd-wrap { display: flex; align-items: flex-start; gap: 8px; padding: 9px 12px; border-radius: var(--radius-md); background: var(--bg-code); border: 1px solid var(--border); }
  .approval-prompt { color: var(--text-faint); font-size: var(--fs-code); line-height: var(--lh-code); user-select: none; }
  .approval-cmd { flex: 1; min-width: 0; color: var(--text-primary); font-size: var(--fs-code); line-height: var(--lh-code); overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
  .approval-actions { display: flex; align-items: center; gap: 8px; }
  .approval-actions :global(.btn-sm-pill), .btn-sm-pill { height: 28px; padding: 0 13px; font-size: var(--fs-ui); line-height: var(--lh-ui); border-radius: var(--radius-md); }
  .approval-resolved { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .approval-resolved.is-allowed, .stat-add { color: var(--green); }
  .approval-resolved.is-denied, .stat-del { color: var(--red); }

  /* Antigravity / Codex hairline editorial changed-files band (zero filled pill, zero status dot) */
  .summary-bar { margin-top: 2px; padding: 7px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; }
  .summary-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .summary-files-btn { padding: 2px 4px 2px 0; display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); transition: color 140ms ease; }
  .summary-files-btn:hover { color: var(--text-primary); }
  .summary-files-btn:hover :global(.chev-svg) { color: var(--text-secondary); }
  .summary-label { color: inherit; }
  .summary-preview-label { padding: 2px 0; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); }
  .summary-stats, .file-stats { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; font-weight: 500; flex-shrink: 0; }
  .btn-preview { height: 26px; padding: 0 10px; border-radius: var(--radius-sm); border: 1px solid var(--border-strong); background: transparent; color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; display: inline-flex; align-items: center; gap: 4px; transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease; }
  .btn-preview:hover { background: var(--bg-surface-hover); border-color: var(--border-focus); color: var(--text-primary); }

  .file-list { display: flex; flex-direction: column; gap: 1px; padding: 2px 0; }
  .file-row { width: 100%; padding: 4px 6px 4px 2px; border-radius: var(--radius-sm); display: flex; align-items: center; gap: 7px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-secondary); text-align: left; transition: background-color 120ms ease, color 120ms ease; }
  .file-row:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .file-row :global(.file-ico) { color: var(--text-faint); flex-shrink: 0; }
  .file-row:hover :global(.file-ico) { color: var(--text-secondary); }
  .file-row :global(.file-open-ico) { color: var(--text-faint); opacity: 0; transition: opacity 120ms ease; flex-shrink: 0; }
  .file-row:hover :global(.file-open-ico) { opacity: 1; }
  .file-name { font-weight: 500; color: var(--text-primary); flex-shrink: 0; }
  .file-dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); }

  /* Flush-left inline action row beneath completed replies (Antigravity / Codex / Cursor pattern) */
  .msg-actions { display: flex; align-items: center; gap: 2px; margin-top: -2px; margin-left: -4px; opacity: 0; transition: opacity 140ms ease; }
  .msg-actions.is-latest, .assistant-turn:hover .msg-actions, .msg-actions:focus-within { opacity: 1; }
  .action-ico-btn { width: 28px; height: 28px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--text-faint); transition: background-color 120ms ease, color 120ms ease; }
  .action-ico-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .action-ico-btn.is-copied { color: var(--green); }

  .jump-wrap { position: absolute; bottom: 112px; left: 50%; transform: translateX(-50%); z-index: var(--z-jump); }
  .jump-wrap :global(.jump-bottom) { width: 30px; height: 30px; border-radius: 50%; color: var(--text-secondary); }
  .jump-wrap :global(.jump-bottom:hover) { color: var(--text-primary); }

  @media (prefers-reduced-motion: reduce) {
    .row-wrap.is-live-enter { animation: none; }
    .shimmer-text { animation: none; background: none; color: var(--text-muted); }
    .msg-actions, .turn-actions { transition: none; }
  }
</style>
