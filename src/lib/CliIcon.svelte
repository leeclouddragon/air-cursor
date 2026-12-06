<script module lang="ts">
  let nextGradId = 0;
  const CODEX_D =
    'M22.3 9.8a6 6 0 0 0-.5-4.9 6.1 6.1 0 0 0-6.5-2.9A6.1 6.1 0 0 0 5 4.2 6 6 0 0 0 1 7.1a6.1 6.1 0 0 0 .7 7.1 6 6 0 0 0 .5 4.9 6.1 6.1 0 0 0 6.5 2.9 6 6 0 0 0 4.6 2 6.1 6.1 0 0 0 5.8-4.2 6 6 0 0 0 4-2.9 6.1 6.1 0 0 0-.8-7.1m-9 12.6a4.5 4.5 0 0 1-2.9-1l.1-.1 4.8-2.8a.8.8 0 0 0 .4-.7v-6.7l2 1.2a.1.1 0 0 1 .1.1V18a4.5 4.5 0 0 1-4.5 4.4m-9.7-4.1a4.5 4.5 0 0 1-.5-3l.1.1 4.8 2.8a.8.8 0 0 0 .8 0l5.8-3.4v2.3l-.1.1L9.7 20a4.5 4.5 0 0 1-6.1-1.7M2.3 7.9a4.5 4.5 0 0 1 2.4-2v5.7a.8.8 0 0 0 .4.7l5.8 3.4-2 1.2h-.1L4 14.1a4.5 4.5 0 0 1-1.7-6.2m16.6 3.9-5.8-3.4 2-1.2h.1l4.8 2.8a4.5 4.5 0 0 1-.7 8.1v-5.7a.8.8 0 0 0-.4-.6m2-3.1-.1-.1-4.8-2.8a.8.8 0 0 0-.8 0L9.4 9.2V6.9l.1-.1L14.3 4A4.5 4.5 0 0 1 21 8.7zM8.3 12.9l-2-1.2-.1-.1V6.1a4.5 4.5 0 0 1 7.4-3.5l-.1.1L8.7 5.5a.8.8 0 0 0-.4.7zm1.1-2.4L12 9l2.6 1.5v3L12 15l-2.6-1.5z';
  const CLAUDE_D =
    'm4.7 16 4.7-2.6.1-.2-.1-.1h-.2l-.8-.1-2.7-.1-2.3-.1-2.3-.1-.6-.1-.5-.7.1-.4.5-.3.7.1 1.5.1 2.3.2 1.7.1 2.4.3h.4l.1-.2-.1-.1-.1-.1L7 9.8 4.4 8.1l-1.3-1-.7-.5-.4-.5-.2-1 .7-.7.9.1.2.1.9.7 1.9 1.5 2.5 1.8.4.3.1-.1v-.1l-.2-.3L7.7 6 6.3 3.5l-.6-1-.2-.6-.1-.7.9-.9.4-.1 1 .1.4.4.6 1.4 1 2.2 1.6 3 .5.9.2.8.1.3h.2v-.1l.1-1.7.2-2.1.2-2.7.1-.8.4-.9.7-.5.6.3.5.7-.1.4-.3 1.9-.6 2.9-.4 1.9h.2l.2-.2 1-1.3 1.7-2.1.7-.8.9-.9.5-.4h1l.8 1.1-.3 1.2-1.1 1.3-.9 1.1-1.3 1.7-.8 1.4.1.1h.2l2.9-.6 1.5-.3 1.8-.3.8.4.1.4-.3.8-2 .5-2.3.5-3.4.8v.1l1.5.1.7.1h1.6l3 .2.8.5.5.6-.1.5-1.2.6-1.6-.4-3.8-.9-1.3-.3h-.2v.1l1.1 1.1 2 1.8 2.5 2.3.1.6-.3.5-.3-.1-2.2-1.7-.9-.7-1.9-1.6h-.1v.2l.4.6 2.3 3.5.1 1.1-.2.4-.6.2-.7-.1-1.4-1.9-1.5-2.1-1.1-1.9-.1.1-.7 7.3-.3.4-.7.3-.6-.5-.3-.7.3-1.5.4-1.9.3-1.5.3-1.9.2-.6v-.1h-.1l-1.4 2-2.2 2.9-1.7 1.8-.4.2-.7-.4.1-.7z';
  const AGY_D =
    'M19.9 20.6c1.1.8 2.7.3 1.2-1.2C16.7 15 17.6 3 12 3S7.4 15 2.9 19.4c-1.6 1.6.1 2 1.2 1.2 4.2-2.9 4-7.9 7.9-7.9s3.7 5 7.9 7.9';
</script>

<script lang="ts">
  import type { CliType } from './types';

  interface Props {
    type: CliType;
    size?: number;
    class?: string;
  }

  let { type, size = 16, class: className = '' }: Props = $props();
  const gradId = `ag${++nextGradId}`;
  const isBrand = $derived(type === 'codex' || type === 'claude' || type === 'agy');
</script>

<svg
  class="cli-svg cli-svg-{isBrand ? type : 'other'} {className}"
  viewBox={type === 'agy' ? '0 0 24 24' : type === 'codex' || type === 'claude' ? '-3 -3 30 30' : '0 0 16 16'}
  width={size}
  height={size}
  fill={isBrand ? undefined : 'none'}
  role="img"
  aria-label={type === 'codex' ? 'Codex' : type === 'claude' ? 'Claude Code' : type === 'agy' ? 'Antigravity' : type}
>
  {#if type === 'agy'}
    <defs>
      <linearGradient id={gradId} x1="12%" y1="92%" x2="88%" y2="8%">
        <stop offset="0%" stop-color="#4285F4" />
        <stop offset="38%" stop-color="#34A853" />
        <stop offset="70%" stop-color="#FBBC05" />
        <stop offset="100%" stop-color="#EA4335" />
      </linearGradient>
    </defs>
    <path fill={`url(#${gradId})`} d={AGY_D} />
  {:else if type === 'codex'}
    <path fill="currentColor" d={CODEX_D} />
  {:else if type === 'claude'}
    <path fill="currentColor" d={CLAUDE_D} />
  {:else}
    <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2.2" stroke="currentColor" stroke-width="1.35" />
    <path d="M5.2 6.2L7.4 8l-2.2 1.8M8.8 9.8h2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {/if}
</svg>

<style>
  .cli-svg { display: inline-block; flex-shrink: 0; vertical-align: middle; }
  .cli-svg-codex { color: var(--text-primary); }
  .cli-svg-claude { color: var(--brand-claude); }
  .cli-svg-other { color: var(--text-secondary); }
</style>
