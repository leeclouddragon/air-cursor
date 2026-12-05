<script lang="ts">
  // 模块定位：<2KB 零依赖流式 Markdown 渲染组件（代码块一键复制、列表、标题、行内代码），避免引入臃肿高亮库。

  interface Props {
    text: string;
  }

  let { text }: Props = $props();
  let copiedIdx = $state<number | null>(null);

  type Block =
    | { kind: 'code'; lang: string; code: string }
    | { kind: 'heading'; level: 1 | 2 | 3; content: string }
    | { kind: 'list'; ordered: boolean; items: string[] }
    | { kind: 'quote'; content: string }
    | { kind: 'para'; content: string };

  type Span =
    | { kind: 'text'; value: string }
    | { kind: 'code'; value: string }
    | { kind: 'bold'; value: string };

  function parseInline(raw: string): Span[] {
    const spans: Span[] = [];
    const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) {
        spans.push({ kind: 'text', value: raw.slice(last, m.index) });
      }
      if (m[1] !== undefined) {
        spans.push({ kind: 'code', value: m[1] });
      } else if (m[2] !== undefined) {
        spans.push({ kind: 'bold', value: m[2] });
      }
      last = re.lastIndex;
    }
    if (last < raw.length) {
      spans.push({ kind: 'text', value: raw.slice(last) });
    }
    return spans;
  }

  const blocks = $derived.by((): Block[] => {
    if (!text) return [];
    const lines = text.split('\n');
    const out: Block[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      if (line.startsWith('```')) {
        const lang = line.slice(3).trim();
        const buf: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push({ kind: 'code', lang, code: buf.join('\n') });
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // Headings
      const hm = /^(#{1,3})\s+(.+)$/.exec(line);
      if (hm) {
        out.push({
          kind: 'heading',
          level: hm[1].length as 1 | 2 | 3,
          content: hm[2],
        });
        i++;
        continue;
      }

      // Blockquote
      if (line.startsWith('> ')) {
        const qbuf: string[] = [];
        while (i < lines.length && lines[i].startsWith('> ')) {
          qbuf.push(lines[i].slice(2));
          i++;
        }
        out.push({ kind: 'quote', content: qbuf.join('\n') });
        continue;
      }

      // Unordered / Ordered list
      const ul = /^[-*]\s+(.+)$/.exec(line);
      const ol = /^\d+\.\s+(.+)$/.exec(line);
      if (ul || ol) {
        const ordered = Boolean(ol);
        const listItems: string[] = [];
        while (i < lines.length) {
          const m = ordered
            ? /^\d+\.\s+(.+)$/.exec(lines[i])
            : /^[-*]\s+(.+)$/.exec(lines[i]);
          if (!m) break;
          listItems.push(m[1]);
          i++;
        }
        out.push({ kind: 'list', ordered, items: listItems });
        continue;
      }

      // Paragraph
      const pbuf: string[] = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].startsWith('```') &&
        !lines[i].startsWith('#') &&
        !lines[i].startsWith('> ') &&
        !/^([-*]|\d+\.)\s+/.test(lines[i])
      ) {
        pbuf.push(lines[i]);
        i++;
      }
      out.push({ kind: 'para', content: pbuf.join('\n') });
    }
    return out;
  });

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
</script>

<div class="md">
  {#each blocks as b, idx}
    {#if b.kind === 'code'}
      <div class="md-code-wrap">
        <div class="md-code-bar mono">
          <span>{b.lang || 'code'}</span>
          <button class="btn-copy" onclick={() => copyCode(idx, b.code)}>
            {copiedIdx === idx ? '已复制' : '复制'}
          </button>
        </div>
        <pre class="md-pre mono">{b.code}</pre>
      </div>
    {:else if b.kind === 'heading'}
      <div class="md-h md-h{b.level}">
        {#each parseInline(b.content) as s}
          {#if s.kind === 'code'}
            <code class="md-inline-code mono">{s.value}</code>
          {:else if s.kind === 'bold'}
            <strong>{s.value}</strong>
          {:else}
            {s.value}
          {/if}
        {/each}
      </div>
    {:else if b.kind === 'quote'}
      <blockquote class="md-quote">{b.content}</blockquote>
    {:else if b.kind === 'list'}
      {#if b.ordered}
        <ol class="md-list">
          {#each b.items as li}
            <li>
              {#each parseInline(li) as s}
                {#if s.kind === 'code'}
                  <code class="md-inline-code mono">{s.value}</code>
                {:else if s.kind === 'bold'}
                  <strong>{s.value}</strong>
                {:else}
                  {s.value}
                {/if}
              {/each}
            </li>
          {/each}
        </ol>
      {:else}
        <ul class="md-list">
          {#each b.items as li}
            <li>
              {#each parseInline(li) as s}
                {#if s.kind === 'code'}
                  <code class="md-inline-code mono">{s.value}</code>
                {:else if s.kind === 'bold'}
                  <strong>{s.value}</strong>
                {:else}
                  {s.value}
                {/if}
              {/each}
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <p class="md-p">
        {#each parseInline(b.content) as s}
          {#if s.kind === 'code'}
            <code class="md-inline-code mono">{s.value}</code>
          {:else if s.kind === 'bold'}
            <strong>{s.value}</strong>
          {:else}
            {s.value}
          {/if}
        {/each}
      </p>
    {/if}
  {/each}
</div>

<style>
  .md {
    display: flex;
    flex-direction: column;
    gap: 12px;
    color: var(--text-primary);
    font-size: var(--fs-transcript);
    line-height: var(--lh-transcript);
    letter-spacing: var(--ls-transcript);
    font-weight: 400;
  }

  .md-p {
    white-space: pre-wrap;
    word-break: break-word;
  }

  .md-h {
    font-weight: 600;
    color: var(--text-primary);
    letter-spacing: -0.015em;
    margin-top: 6px;
  }

  .md-h1 {
    font-size: 1.28em;
    line-height: 1.35;
  }

  .md-h2 {
    font-size: 1.14em;
    line-height: 1.4;
  }

  .md-h3 {
    font-size: 1.04em;
    line-height: 1.45;
  }

  .md-list {
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .md-quote {
    border-left: 2px solid var(--border-strong);
    padding: 2px 0 2px 12px;
    color: var(--text-secondary);
    white-space: pre-wrap;
  }

  .md-inline-code {
    padding: 1.5px 5px;
    border-radius: 4px;
    background: var(--bg-inline-code);
    border: 1px solid var(--border);
    color: var(--text-primary);
    font-size: 13px;
  }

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
    padding: 5px 10px;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 11.5px;
  }

  .btn-copy {
    border: none;
    background: transparent;
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 11px;
    color: var(--text-muted);
  }

  .btn-copy:hover {
    color: var(--text-primary);
    background: var(--bg-surface-hover);
  }

  .md-pre {
    padding: 10px 12px;
    overflow-x: auto;
    white-space: pre;
    color: var(--text-primary);
    font-size: 12.5px;
    line-height: 1.55;
  }
</style>
