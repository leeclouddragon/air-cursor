<script lang="ts">
  // 模块定位：动态高度虚拟滚动消息流。无论历史消息几千条，页面真实挂载的 DOM 节点始终锁在 ~20 个以内。
  import { onDestroy, onMount, tick } from 'svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import type { ChatItem } from './types';

  interface Props {
    items: ChatItem[];
    hasOlder: boolean;
    onLoadOlder: () => void;
    onApprove: (approvalId: string, allow: boolean) => void;
    onOpenPreview: (url: string) => void;
    onMountedCountChange?: (count: number) => void;
  }

  let {
    items,
    hasOlder,
    onLoadOlder,
    onApprove,
    onOpenPreview,
    onMountedCountChange,
  }: Props = $props();

  const DEFAULT_HEIGHT = 116;
  const OVERSCAN = 5;

  let viewportEl: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  let viewportHeight = $state(640);
  let stickToBottom = $state(true);
  let expandedTools = $state<Record<string, boolean>>({});
  let heightVersion = $state(0);

  // Plain Map avoids reactive churn on non-visible measurements
  const measuredHeights = new Map<string, number>();
  const elementToId = new WeakMap<Element, string>();
  let resizeObserver: ResizeObserver | null = null;

  onMount(() => {
    resizeObserver = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const id = elementToId.get(entry.target);
        if (!id) continue;
        const h = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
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
    // Depend on heightVersion so measured row updates recompute offsets cleanly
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

  const visibleItems = $derived(items.slice(visibleRange.start, visibleRange.end));
  const topSpacer = $derived(layout.offsets[visibleRange.start] ?? 0);
  const bottomSpacer = $derived(
    Math.max(0, layout.totalHeight - (layout.offsets[visibleRange.end] ?? 0))
  );

  $effect(() => {
    onMountedCountChange?.(visibleItems.length);
  });

  // Auto-follow bottom when new messages or streaming text arrive
  $effect(() => {
    const len = items.length;
    const lastTextLen = len > 0 ? items[len - 1].text.length : 0;
    void lastTextLen;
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

  function toggleTool(id: string) {
    expandedTools[id] = !expandedTools[id];
  }
</script>

<div
  class="viewport"
  bind:this={viewportEl}
  onscroll={handleScroll}
>
  {#if hasOlder}
    <div class="older-bar">
      <button onclick={onLoadOlder}>加载更早记录</button>
    </div>
  {/if}

  {#if items.length === 0}
    <div class="empty-state">
      <p class="empty-title">直接用人话交代任务，不用看代码</p>
      <p class="empty-sub">支持粘贴截图、拖入参考文件；跑出结果点右上角“打开预览”，改坏了点“退回上一版”。</p>
    </div>
  {:else}
    <div style="height: {topSpacer}px" aria-hidden="true"></div>

    {#each visibleItems as item (item.id)}
      <div class="row-wrap" use:measureRow={item.id}>
        <article class="msg msg-{item.role}">
          <header class="msg-head">
            <span class="role-tag">
              {item.role === 'user' ? '你' : item.role === 'assistant' ? 'Agent' : '系统'}
            </span>
            <span class="seq-tag mono">#{item.seq}</span>
          </header>

          {#if item.attachments && item.attachments.length > 0}
            <div class="attach-list">
              {#each item.attachments as file}
                <span class="attach-chip mono">{file}</span>
              {/each}
            </div>
          {/if}

          {#if item.tools && item.tools.length > 0}
            <div class="tools-stack">
              {#each item.tools as tool (tool.tool_id)}
                <div class="tool-card">
                  <button
                    class="tool-summary-btn"
                    onclick={() => toggleTool(tool.tool_id)}
                  >
                    <span class="dot dot-{tool.status}"></span>
                    <span class="tool-label">{tool.action_label}</span>
                    <span class="tool-toggle mono">
                      {expandedTools[tool.tool_id] ? '收起' : '摘要'}
                    </span>
                  </button>
                  {#if expandedTools[tool.tool_id] && tool.tail_lines.length > 0}
                    <pre class="tool-tail mono">{tool.tail_lines.join('\n')}</pre>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          {#if item.text}
            {#if item.role === 'assistant'}
              <LiteMarkdown text={item.text} />
            {:else}
              <div class="msg-body">{item.text}</div>
            {/if}
          {/if}

          {#if item.approval}
            <div class="approval-box">
              <div class="approval-title">等待你确认是否允许执行命令</div>
              <div class="approval-reason">{item.approval.reason}</div>
              <code class="approval-cmd mono">{item.approval.command}</code>
              {#if item.approval.resolved === 'pending'}
                <div class="approval-actions">
                  <button
                    class="btn-allow"
                    onclick={() => onApprove(item.approval!.approval_id, true)}
                  >
                    允许执行
                  </button>
                  <button
                    class="btn-danger"
                    onclick={() => onApprove(item.approval!.approval_id, false)}
                  >
                    拒绝
                  </button>
                </div>
              {:else}
                <div class="approval-resolved mono">
                  状态：{item.approval.resolved === 'allowed' ? '已允许' : '已拒绝'}
                </div>
              {/if}
            </div>
          {/if}

          {#if item.turn_summary}
            <div class="summary-box">
              <div class="summary-text">{item.turn_summary.plain_summary}</div>
              <div class="summary-meta">
                <span class="mono">改动 {item.turn_summary.changed_files.length} 个文件</span>
                {#if item.turn_summary.preview_url}
                  <button
                    class="btn-inline-preview"
                    onclick={() => onOpenPreview(item.turn_summary!.preview_url!)}
                  >
                    打开页面预览 ↗
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        </article>
      </div>
    {/each}

    <div style="height: {bottomSpacer}px" aria-hidden="true"></div>
  {/if}
</div>

<style>
  .viewport {
    flex: 1;
    overflow-y: auto;
    padding: 14px 18px;
    contain: strict;
  }

  .older-bar {
    display: flex;
    justify-content: center;
    padding-bottom: 10px;
  }

  .empty-state {
    max-width: 440px;
    margin: 90px auto 0;
    text-align: center;
    color: var(--text-secondary);
  }

  .empty-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 6px;
  }

  .empty-sub {
    font-size: 12.5px;
    color: var(--text-muted);
  }

  .row-wrap {
    padding-bottom: 10px;
  }

  .msg {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    background: var(--bg-surface);
  }

  .msg-user {
    background: var(--bg-user);
    border-color: #273a52;
  }

  .msg-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .role-tag {
    font-weight: 600;
    color: var(--text-secondary);
  }

  .msg-body {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-primary);
  }

  .attach-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }

  .attach-chip {
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--bg-root);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }

  .tools-stack {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-bottom: 8px;
  }

  .tool-card {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-root);
    overflow: hidden;
  }

  .tool-summary-btn {
    width: 100%;
    border: none;
    border-radius: 0;
    background: transparent;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 9px;
    text-align: left;
  }

  .tool-label {
    flex: 1;
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  .tool-toggle {
    color: var(--text-muted);
    font-size: 11px;
  }

  .tool-tail {
    border-top: 1px solid var(--border);
    padding: 6px 9px;
    color: var(--text-muted);
    overflow-x: auto;
    white-space: pre-wrap;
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

  .approval-box {
    margin-top: 8px;
    padding: 10px;
    border-radius: 6px;
    border: 1px solid #785017;
    background: var(--bg-approval);
  }

  .approval-title {
    font-weight: 600;
    color: #fbbf24;
    margin-bottom: 3px;
  }

  .approval-reason {
    font-size: 12.5px;
    color: var(--text-secondary);
    margin-bottom: 6px;
  }

  .approval-cmd {
    display: block;
    padding: 6px 8px;
    background: var(--bg-root);
    border: 1px solid var(--border);
    border-radius: 4px;
    margin-bottom: 8px;
    color: #fde68a;
  }

  .approval-actions {
    display: flex;
    gap: 8px;
  }

  .approval-resolved {
    color: var(--text-muted);
  }

  .summary-box {
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid #1e3a2a;
    background: #101f17;
  }

  .summary-text {
    font-size: 12.5px;
    color: #bbf7d0;
    margin-bottom: 4px;
  }

  .summary-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: var(--text-muted);
  }

  .btn-inline-preview {
    padding: 2px 8px;
    font-size: 12px;
    border-color: #166534;
    background: #14532d;
    color: #dcfce7;
  }
</style>
