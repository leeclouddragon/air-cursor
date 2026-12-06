<script lang="ts">
  // 120Hz virtualized conversation stream with categorized CLI traces, inline diffs & checkpoint bar.
  import { onDestroy, onMount, tick } from 'svelte';
  import CliIcon from './CliIcon.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n, type StepCounts } from './i18n.svelte';
  import { folderName, shortPath } from './helpers';
  import { GlassSurface, GlassSwap } from './liquid-glass';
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

  type ToolKind = 'shell' | 'edit' | 'read' | 'search' | 'web' | 'other';
  const OVERSCAN = 6;
  const TOOL_RULES: [ToolKind, RegExp][] = [
    ['shell', /^(?:\$ |run |bash|exec |shell)/i],
    ['edit', /^(?:edited? |write |updated |patch |create |delete |修改|更新|通过 )/i],
    ['read', /^(?:read |inspect |view |open |读取)/i],
    ['search', /^(?:search |grep |glob |find |list |搜索)/i],
    ['web', /^(?:web |fetch |browse )/i],
  ];
  const TOOL_ICONS: Record<Exclude<ToolKind, 'other'>, IconName> = {
    shell: 'terminal',
    edit: 'compose',
    read: 'file',
    search: 'search',
    web: 'globe',
  };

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
  let liveEnteringIds = $state<Record<string, boolean>>({});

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

  const classifyTool = (label: string): ToolKind => {
    const t = label.trim();
    return TOOL_RULES.find(([, re]) => re.test(t))?.[0] ?? 'other';
  };
  const displayToolLabel = (label: string, kind: ToolKind) =>
    kind === 'shell' && label.trim().startsWith('$ ') ? label.trim().slice(2) : label.trim();
  const resolveFile = (p: string) =>
    p.startsWith('/') || p.startsWith('~/') || !projectDir ? p : `${projectDir.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
  const diffLineClass = (l: string) =>
    /^(?:\+\+\+|---|@@|diff )/.test(l) ? 'dl-hunk' : l.startsWith('+') ? 'dl-add' : l.startsWith('-') ? 'dl-del' : '';

  function totalDiffStats(files: FileChange[]) {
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
    return (item.role === 'user' ? 72 : 80) + Math.min(500, lines * 26) + (item.tools?.length ? 42 : 0) + (item.thinking ? 36 : 0) + (item.approval ? 136 : 0) + (hasCard ? 54 : 0);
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

  $effect(() => onMountedCountChange?.(visibleItems.length));

  $effect(() => {
    if (taskId !== lastTaskId) {
      lastTaskId = taskId;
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

  $effect(() => {
    const len = items.length;
    const last = items[len - 1];
    void last?.text.length;
    void last?.thinking?.length;
    void last?.tools?.length;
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
    id in expandedGroups ? expandedGroups[id] : tools.some((t) => t.status === 'running' || t.status === 'failed');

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
      const text = await onLoadFileDiff(snapshotId, filePath);
      openDiffs = { ...openDiffs, [key]: { loading: false, text: text || i18n.t.noTextDiff } };
    } catch (err) {
      openDiffs = { ...openDiffs, [key]: { loading: false, error: typeof err === 'string' ? err : err instanceof Error ? err.message : i18n.t.failedDiff } };
    }
  }

  function formatDateStamp(ts: number): string {
    try {
      return new Intl.DateTimeFormat(i18n.locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
    } catch {
      return '';
    }
  }

  function groupSummary(tools: ToolActivityCard[]): string {
    const running = tools.find((t) => t.status === 'running');
    if (running) return running.action_label;
    if (tools.length === 1) return tools[0].action_label;
    const c: StepCounts = { read: 0, edit: 0, shell: 0, search: 0, web: 0, other: 0, total: tools.length, failed: 0 };
    for (const t of tools) {
      if (t.status === 'failed') c.failed++;
      c[classifyTool(t.action_label)]++;
    }
    return i18n.t.summarizeSteps(c);
  }

  const groupStatus = (tools: ToolActivityCard[]) =>
    tools.some((t) => t.status === 'running') ? 'running' : tools.some((t) => t.status === 'failed') ? 'failed' : 'done';
</script>

<div class="stream-host">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="viewport"
    bind:this={viewportEl}
    onscroll={handleScroll}
    onwheel={() => springScroll.isActive && springScroll.cancel()}
    ontouchstart={() => springScroll.isActive && springScroll.cancel()}
  >
    <div class="stream-col">
      {#if hasOlder}
        <div class="older-bar"><button class="btn-older" onclick={onLoadOlder}>{i18n.t.loadEarlier}</button></div>
      {:else if items.length > 0}
        <div class="thread-stamp">
          {#if cliType}
            <span class="stamp-agent"><CliIcon type={cliType} size={12.5} /><span>{cliName || cliType}</span></span>
            {#if modelLabel}<span class="stamp-dot" aria-hidden="true">·</span><span>{modelLabel}</span>{/if}
            <span class="stamp-dot" aria-hidden="true">·</span>
          {/if}
          <span>{formatDateStamp(items[0]?.created_at ?? createdAt)}</span>
          {#if projectDir}
            <span class="stamp-dot" aria-hidden="true">·</span>
            {#if onOpenLocalPath}
              <button class="stamp-path mono" title={i18n.t.openInFinder} onclick={() => onOpenLocalPath?.(projectDir)}>{shortPath(projectDir)}</button>
            {:else}
              <span class="stamp-path mono">{shortPath(projectDir)}</span>
            {/if}
          {/if}
        </div>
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
                  <Icon name="arrow-up-right" size={11} class="quick-arrow" />
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div style="height: {topSpacer}px" aria-hidden="true"></div>

        {#each visibleItems as item (item.id)}
          <div class="row-wrap {liveEnteringIds[item.id] ? 'is-live-enter' : ''}" use:measureRow={item.id}>
            {#if item.role === 'user'}
              <div class="user-row">
                <div class="user-col">
                  <div class="user-bubble">
                    {#if item.attachments?.length}
                      <div class="attach-list">
                        {#each item.attachments as file}<span class="attach-chip mono" title={file}>{folderName(file)}</span>{/each}
                      </div>
                    {/if}
                    <div class="user-text">{item.text}</div>
                  </div>
                  <div class="turn-actions">
                    <button class="turn-act-btn {copiedMsgId === item.id ? 'is-copied' : ''}" onclick={() => copyMessage(item.id, item.text)}>
                      <GlassSwap text={copiedMsgId === item.id ? i18n.t.copied : i18n.t.copy} />
                    </button>
                    {#if onQuickPrompt}
                      <button class="turn-act-btn" onclick={() => onQuickPrompt?.(item.text)}>{i18n.t.reuse}</button>
                    {/if}
                  </div>
                </div>
              </div>
            {:else if item.role === 'system'}
              <div class="sys-row"><div class="sys-pill">{item.text}</div></div>
            {:else}
              <article class="assistant-turn">
                {#if item.thinking}
                  {@const thinkOpen = isThinkingOpen(item)}
                  <div class="activity-group">
                    <button class="activity-toggle" onclick={() => (expandedThinking[item.id] = !thinkOpen)}>
                      <span class="dot {isRunning && item.id === lastAssistantId && !item.text ? 'dot-running is-pulsing' : 'dot-think'}"></span>
                      <span class="activity-title">{isRunning && item.id === lastAssistantId && !item.text ? i18n.t.thinkingActive : i18n.t.thinkingDone}</span>
                      <Icon name="chevron-right" size={11} class="chev-svg {thinkOpen ? 'is-open' : ''}" />
                    </button>
                    {#if thinkOpen}
                      <div class="thinking-rail" transition:macosSlide={{ duration: 200 }}>
                        <LiteMarkdown text={item.thinking.replace(/\*\*\*\*/g, '**\n\n**')} onOpenUrl={onOpenPreview} {onOpenLocalPath} />
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.tools?.length}
                  {@const open = isGroupOpen(item.id, item.tools)}
                  {@const gStatus = groupStatus(item.tools)}
                  <div class="activity-group">
                    <button class="activity-toggle" onclick={() => (expandedGroups[item.id] = !open)}>
                      <span class="dot dot-{gStatus} {gStatus === 'running' ? 'is-pulsing' : ''}"></span>
                      <span class="activity-title">{groupSummary(item.tools)}</span>
                      <Icon name="chevron-right" size={11} class="chev-svg {open ? 'is-open' : ''}" />
                    </button>
                    {#if open}
                      <div class="activity-rail" transition:macosSlide={{ duration: 200 }}>
                        {#each item.tools as tool (tool.tool_id)}
                          {@const kind = classifyTool(tool.action_label)}
                          <div class="rail-item">
                            <div class="rail-row">
                              <button class="rail-btn" onclick={() => (expandedTools[tool.tool_id] = !expandedTools[tool.tool_id])}>
                                <span class="rail-kind-ico kind-{tool.status} {tool.status === 'running' ? 'is-pulsing' : ''}">
                                  {#if kind !== 'other'}<Icon name={TOOL_ICONS[kind]} size={13} />{:else}<span class="rail-dot-inner"></span>{/if}
                                </span>
                                <span class="rail-label {kind === 'shell' ? 'mono rail-shell' : ''}">{displayToolLabel(tool.action_label, kind)}</span>
                                {#if tool.tail_lines.length}
                                  <span class="rail-hint mono">{expandedTools[tool.tool_id] ? i18n.t.collapse : i18n.t.tailLines(tool.tail_lines.length)}</span>
                                {/if}
                              </button>
                              {#if tool.log_file_path && onOpenLocalPath}
                                <button class="rail-open-log" title={i18n.t.openFullLog} onclick={() => onOpenLocalPath?.(tool.log_file_path!)}>
                                  <span>{i18n.t.logLink}</span>
                                  <Icon name="arrow-up-right" size={10} />
                                </button>
                              {/if}
                            </div>
                            {#if expandedTools[tool.tool_id] && tool.tail_lines.length}
                              <pre class="rail-log mono" transition:macosSlide={{ duration: 180 }}>{tool.tail_lines.join('\n')}</pre>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.text}
                  <div class="assistant-prose"><LiteMarkdown text={item.text} onOpenUrl={onOpenPreview} {onOpenLocalPath} /></div>
                {:else if isRunning && item.id === lastAssistantId}
                  <div class="thinking-hint"><span class="dot dot-running is-pulsing"></span><span>{i18n.t.workingHint}</span></div>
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
                        <GlassSurface as="button" variant="tinted" shadow="subtle" class="btn-allow btn-sm-pill" onclick={() => onApprove(item.approval!.approval_id, true)}>
                          {i18n.t.allowBtn}
                        </GlassSurface>
                        <button class="btn-danger btn-sm-pill" onclick={() => onApprove(item.approval!.approval_id, false)}>
                          {i18n.t.denyBtn}
                        </button>
                      </div>
                    {:else}
                      <div class="approval-resolved {item.approval.resolved === 'allowed' ? 'is-allowed' : 'is-denied'}">
                        <Icon name={item.approval.resolved === 'allowed' ? 'check' : 'close'} size={13} />
                        <span>{item.approval.resolved === 'allowed' ? i18n.t.approvedMsg : i18n.t.deniedMsg}</span>
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if item.turn_summary && (item.turn_summary.changed_files.length || item.turn_summary.preview_url)}
                  {@const filesOpen = Boolean(expandedFiles[item.id])}
                  {@const changed = item.turn_summary.changed_files}
                  {@const stats = totalDiffStats(changed)}
                  <div class="summary-bar">
                    <div class="summary-top">
                      {#if changed.length}
                        <button class="summary-files-btn" onclick={() => (expandedFiles[item.id] = !filesOpen)}>
                          <span class="dot dot-done"></span>
                          <span>{i18n.t.modifiedFiles(changed.length)}</span>
                          {#if stats.hasStats}
                            <span class="summary-stats mono"><span class="stat-add">+{stats.additions}</span><span class="stat-del">-{stats.deletions}</span></span>
                          {/if}
                          <Icon name="chevron-right" size={11} class="chev-svg {filesOpen ? 'is-open' : ''}" />
                        </button>
                      {:else}
                        <span class="summary-preview-label"><span class="dot dot-done"></span><span>{i18n.t.previewReady}</span></span>
                      {/if}
                      <div class="summary-actions">
                        {#if canRollback && onRollback && item.id === lastAssistantId && !isRunning}
                          <button class="btn-subtle btn-sm" onclick={onRollback}>{i18n.t.rollbackTurn}</button>
                        {/if}
                        {#if item.turn_summary.preview_url}
                          <button class="btn-preview btn-sm" onclick={() => onOpenPreview(item.turn_summary!.preview_url!)}>
                            <span>{i18n.t.openPreview}</span>
                            <Icon name="arrow-up-right" size={11} />
                          </button>
                        {/if}
                      </div>
                    </div>

                    {#if filesOpen && changed.length}
                      <div class="file-list" transition:macosSlide={{ duration: 200 }}>
                        {#each changed as file}
                          {@const diffState = openDiffs[`${item.id}:${file.path}`]}
                          <div class="file-entry">
                            <div class="file-row-wrap">
                              <button
                                class="file-row mono"
                                title={item.turn_summary.snapshot_id ? i18n.t.clickDiffTitle(file.path) : file.path}
                                onclick={() => toggleFileDiff(item.id, item.turn_summary!.snapshot_id, file.path)}
                              >
                                <span class="file-mark">M</span>
                                <span class="file-path">{file.path}</span>
                                {#if file.additions !== null || file.deletions !== null}
                                  <span class="file-stats">
                                    {#if file.additions !== null}<span class="stat-add">+{file.additions}</span>{/if}
                                    {#if file.deletions !== null}<span class="stat-del">-{file.deletions}</span>{/if}
                                  </span>
                                {/if}
                              </button>
                              {#if onOpenLocalPath}
                                <button class="file-open-btn" title={i18n.t.openFileTitle(file.path)} aria-label={i18n.t.openFileTitle(file.path)} onclick={() => onOpenLocalPath?.(resolveFile(file.path))}>
                                  <Icon name="arrow-up-right" size={11} />
                                </button>
                              {/if}
                            </div>
                            {#if diffState}
                              <div transition:macosSlide={{ duration: 180 }}>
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
                      <button class="float-act-btn" title={i18n.t.quoteToComposer} aria-label={i18n.t.quoteToComposer} onclick={() => onQuickPrompt?.(item.text)}>
                        <Icon name="reply" size={13} />
                      </button>
                    {/if}
                    <button
                      class="float-act-btn {copiedMsgId === item.id ? 'is-copied' : ''}"
                      title={copiedMsgId === item.id ? i18n.t.copied : i18n.t.copyReply}
                      aria-label={i18n.t.copyReply}
                      onclick={() => copyMessage(item.id, item.text)}
                    >
                      <Icon name={copiedMsgId === item.id ? 'check' : 'copy'} size={13} />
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
  .viewport { flex: 1; overflow-y: auto; padding: 66px 28px 158px; contain: strict; overscroll-behavior-y: auto; }
  .stream-col { max-width: var(--stream-max-width); margin: 0 auto; width: 100%; }
  .thread-stamp { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; padding: 2px 0 28px; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); letter-spacing: var(--ls-meta); }
  .stamp-agent { display: inline-flex; align-items: center; gap: 5px; color: var(--text-secondary); font-weight: 500; }
  .stamp-dot { color: var(--text-faint); }
  .stamp-path { font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); padding: 2px 7px; border-radius: 6px; }
  .stamp-path:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .older-bar { display: flex; justify-content: center; padding: 4px 0 22px; }
  .btn-older { font-size: var(--fs-ui); line-height: var(--lh-ui); padding: 5px 14px; border-radius: 999px; background: var(--bg-surface); color: var(--text-muted); }
  .btn-older:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .welcome-prose { padding-top: 12vh; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 12px; }
  .welcome-title { font-size: var(--fs-title); line-height: var(--lh-title); font-weight: 600; letter-spacing: var(--ls-title); color: var(--text-primary); }
  .welcome-lead { font-size: var(--fs-body); line-height: var(--lh-body); color: var(--text-muted); max-width: 480px; }
  .quick-links { margin-top: 8px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  .quick-link { padding: 7px 14px; border-radius: 999px; background: var(--bg-surface); color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); display: inline-flex; align-items: center; gap: 5px; }
  .quick-link:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .quick-link :global(.quick-arrow) { color: var(--text-faint); transition: transform 200ms var(--ease-spring-crisp), color 140ms ease; }
  .quick-link:hover :global(.quick-arrow) { color: var(--text-secondary); transform: translate(1.5px, -1.5px); }
  .row-wrap { padding-bottom: 26px; }
  @keyframes turn-enter { from { opacity: 0; transform: translate3d(0, 7px, 0) scale(0.992); } to { opacity: 1; transform: none; } }
  .row-wrap.is-live-enter { animation: turn-enter 260ms var(--ease-spring-smooth) both; }
  .user-row { display: flex; justify-content: flex-end; padding-left: 64px; }
  .user-col { max-width: 100%; display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
  .turn-actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; opacity: 0; transform: translate3d(0, -2px, 0); transition: opacity 150ms ease, transform 220ms var(--ease-spring-crisp); padding-top: 2px; }
  .user-col:hover .turn-actions, .turn-actions:focus-within { opacity: 1; transform: none; }
  .turn-act-btn { padding: 2px 8px; border-radius: 6px; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); }
  .turn-act-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .turn-act-btn.is-copied, .float-act-btn.is-copied { color: var(--green); }
  .user-bubble { max-width: 100%; width: fit-content; background: var(--bg-user-bubble); border: 1px solid var(--border); border-radius: 18px; padding: 11px 16px; color: var(--text-primary); }
  .user-text { white-space: pre-wrap; word-break: break-word; font-size: var(--fs-body); line-height: var(--lh-body); letter-spacing: var(--ls-body); }
  .attach-list { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
  .attach-chip { padding: 2px 9px; border-radius: 999px; background: var(--bg-canvas); border: 1px solid var(--border); color: var(--text-secondary); font-size: var(--fs-meta); line-height: var(--lh-meta); }
  .sys-row { display: flex; justify-content: center; }
  .sys-pill { max-width: 100%; padding: 8px 14px; border-radius: var(--radius-md); background: var(--bg-error); border: 1px solid var(--red-border); color: var(--red); font-size: var(--fs-ui); line-height: var(--lh-ui); white-space: pre-wrap; word-break: break-word; }
  .assistant-turn { position: relative; display: flex; flex-direction: column; gap: 12px; }
  .float-actions { position: absolute; top: -10px; right: 0; display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 999px; background: var(--glass-fallback-bg); border: 1px solid var(--border-strong); box-shadow: var(--glass-shadow-subtle); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); opacity: 0; transform: translate3d(0, 4px, 0) scale(0.94); pointer-events: none; transition: opacity 150ms ease, transform 220ms var(--ease-spring-crisp); z-index: 5; }
  .assistant-turn:hover .float-actions, .float-actions:focus-within { opacity: 1; transform: none; pointer-events: auto; }
  .float-act-btn { width: 26px; height: 26px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: var(--text-secondary); }
  .float-act-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .assistant-turn :global(.chev-svg) { color: var(--text-faint); transform: rotate(0deg); transition: transform 220ms var(--ease-spring-crisp), color 140ms ease; }
  .assistant-turn :global(.chev-svg.is-open) { transform: rotate(90deg); }
  .activity-group { display: flex; flex-direction: column; gap: 5px; }
  .activity-toggle { align-self: flex-start; display: inline-flex; align-items: center; gap: 8px; padding: 3px 9px 3px 3px; border-radius: var(--radius-sm); color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .activity-toggle:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .activity-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 580px; }
  .activity-rail, .thinking-rail { margin-left: 5px; padding-left: 14px; border-left: 1px solid var(--rail); }
  .activity-rail { display: flex; flex-direction: column; gap: 3px; }
  .thinking-rail { padding-top: 4px; padding-bottom: 4px; }
  .thinking-rail :global(.md) { font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); gap: 7px; }
  .thinking-rail :global(.md strong) { font-weight: 500; color: var(--text-secondary); }
  .rail-item { display: flex; flex-direction: column; gap: 4px; }
  .rail-row, .file-row-wrap { display: flex; align-items: center; gap: 4px; }
  .rail-btn { flex: 1; min-width: 0; border-radius: var(--radius-sm); display: flex; align-items: center; gap: 8px; padding: 4px 7px; text-align: left; color: var(--text-secondary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .rail-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .rail-kind-ico { width: 15px; height: 15px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--text-muted); }
  .rail-kind-ico.kind-running { color: var(--dot-running); }
  .rail-kind-ico.kind-failed { color: var(--red); }
  .rail-dot-inner { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .rail-open-log { padding: 3px 7px; border-radius: var(--radius-sm); font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0; }
  .rail-open-log:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .rail-label, .file-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rail-shell { font-size: var(--fs-code); line-height: var(--lh-code); }
  .rail-hint { color: var(--text-faint); font-size: var(--fs-meta); line-height: var(--lh-meta); flex-shrink: 0; }
  .rail-log { margin: 0 0 4px 14px; padding: 9px 12px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-code); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); overflow-x: auto; white-space: pre-wrap; }
  .assistant-prose { padding: 0 1px; }
  .thinking-hint { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); }
  .dot { width: 6.5px; height: 6.5px; border-radius: 50%; flex-shrink: 0; }
  .dot-think { background: var(--dot-idle); }
  .dot-running { background: var(--dot-running); }
  .dot-waiting { background: var(--dot-waiting); }
  .dot-done { background: var(--dot-done); }
  .dot-failed { background: var(--dot-error); }
  @keyframes soft-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.84); } }
  .is-pulsing { animation: soft-pulse 1.5s ease-in-out infinite; }
  .approval-card { margin-top: 4px; padding: 14px 16px; border-radius: var(--radius-lg); border: 1px solid var(--border-strong); background: var(--bg-surface); display: flex; flex-direction: column; gap: 10px; }
  .approval-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .approval-badge { font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 600; color: var(--text-primary); }
  .approval-reason { font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-secondary); }
  .approval-cmd-wrap { display: flex; align-items: flex-start; gap: 8px; padding: 9px 12px; border-radius: var(--radius-md); background: var(--bg-code); border: 1px solid var(--border); }
  .approval-prompt { color: var(--text-faint); font-size: var(--fs-code); line-height: var(--lh-code); user-select: none; }
  .approval-cmd { flex: 1; min-width: 0; color: var(--text-primary); font-size: var(--fs-code); line-height: var(--lh-code); overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
  .approval-actions { display: flex; align-items: center; gap: 8px; }
  .approval-actions :global(.btn-sm-pill), .btn-sm-pill { height: 32px; padding: 0 15px; font-size: var(--fs-ui); line-height: var(--lh-ui); border-radius: 999px; }
  .approval-resolved { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .approval-resolved.is-allowed, .stat-add { color: var(--green); }
  .approval-resolved.is-denied, .stat-del, .diff-err { color: var(--red); }
  .summary-bar { margin-top: 2px; padding: 8px 12px; border-radius: var(--radius-lg); border: 1px solid var(--border); background: var(--bg-surface); display: flex; flex-direction: column; gap: 6px; }
  .summary-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .summary-files-btn { padding: 3px 8px 3px 4px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-primary); }
  .summary-files-btn:hover { background: var(--bg-surface-hover); }
  .summary-preview-label { padding: 3px 4px; display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); }
  .summary-stats, .file-stats { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-meta); line-height: var(--lh-meta); font-weight: 500; flex-shrink: 0; }
  .summary-actions { display: flex; align-items: center; gap: 6px; }
  .file-list { padding-top: 6px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
  .file-entry { display: flex; flex-direction: column; gap: 4px; }
  .file-row { flex: 1; min-width: 0; padding: 5px 8px; border-radius: var(--radius-sm); display: flex; align-items: center; gap: 8px; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-secondary); text-align: left; }
  .file-row:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .file-open-btn { width: 24px; height: 24px; border-radius: var(--radius-sm); color: var(--text-faint); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .file-open-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .file-mark { color: var(--amber); font-weight: 600; }
  .diff-status { padding: 4px 8px; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); }
  .diff-pre { padding: 9px 0; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-code); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); max-height: 320px; overflow: auto; white-space: pre; }
  .diff-line { display: inline-block; min-width: 100%; padding: 0 12px; }
  .dl-add { background: var(--diff-add-bg); color: var(--green); }
  .dl-del { background: var(--diff-del-bg); color: var(--red); }
  .dl-hunk { background: var(--diff-hunk-bg); color: var(--accent); }
  .btn-sm { height: 28px; padding: 0 11px; font-size: var(--fs-ui); line-height: var(--lh-ui); border-radius: 999px; display: inline-flex; align-items: center; gap: 4px; }
  .btn-subtle { border: 1px solid var(--border-strong); background: var(--bg-code); color: var(--text-secondary); }
  .btn-subtle:hover { color: var(--text-primary); }
  .btn-preview { background: var(--bg-summary); border: 1px solid var(--green-border); color: var(--green); font-weight: 500; }
  .btn-preview:hover { background: var(--green-solid); border-color: var(--green-solid); color: var(--on-solid); }
  .jump-wrap { position: absolute; bottom: 136px; left: 50%; transform: translateX(-50%); z-index: 25; }
  .jump-wrap :global(.jump-bottom) { width: 34px; height: 34px; border-radius: 50%; color: var(--text-primary); }
  @media (prefers-reduced-motion: reduce) {
    .row-wrap.is-live-enter, .is-pulsing { animation: none; }
    .float-actions, .turn-actions { transition: none; }
  }
</style>
