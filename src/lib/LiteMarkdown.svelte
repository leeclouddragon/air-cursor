<script lang="ts">
  // 模块定位：完整 GFM Markdown 渲染器（表格、嵌套列表、任务清单、可点链接、粗斜删、H1-H6、引用、分割线、轻量语法高亮与一键复制）。
  import {
    highlightCodeLines,
    parseMarkdown,
    type InlineToken,
    type ListBlock,
    type MdBlock,
  } from './markdown';
  import { i18n } from './i18n.svelte';

  interface Props {
    text: string;
    onOpenUrl?: (url: string) => void;
    onOpenLocalPath?: (path: string) => void;
  }

  let { text, onOpenUrl, onOpenLocalPath }: Props = $props();
  let copiedIdx = $state<number | null>(null);

  const blocks = $derived(parseMarkdown(text));

  async function copyCode(idx: number, code: string) {
    try {
      await navigator.clipboard.writeText(code);
      copiedIdx = idx;
      window.setTimeout(() => {
        if (copiedIdx === idx) copiedIdx = null;
      }, 1400);
    } catch {
      // ignore clipboard errors
    }
  }

  function handleLinkClick(e: MouseEvent, href: string) {
    e.preventDefault();
    if (href.startsWith('http://') || href.startsWith('https://')) {
      if (onOpenUrl) onOpenUrl(href);
      else window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    if (href.startsWith('file://') && onOpenLocalPath) {
      onOpenLocalPath(decodeURIComponent(href.slice('file://'.length)));
      return;
    }
    if ((href.startsWith('/') || href.startsWith('~/')) && onOpenLocalPath) {
      onOpenLocalPath(href);
    }
  }
</script>

{#snippet renderInline(tokens: InlineToken[])}
  {#each tokens as tok}
    {#if tok.kind === 'code'}
      <code class="md-inline-code mono">{tok.value}</code>
    {:else if tok.kind === 'bold'}
      <strong>{@render renderInline(tok.children)}</strong>
    {:else if tok.kind === 'italic'}
      <em>{@render renderInline(tok.children)}</em>
    {:else if tok.kind === 'strike'}
      <del>{@render renderInline(tok.children)}</del>
    {:else if tok.kind === 'link'}
      <a
        class="md-link"
        href={tok.href}
        title={tok.href}
        onclick={(e) => handleLinkClick(e, tok.href)}
      >
        {tok.label}
      </a>
    {:else}
      {tok.value}
    {/if}
  {/each}
{/snippet}

{#snippet renderList(list: ListBlock)}
  {#if list.ordered}
    <ol class="md-list" start={list.start}>
      {#each list.items as item}
        <li class={item.checked !== undefined ? 'md-task-item' : ''}>
          {#if item.checked !== undefined}
            <span class="md-check {item.checked ? 'is-checked' : ''}" aria-hidden="true">
              {item.checked ? '✓' : ''}
            </span>
            <div class="md-task-body">
              <span>{@render renderInline(item.content)}</span>
              {#if item.children}
                {@render renderList(item.children)}
              {/if}
            </div>
          {:else}
            <span>{@render renderInline(item.content)}</span>
            {#if item.children}
              {@render renderList(item.children)}
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    <ul class="md-list">
      {#each list.items as item}
        <li class={item.checked !== undefined ? 'md-task-item' : ''}>
          {#if item.checked !== undefined}
            <span class="md-check {item.checked ? 'is-checked' : ''}" aria-hidden="true">
              {item.checked ? '✓' : ''}
            </span>
            <div class="md-task-body">
              <span>{@render renderInline(item.content)}</span>
              {#if item.children}
                {@render renderList(item.children)}
              {/if}
            </div>
          {:else}
            <span>{@render renderInline(item.content)}</span>
            {#if item.children}
              {@render renderList(item.children)}
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

{#snippet renderBlocks(list: MdBlock[], offset: number)}
  {#each list as b, idx}
    {#if b.kind === 'code'}
      {@const highlighted = highlightCodeLines(b.code, b.lang)}
      <div class="md-code-wrap">
        <div class="md-code-bar mono">
          <span class="md-code-lang">{b.lang || 'text'}</span>
          <button
            class="btn-copy {copiedIdx === offset + idx ? 'is-copied' : ''}"
            onclick={() => copyCode(offset + idx, b.code)}
          >
            {copiedIdx === offset + idx ? i18n.t.copied : i18n.t.copy}
          </button>
        </div>
        <pre class="md-pre mono"><code>{#each highlighted as lineSpans, lIdx}{#if lIdx > 0}{'\n'}{/if}{#if lineSpans.length === 1 && (lineSpans[0].cls === 'add' || lineSpans[0].cls === 'del' || lineSpans[0].cls === 'hunk')}<span class="hl-line hl-{lineSpans[0].cls}">{lineSpans[0].text}</span>{:else}{#each lineSpans as sp}{#if sp.cls}<span class="hl-{sp.cls}">{sp.text}</span>{:else}{sp.text}{/if}{/each}{/if}{/each}</code></pre>
      </div>
    {:else if b.kind === 'heading'}
      <div class="md-h md-h{b.level}">
        {@render renderInline(b.content)}
      </div>
    {:else if b.kind === 'hr'}
      <hr class="md-hr" />
    {:else if b.kind === 'quote'}
      <blockquote class="md-quote">
        {@render renderBlocks(b.blocks, (offset + idx + 1) * 1000)}
      </blockquote>
    {:else if b.kind === 'list'}
      {@render renderList(b)}
    {:else if b.kind === 'table'}
      <div class="md-table-wrap">
        <table class="md-table">
          <thead>
            <tr>
              {#each b.headers as head, cIdx}
                <th style="text-align: {b.aligns[cIdx] ?? 'left'}">
                  {@render renderInline(head)}
                </th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each b.rows as row}
              <tr>
                {#each row as cell, cIdx}
                  <td style="text-align: {b.aligns[cIdx] ?? 'left'}">
                    {@render renderInline(cell)}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p class="md-p">{@render renderInline(b.content)}</p>
    {/if}
  {/each}
{/snippet}

<div class="md">
  {@render renderBlocks(blocks, 0)}
</div>

<style>
  .md {
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: var(--text-primary);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    letter-spacing: var(--ls-body);
    font-weight: 400;
  }

  .md-p {
    white-space: pre-wrap;
    word-break: break-word;
  }

  .md-h {
    font-weight: 600;
    color: var(--text-primary);
    letter-spacing: var(--ls-title);
    margin-top: 8px;
  }

  .md-h1 {
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border);
  }

  .md-h2 {
    font-size: var(--fs-h2);
    line-height: var(--lh-h2);
  }

  .md-h3 {
    font-size: var(--fs-h3);
    line-height: var(--lh-h3);
  }

  .md-h4,
  .md-h5,
  .md-h6 {
    font-size: var(--fs-body);
    line-height: var(--lh-base);
    color: var(--text-secondary);
  }

  .md-hr {
    border: none;
    border-top: 1px solid var(--border);
    margin: 6px 0;
  }

  .md-list {
    padding-left: 22px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .md-list :global(.md-list) {
    margin-top: 4px;
    padding-left: 20px;
  }

  .md-task-item {
    list-style: none;
    margin-left: -20px;
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }

  .md-task-body {
    flex: 1;
    min-width: 0;
  }

  .md-check {
    width: 15px;
    height: 15px;
    margin-top: 4px;
    border-radius: 4px;
    border: 1px solid var(--border-strong);
    background: var(--bg-composer);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    font-weight: 700;
    flex-shrink: 0;
    color: #ffffff;
  }

  .md-check.is-checked {
    background: var(--accent);
    border-color: var(--accent);
  }

  .md-quote {
    border-left: 2.5px solid var(--border-strong);
    padding: 2px 0 2px 13px;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .md-link {
    color: var(--accent);
    text-decoration: none;
    border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    cursor: pointer;
  }

  .md-link:hover {
    border-bottom-color: var(--accent);
  }

  .md-inline-code {
    padding: 1.5px 5.5px;
    border-radius: 5px;
    background: var(--bg-inline-code);
    color: var(--text-primary);
    font-size: 0.9em;
  }

  /* GFM Table */
  .md-table-wrap {
    width: 100%;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-composer);
  }

  .md-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
    line-height: var(--lh-sm);
  }

  .md-table th,
  .md-table td {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }

  .md-table th {
    font-weight: 600;
    background: var(--bg-surface);
    color: var(--text-primary);
    white-space: nowrap;
  }

  .md-table tbody tr:last-child td {
    border-bottom: none;
  }

  .md-table tbody tr:hover td {
    background: var(--bg-surface);
  }

  /* Fenced Code Block */
  .md-code-wrap {
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-code);
    overflow: hidden;
    margin: 2px 0;
  }

  .md-code-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 11px;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }

  .md-code-lang {
    text-transform: lowercase;
  }

  .btn-copy {
    border: none;
    background: transparent;
    padding: 2px 8px;
    border-radius: 5px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }

  .btn-copy:hover {
    color: var(--text-primary);
    background: var(--bg-surface-hover);
  }

  .btn-copy.is-copied {
    color: var(--green);
  }

  .md-pre {
    padding: 11px 13px;
    overflow-x: auto;
    white-space: pre;
    color: var(--text-primary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
  }

  /* Syntax highlight colors (Cursor Light & Dark adaptive) */
  .hl-kw {
    color: var(--syn-kw);
    font-weight: 500;
  }

  .hl-str {
    color: var(--syn-str);
  }

  .hl-num {
    color: var(--syn-num);
  }

  .hl-com {
    color: var(--syn-com);
    font-style: italic;
  }

  .hl-typ {
    color: var(--syn-typ);
  }

  .hl-fn {
    color: var(--syn-fn);
  }

  .hl-line {
    display: inline-block;
    min-width: 100%;
    margin: 0 -13px;
    padding: 0 13px;
  }

  .hl-add {
    background: var(--diff-add-bg);
    color: var(--green);
  }

  .hl-del {
    background: var(--diff-del-bg);
    color: var(--red);
  }

  .hl-hunk {
    color: var(--accent);
    background: var(--diff-hunk-bg);
  }
</style>
