<script lang="ts">
  import { highlightCodeLines, parseMarkdown, type InlineToken, type ListBlock, type MdBlock } from './markdown';
  import { i18n } from './i18n.svelte';
  import { loadImageDataUrl } from './ipc';
  import { GlassSwap } from './liquid-glass';
  import Icon from './Icon.svelte';

  interface Props {
    text: string;
    onOpenUrl?: (url: string) => void;
    onOpenLocalPath?: (path: string) => void;
    onPreviewImage?: (path: string) => void;
  }

  let { text, onOpenUrl, onOpenLocalPath, onPreviewImage }: Props = $props();
  let copiedIdx = $state<number | null>(null);
  let resolvedImgs = $state<Record<string, string>>({});
  const blocks = $derived(parseMarkdown(text));

  function cleanLocalHref(href: string): string {
    let path = href;
    if (href.startsWith('file://')) {
      path = href.slice(7);
      try {
        path = decodeURIComponent(path);
      } catch {
        // keep original path
      }
    }
    return path.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  }

  function ensureMdImage(src: string) {
    if (/^https?:\/\/|^data:image\//i.test(src) || resolvedImgs[src]) return;
    const clean = cleanLocalHref(src);
    void loadImageDataUrl(clean).then((url) => {
      if (url && !resolvedImgs[src]) resolvedImgs = { ...resolvedImgs, [src]: url };
    });
  }

  $effect(() => {
    const walkTokens = (tokens: InlineToken[]) => {
      for (const tok of tokens) {
        if (tok.kind === 'image') ensureMdImage(tok.src);
        else if (tok.kind === 'bold' || tok.kind === 'italic' || tok.kind === 'strike') walkTokens(tok.children);
      }
    };
    const walkBlocks = (list: MdBlock[]) => {
      for (const b of list) {
        if (b.kind === 'para' || b.kind === 'heading') walkTokens(b.content);
        else if (b.kind === 'quote') walkBlocks(b.blocks);
        else if (b.kind === 'list') {
          for (const it of b.items) {
            walkTokens(it.content);
            if (it.children) walkBlocks([it.children]);
          }
        }
      }
    };
    walkBlocks(blocks);
  });

  async function copyCode(idx: number, code: string) {
    try {
      await navigator.clipboard.writeText(code);
      copiedIdx = idx;
      window.setTimeout(() => {
        if (copiedIdx === idx) copiedIdx = null;
      }, 1500);
    } catch {
      // ignore
    }
  }

  function handleLinkClick(e: MouseEvent, href: string) {
    e.preventDefault();
    if (/^https?:\/\//.test(href)) {
      if (onOpenUrl) onOpenUrl(href);
      else window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    let path = href;
    if (href.startsWith('file://')) {
      path = href.slice(7);
      try {
        path = decodeURIComponent(path);
      } catch {
        // Use the original path if a filename contains a literal percent sign.
      }
    } else if (!href.startsWith('/') && !href.startsWith('~/')) {
      return;
    }
    onOpenLocalPath?.(path.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, ''));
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
    {:else if tok.kind === 'image'}
      {@const cleanSrc = cleanLocalHref(tok.src)}
      {@const imgSrc = /^https?:\/\/|^data:image\//i.test(tok.src) ? tok.src : resolvedImgs[tok.src]}
      <button
        type="button"
        class="md-img-btn"
        title={tok.alt || cleanSrc}
        onclick={() => onPreviewImage?.(cleanSrc)}
      >
        {#if imgSrc}
          <img class="md-img" src={imgSrc} alt={tok.alt} loading="lazy" />
        {:else}
          <span class="md-img-placeholder"><Icon name="image" size={14} /><span>{tok.alt || cleanSrc}</span></span>
        {/if}
      </button>
    {:else if tok.kind === 'link'}
      <a class="md-link" href={tok.href} title={tok.href} onclick={(e) => handleLinkClick(e, tok.href)}>{tok.label}</a>
    {:else}
      {tok.value}
    {/if}
  {/each}
{/snippet}

{#snippet renderListItems(items: ListBlock['items'])}
  {#each items as item}
    <li class={item.checked !== undefined ? 'md-task-item' : ''}>
      {#if item.checked !== undefined}
        <span class="md-check {item.checked ? 'is-checked' : ''}" aria-hidden="true">
          {#if item.checked}<Icon name="check" size={12} />{/if}
        </span>
        <div class="md-task-body">
          <span>{@render renderInline(item.content)}</span>
          {#if item.children}{@render renderList(item.children)}{/if}
        </div>
      {:else}
        <span>{@render renderInline(item.content)}</span>
        {#if item.children}{@render renderList(item.children)}{/if}
      {/if}
    </li>
  {/each}
{/snippet}

{#snippet renderList(list: ListBlock)}
  {#if list.ordered}
    <ol class="md-list" start={list.start}>{@render renderListItems(list.items)}</ol>
  {:else}
    <ul class="md-list">{@render renderListItems(list.items)}</ul>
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
      <div class="md-h md-h{b.level}">{@render renderInline(b.content)}</div>
    {:else if b.kind === 'hr'}
      <hr class="md-hr" />
    {:else if b.kind === 'quote'}
      <blockquote class="md-quote">{@render renderBlocks(b.blocks, (offset + idx + 1) * 1000)}</blockquote>
    {:else if b.kind === 'list'}
      {@render renderList(b)}
    {:else if b.kind === 'table'}
      <div class="md-table-wrap">
        <table class="md-table">
          <thead>
            <tr>
              {#each b.headers as head, cIdx}
                <th style="text-align: {b.aligns[cIdx] ?? 'left'}">{@render renderInline(head)}</th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each b.rows as row}
              <tr>
                {#each row as cell, cIdx}
                  <td style="text-align: {b.aligns[cIdx] ?? 'left'}">{@render renderInline(cell)}</td>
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

<div class="md">{@render renderBlocks(blocks, 0)}</div>

<style>
  .md { display: flex; flex-direction: column; gap: 11px; color: var(--text-primary); font-size: var(--fs-content); line-height: var(--lh-content); letter-spacing: -0.01em; font-weight: 400; }
  .md-p { white-space: pre-wrap; word-break: break-word; }
  .md-h { font-weight: 600; color: var(--text-primary); font-size: var(--fs-content); line-height: var(--lh-content); margin-top: 8px; }
  .md-h1 { font-size: var(--fs-h1); line-height: var(--lh-h1); letter-spacing: -0.022em; margin-top: 14px; }
  .md-h2 { font-size: var(--fs-h2); line-height: var(--lh-h2); letter-spacing: -0.018em; margin-top: 13px; }
  .md-h4, .md-h5, .md-h6 { color: var(--text-secondary); }
  .md-hr { border: none; border-top: 1px solid var(--border); margin: 8px 0; }
  .md-list { padding-left: 20px; display: flex; flex-direction: column; gap: 5px; }
  .md-list > li::marker { color: var(--text-faint); }
  .md-list :global(.md-list) { margin-top: 4px; padding-left: 18px; }
  .md-task-item { list-style: none; margin-left: -20px; display: flex; align-items: flex-start; gap: 9px; }
  .md-task-body { flex: 1; min-width: 0; }
  .md-check { width: 15px; height: 15px; margin-top: 5px; border-radius: 4px; border: 1px solid var(--border-strong); background: var(--bg-code); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--on-solid); }
  .md-check.is-checked { background: var(--text-primary); border-color: var(--text-primary); color: var(--bg-canvas); }
  .md-quote { border-left: 2px solid var(--border-strong); padding: 2px 0 2px 14px; color: var(--text-secondary); display: flex; flex-direction: column; gap: 8px; }
  .md-link { color: inherit; text-decoration: underline; text-underline-offset: 0.16em; text-decoration-color: var(--border-focus); cursor: pointer; transition: color 120ms ease, text-decoration-color 120ms ease; }
  .md-link:hover { color: var(--accent); text-decoration-color: var(--accent); }
  .md-img-btn { display: inline-flex; margin: 4px 4px 4px 0; padding: 0; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-strong); background: var(--bg-code); vertical-align: middle; transition: border-color 140ms ease, box-shadow 160ms ease; }
  .md-img-btn:hover { border-color: var(--border-focus); box-shadow: var(--glass-shadow-subtle); }
  .md-img { display: block; max-width: 280px; max-height: 180px; object-fit: cover; }
  .md-img-placeholder { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); }
  .md-inline-code { padding: 1px 5px; border-radius: var(--radius-xs); border: 1px solid var(--border); background: var(--bg-inline-code); color: var(--text-primary); font-size: var(--fs-code); line-height: var(--lh-code); }
  .md-table-wrap { width: 100%; overflow-x: auto; overscroll-behavior-x: contain; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--bg-code); }
  .md-table { width: 100%; border-collapse: collapse; font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .md-table th, .md-table td { padding: 8px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
  .md-table th { font-weight: 500; background: var(--bg-elevated-subtle); color: var(--text-secondary); white-space: nowrap; }
  .md-table tbody tr:last-child td { border-bottom: none; }
  .md-table tbody tr:hover td { background: var(--bg-surface); }
  .md-code-wrap { border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--bg-code); overflow: hidden; margin: 2px 0; }
  .md-code-bar { display: flex; justify-content: space-between; align-items: center; padding: 6px 10px 6px 13px; border-bottom: 1px solid var(--border); background: var(--bg-elevated-subtle); color: var(--text-muted); font-size: var(--fs-code); line-height: var(--lh-code); }
  .md-code-lang { text-transform: lowercase; letter-spacing: 0.02em; }
  .btn-copy { padding: 2px 7px; border-radius: var(--radius-sm); font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); }
  .btn-copy:hover { color: var(--text-primary); background: var(--bg-surface-hover); }
  .btn-copy.is-copied { color: var(--green); }
  .md-pre { padding: 12px 14px; overflow-x: auto; overscroll-behavior-x: contain; white-space: pre; color: var(--text-primary); font-size: var(--fs-code); line-height: var(--lh-code); }
  .hl-kw { color: var(--syn-kw); font-weight: 500; }
  .hl-str { color: var(--syn-str); }
  .hl-num { color: var(--syn-num); }
  .hl-com { color: var(--syn-com); font-style: italic; }
  .hl-typ { color: var(--syn-typ); }
  .hl-fn { color: var(--syn-fn); }
  .hl-line { display: inline-block; min-width: 100%; margin: 0 -14px; padding: 0 14px; }
  .hl-add { background: var(--diff-add-bg); color: var(--green); }
  .hl-del { background: var(--diff-del-bg); color: var(--red); }
  .hl-hunk { color: var(--accent); background: var(--diff-hunk-bg); }
</style>
