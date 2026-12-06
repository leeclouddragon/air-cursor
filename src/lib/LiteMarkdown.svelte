<script lang="ts">
  // High-craft GFM Markdown renderer (incremental block cache + LRU syntax highlight + inline local file pills)
  import {
    highlightCodeLines,
    parseMarkdown,
    type InlineToken,
    type ListBlock,
    type MdBlock,
  } from './markdown';
  import { i18n } from './i18n.svelte';
  import { GlassSwap } from './liquid-glass';

  interface Props {
    text: string;
    onOpenUrl?: (url: string) => void;
    onOpenLocalPath?: (path: string) => void;
  }

  let { text, onOpenUrl, onOpenLocalPath }: Props = $props();
  let copiedIdx = $state<number | null>(null);

  const blocks = $derived(parseMarkdown(text));

  interface LocalFileLinkInfo {
    isLocal: boolean;
    cleanPath: string;
    lineSuffix: string | null;
    fileName: string;
  }

  function inspectLocalLink(href: string): LocalFileLinkInfo {
    const isFileUri = href.startsWith('file://');
    const isLocal = isFileUri || href.startsWith('/') || href.startsWith('~/');
    if (!isLocal) {
      return { isLocal: false, cleanPath: href, lineSuffix: null, fileName: '' };
    }
    let decoded = href;
    if (isFileUri) {
      try {
        decoded = decodeURIComponent(href.slice('file://'.length));
      } catch {
        decoded = href.slice('file://'.length);
      }
    }
    const lineMatch = decoded.match(/^(.+?)(?::(\d+(?::\d+)?)|#L(\d+(?:-L?\d+)?))$/);
    const cleanPath = lineMatch ? lineMatch[1] : decoded;
    const lineSuffix = lineMatch ? lineMatch[2] || lineMatch[3] || null : null;
    const parts = cleanPath.replace(/\/+$/, '').split('/');
    const fileName = parts[parts.length - 1] || cleanPath;
    return { isLocal: true, cleanPath, lineSuffix, fileName };
  }

  async function copyCode(idx: number, code: string) {
    try {
      await navigator.clipboard.writeText(code);
      copiedIdx = idx;
      window.setTimeout(() => {
        if (copiedIdx === idx) copiedIdx = null;
      }, 1500);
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
    const info = inspectLocalLink(href);
    if (info.isLocal && onOpenLocalPath) {
      onOpenLocalPath(info.cleanPath);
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
      {@const local = inspectLocalLink(tok.href)}
      {#if local.isLocal}
        <a
          class="md-file-pill"
          href={tok.href}
          title={local.lineSuffix
            ? `${local.cleanPath}:${local.lineSuffix}`
            : local.cleanPath}
          onclick={(e) => handleLinkClick(e, tok.href)}
        >
          <svg class="md-file-ico" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
            <path d="M3.2 2.2h4.7l2.9 2.9v6.7a.8.8 0 0 1-.8.8H3.2a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
            <path d="M7.7 2.3v2.9h2.9" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
          </svg>
          <span class="md-file-label">{tok.label}</span>
          {#if local.lineSuffix && !tok.label.includes(`:${local.lineSuffix}`)}
            <span class="md-file-line mono">:{local.lineSuffix}</span>
          {/if}
        </a>
      {:else}
        <a
          class="md-link"
          href={tok.href}
          title={tok.href}
          onclick={(e) => handleLinkClick(e, tok.href)}
        >
          {tok.label}
        </a>
      {/if}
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
              {#if item.checked}
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                  <path d="M2.5 6.3l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              {/if}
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
              {#if item.checked}
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                  <path d="M2.5 6.3l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              {/if}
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
  {#each list as b, idx (offset + idx)}
    {#if b.kind === 'code'}
      {@const highlighted = highlightCodeLines(b.code, b.lang)}
      <div class="md-code-wrap">
        <div class="md-code-bar mono">
          <span class="md-code-lang">{b.lang || 'text'}</span>
          <button
            class="btn-copy {copiedIdx === offset + idx ? 'is-copied' : ''}"
            onclick={() => copyCode(offset + idx, b.code)}
          >
            <GlassSwap text={copiedIdx === offset + idx ? i18n.t.copied : i18n.t.copy} />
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
    gap: 12px;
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
    margin-top: 10px;
  }

  .md-h1 {
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    padding-bottom: 6px;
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
    line-height: var(--lh-body);
    color: var(--text-secondary);
  }

  .md-hr {
    border: none;
    border-top: 1px solid var(--border);
    margin: 8px 0;
  }

  .md-list {
    padding-left: 22px;
    display: flex;
    flex-direction: column;
    gap: 7px;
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
    gap: 9px;
  }

  .md-task-body {
    flex: 1;
    min-width: 0;
  }

  .md-check {
    width: 15px;
    height: 15px;
    margin-top: 5px;
    border-radius: 4.5px;
    border: 1px solid var(--border-strong);
    background: var(--bg-code);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--on-solid);
  }

  .md-check.is-checked {
    background: var(--text-primary);
    border-color: var(--text-primary);
    color: var(--bg-canvas);
  }

  .md-quote {
    border-left: 2px solid var(--border-strong);
    padding: 2px 0 2px 14px;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .md-link {
    color: var(--text-primary);
    text-decoration: none;
    border-bottom: 1px solid var(--border-strong);
    cursor: pointer;
    transition: border-color 150ms ease, color 150ms ease;
  }

  .md-link:hover {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }

  /* Restrained macOS/Cursor inline local file citation pill */
  .md-file-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 7px;
    margin: 0 1px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    text-decoration: none;
    vertical-align: baseline;
    cursor: pointer;
    transition:
      background-color 140ms ease,
      border-color 140ms ease,
      color 140ms ease;
  }

  .md-file-pill:hover {
    background: var(--bg-surface-hover);
    border-color: var(--border-strong);
    color: var(--accent);
  }

  .md-file-ico {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .md-file-pill:hover .md-file-ico {
    color: var(--accent);
  }

  .md-file-label {
    font-weight: 500;
  }

  .md-file-line {
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
    color: var(--text-muted);
  }

  .md-inline-code {
    padding: 1.5px 6px;
    border-radius: 5.5px;
    background: var(--bg-inline-code);
    color: var(--text-primary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
  }

  /* GFM Table */
  .md-table-wrap {
    width: 100%;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-code);
  }

  .md-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }

  .md-table th,
  .md-table td {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }

  .md-table th {
    font-weight: 500;
    background: var(--bg-surface);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .md-table tbody tr:last-child td {
    border-bottom: none;
  }

  .md-table tbody tr {
    transition: background-color 140ms ease;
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
    margin: 3px 0;
  }

  .md-code-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 7px 11px 7px 14px;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
  }

  .md-code-lang {
    text-transform: lowercase;
    letter-spacing: 0.02em;
  }

  .btn-copy {
    border: none;
    background: transparent;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: var(--fs-meta);
    line-height: var(--lh-meta);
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
    padding: 13px 15px;
    overflow-x: auto;
    white-space: pre;
    color: var(--text-primary);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
  }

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
    margin: 0 -15px;
    padding: 0 15px;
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
