<script lang="ts">
  // Single monochrome SF-style vector icon registry (replaces 40+ duplicated inline SVGs).
  export type IconName =
    | 'sidebar'
    | 'search'
    | 'filter'
    | 'compose'
    | 'chevron-right'
    | 'chevron-left'
    | 'chevron-up'
    | 'chevron-down'
    | 'plus'
    | 'close'
    | 'folder'
    | 'more'
    | 'arrow-up-right'
    | 'arrow-up'
    | 'arrow-down'
    | 'stop'
    | 'check'
    | 'bolt'
    | 'file'
    | 'terminal'
    | 'globe'
    | 'copy'
    | 'reply'
    | 'sun'
    | 'moon'
    | 'monitor'
    | 'settings'
    | 'bar-chart'
    | 'refresh'
    | 'code'
    | 'shield'
    | 'list-check'
    | 'circle'
    | 'quote'
    | 'image'
    | 'alert';

  interface Props {
    name: IconName;
    size?: number;
    class?: string;
  }

  let { name, size = 16, class: className = '' }: Props = $props();
</script>

<svg
  class="ui-ico {className}"
  viewBox="0 0 16 16"
  width={size}
  height={size}
  fill="none"
  aria-hidden="true"
>
  {#if name === 'sidebar'}
    <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" stroke="currentColor" stroke-width="1.35" />
    <path d="M5.8 2.75v10.5" stroke="currentColor" stroke-width="1.35" />
  {:else if name === 'search'}
    <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" stroke-width="1.35" />
    <path d="M10.6 10.6L13.8 13.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'filter'}
    <path d="M2.4 3.8h11.2M4.4 8h7.2M6.4 12.2h3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'compose'}
    <path d="M11.6 2.6l1.8 1.8-7.4 7.4-2.5.7.7-2.5 7.4-7.4z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
  {:else if name === 'chevron-right'}
    <path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'chevron-left'}
    <path d="M10 4L6 8l4 4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'chevron-up'}
    <path d="M4 10l4-4 4 4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'chevron-down'}
    <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'plus'}
    <path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'close'}
    <path d="M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'folder'}
    <path d="M2.2 4.5A1.5 1.5 0 0 1 3.7 3h2.6l1.3 1.4h4.7A1.5 1.5 0 0 1 13.8 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5V4.5z" stroke="currentColor" stroke-width="1.35" />
  {:else if name === 'more'}
    <circle cx="3.8" cy="8" r="1.15" fill="currentColor" />
    <circle cx="8" cy="8" r="1.15" fill="currentColor" />
    <circle cx="12.2" cy="8" r="1.15" fill="currentColor" />
  {:else if name === 'arrow-up-right'}
    <path d="M3.8 12.2L12.2 3.8M5.6 3.8h6.6v6.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'arrow-up'}
    <path d="M8 13V3M3.8 7.2L8 3l4.2 4.2" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'arrow-down'}
    <path d="M8 3v10M3.8 8.8L8 13l4.2-4.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'stop'}
    <rect x="4" y="4" width="8" height="8" rx="1.8" fill="currentColor" />
  {:else if name === 'check'}
    <path d="M3.4 8.3l3 3 6.2-6.6" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'bolt'}
    <path d="M9 1.6L3.2 9h4.1L6.6 14.4 13 6.6H8.6L9 1.6z" fill="currentColor" />
  {:else if name === 'file'}
    <path d="M3.8 2.4h5.2l3.2 3.2v7.6a.9.9 0 0 1-.9.9H3.8a.9.9 0 0 1-.9-.9V3.3a.9.9 0 0 1 .9-.9z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
    <path d="M8.8 2.5v3.2h3.2" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
  {:else if name === 'terminal'}
    <path d="M2.6 4.4L6.2 8l-3.6 3.6M7.6 11.6h5.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'globe'}
    <circle cx="8" cy="8" r="5.4" stroke="currentColor" stroke-width="1.35" />
    <path d="M2.8 8h10.4M8 2.6c1.5 1.4 2.3 3.3 2.3 5.4S9.5 12 8 13.4C6.5 12 5.7 10.1 5.7 8S6.5 4 8 2.6z" stroke="currentColor" stroke-width="1.35" />
  {:else if name === 'copy'}
    <rect x="5.2" y="5.2" width="7.6" height="7.6" rx="1.5" stroke="currentColor" stroke-width="1.35" />
    <path d="M10.8 5.2V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5.3A1.5 1.5 0 0 0 4 10.8h1.2" stroke="currentColor" stroke-width="1.35" />
  {:else if name === 'reply'}
    <path d="M6.2 4.2L2.8 7.5l3.4 3.3M3 7.5h6.5a3.7 3.7 0 0 1 3.7 3.7v.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'sun'}
    <circle cx="8" cy="8" r="2.75" stroke="currentColor" stroke-width="1.35" />
    <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.95.95M11.15 11.15l.95.95M12.1 3.9l-.95.95M4.85 11.15l-.95.95" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'moon'}
    <path d="M12.9 9.7A5.2 5.2 0 0 1 6.3 3.1a5.4 5.4 0 1 0 6.6 6.6z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
  {:else if name === 'monitor'}
    <rect x="2.2" y="2.8" width="11.6" height="8.2" rx="1.6" stroke="currentColor" stroke-width="1.35" />
    <path d="M5.6 13.4h4.8M8 11v2.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'settings'}
    <circle cx="8" cy="8" r="2.1" stroke="currentColor" stroke-width="1.35" />
    <path d="M6.8 2.4h2.4l.4 1.6c.4.14.8.35 1.15.62l1.55-.5 1.2 2.08-1.18 1.08c.05.23.08.47.08.72s-.03.49-.08.72l1.18 1.08-1.2 2.08-1.55-.5c-.35.27-.75.48-1.15.62l-.4 1.6H6.8l-.4-1.6a4.5 4.5 0 0 1-1.15-.62l-1.55.5-1.2-2.08 1.18-1.08A4.3 4.3 0 0 1 3.6 8c0-.25.03-.49.08-.72L2.5 6.2l1.2-2.08 1.55.5c.35-.27.75-.48 1.15-.62l.4-1.6z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
  {:else if name === 'bar-chart'}
    <path d="M3.2 12.8V9.2M8 12.8V4.2M12.8 12.8V6.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  {:else if name === 'refresh'}
    <path d="M13 8a5 5 0 1 1-1.4-3.5L13 5.9M13 3.2v2.7h-2.7" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'code'}
    <path d="M5.4 4.8L2.2 8l3.2 3.2M10.6 4.8L13.8 8l-3.2 3.2M9.1 3.6L6.9 12.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'shield'}
    <path d="M8 2.2l4.8 1.9v3.6c0 3-2 5.1-4.8 6.1-2.8-1-4.8-3.1-4.8-6.1V4.1L8 2.2z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
  {:else if name === 'list-check'}
    <path d="M2.6 4.4l1.2 1.2 2.2-2.2M8 4.4h5.4M2.6 8.4l1.2 1.2 2.2-2.2M8 8.4h5.4M2.6 12.2h2.2M8 12.2h5.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'circle'}
    <circle cx="8" cy="8" r="4.6" stroke="currentColor" stroke-width="1.35" />
  {:else if name === 'quote'}
    <path d="M6.4 5.2H4.2a1.4 1.4 0 0 0-1.4 1.4v1.8a1.4 1.4 0 0 0 1.4 1.4h1.4c0 1.2-.6 1.9-1.8 2.3M13.2 5.2H11a1.4 1.4 0 0 0-1.4 1.4v1.8a1.4 1.4 0 0 0 1.4 1.4h1.4c0 1.2-.6 1.9-1.8 2.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'image'}
    <rect x="2.2" y="3" width="11.6" height="10" rx="1.8" stroke="currentColor" stroke-width="1.35" />
    <circle cx="5.6" cy="6.2" r="1.1" stroke="currentColor" stroke-width="1.35" />
    <path d="M2.8 11.4l3-2.8 2.2 2 2.3-2.4 2.9 3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
  {:else if name === 'alert'}
    <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.35" />
    <path d="M8 5.2v3.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
    <circle cx="8" cy="10.8" r="0.7" fill="currentColor" />
  {/if}
</svg>

<style>
  .ui-ico {
    display: inline-block;
    flex-shrink: 0;
  }
</style>
