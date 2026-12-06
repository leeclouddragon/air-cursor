<script lang="ts">
  import { i18n } from './i18n.svelte';
  import { cliGroupName } from './helpers';
  import { GlassSurface } from './liquid-glass';
  import { macosPopover } from './motion';
  import CliIcon from './CliIcon.svelte';
  import Icon from './Icon.svelte';
  import type { ProviderUsage, UsageOverview } from './types';

  interface Props {
    usage: UsageOverview | null;
    loading: boolean;
    onRefresh: () => void;
    onClose: () => void;
  }

  let { usage, loading, onRefresh, onClose }: Props = $props();
  let range = $state<'week' | 'today'>('week');

  const providers = $derived(usage?.providers ?? []);
  const totalTokens = $derived(
    providers.reduce((sum, p) => sum + (range === 'today' ? p.today.total_tokens : p.week.total_tokens), 0)
  );
  const totalChats = $derived(
    providers.reduce((sum, p) => sum + (range === 'today' ? p.today.session_count : p.week.session_count), 0)
  );

  function fmtTokens(n: number): string {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  }

  function fmtWindow(mins: number): string {
    if (mins >= 1440) return `${Math.round(mins / 1440)}d`;
    if (mins >= 60) return `${Math.round(mins / 60)}h`;
    return `${mins}m`;
  }

  function fmtResetEta(ms: number | null): string {
    if (!ms) return '';
    const diff = ms - Date.now();
    if (diff <= 0) return '<1m';
    const mins = Math.round(diff / 60_000);
    if (mins >= 1440) return `${Math.floor(mins / 1440)}d`;
    if (mins >= 60) return `${Math.floor(mins / 60)}h`;
    return `${mins}m`;
  }

  function barPct(p: ProviderUsage): number {
    if (p.quota) return Math.min(100, Math.max(2, p.quota.used_percent));
    const w = range === 'today' ? p.today : p.week;
    if (totalTokens <= 0 || w.total_tokens <= 0) return 0;
    return Math.min(100, Math.max(3, (w.total_tokens / totalTokens) * 100));
  }

  function cachePct(p: ProviderUsage): number | null {
    const w = range === 'today' ? p.today : p.week;
    const denom = w.input_tokens + w.cache_tokens;
    if (denom <= 0 || w.cache_tokens <= 0) return null;
    return Math.round((w.cache_tokens / denom) * 100);
  }
</script>

<div class="usage-pop-wrap" transition:macosPopover={{ origin: 'bottom left', y: 6, duration: 170 }}>
  <GlassSurface
    variant="menu"
    class="usage-pop"
    shadow="float"
    role="dialog"
    ariaLabel={i18n.t.usageTitle}
    tabindex={-1}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.key === 'Escape' && onClose()}
  >
    <div class="usage-head">
      <span class="usage-title">{i18n.t.usageTitle}</span>
      <div class="usage-head-right">
        <div class="usage-seg" role="radiogroup" aria-label={i18n.t.usageTitle}>
          <button
            type="button"
            role="radio"
            aria-checked={range === 'today'}
            class="usage-seg-btn {range === 'today' ? 'is-active' : ''}"
            onclick={() => (range = 'today')}
          >
            {i18n.t.usageToday}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={range === 'week'}
            class="usage-seg-btn {range === 'week' ? 'is-active' : ''}"
            onclick={() => (range = 'week')}
          >
            {i18n.t.usageWeek}
          </button>
        </div>
        <button
          class="usage-refresh"
          title={i18n.t.usageRefresh}
          aria-label={i18n.t.usageRefresh}
          disabled={loading}
          onclick={onRefresh}
        >
          <Icon name="refresh" size={14} class={loading ? 'is-spin' : ''} />
        </button>
      </div>
    </div>

    {#if loading && providers.length === 0}
      <div class="usage-empty">{i18n.t.usageLoading}</div>
    {:else}
      <div class="usage-list">
        {#each providers as p (p.cli_type)}
          {@const win = range === 'today' ? p.today : p.week}
          {@const pct = barPct(p)}
          {@const cached = cachePct(p)}
          {@const warnTone = p.quota && p.quota.used_percent >= 90 ? 'is-red' : p.quota && p.quota.used_percent >= 75 ? 'is-amber' : ''}
          <div class="usage-item">
            <div class="usage-item-top">
              <span class="usage-item-name">
                <CliIcon type={p.cli_type} size={16} />
                <span>{cliGroupName(p.cli_type)}</span>
                {#if p.quota?.plan_type}
                  <span class="usage-plan">{p.quota.plan_type}</span>
                {/if}
              </span>
              <span class="usage-item-total mono">
                {win.total_tokens > 0 ? fmtTokens(win.total_tokens) : '—'}
              </span>
            </div>

            <div class="usage-track">
              <div class="usage-fill {warnTone}" style="width: {pct.toFixed(1)}%"></div>
            </div>

            <div class="usage-item-sub">
              {#if p.quota}
                <span>
                  {i18n.t.usageQuota(Math.round(p.quota.used_percent), fmtWindow(p.quota.window_minutes))}
                  {#if p.quota.resets_at_ms}
                    · {i18n.t.usageResetsIn(fmtResetEta(p.quota.resets_at_ms))}
                  {/if}
                </span>
              {:else if win.total_tokens > 0}
                <span>
                  {i18n.t.usageChats(win.session_count)}
                  {#if win.output_tokens > 0}
                    · {fmtTokens(win.output_tokens)} out
                  {/if}
                  {#if cached !== null}
                    · {i18n.t.usageCached(cached)}
                  {/if}
                </span>
              {:else}
                <span>{i18n.t.usageUnused}</span>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="usage-foot">
        <span class="mono">{i18n.t.usageTotalLabel} {fmtTokens(totalTokens)} · {i18n.t.usageChats(totalChats)}</span>
        <span>{i18n.t.usageFooterNote}</span>
      </div>
    {/if}
  </GlassSurface>
</div>

<style>
  .usage-pop-wrap {
    position: fixed;
    left: 16px;
    bottom: 58px;
    width: 304px;
    z-index: var(--z-popover);
  }
  .usage-pop-wrap :global(.usage-pop) {
    border-radius: 14px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .usage-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .usage-title {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 600;
    color: var(--text-primary);
  }
  .usage-head-right { display: inline-flex; align-items: center; gap: 5px; }
  .usage-seg {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 7px;
    background: var(--glass-track-bg);
    border: 1px solid var(--border);
  }
  .usage-seg-btn {
    height: 22px;
    padding: 0 8px;
    border-radius: 5px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-weight: 500;
    color: var(--text-muted);
  }
  .usage-seg-btn.is-active {
    background: var(--bg-active);
    color: var(--text-primary);
    box-shadow: var(--active-row-shadow);
  }
  .usage-refresh {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .usage-refresh:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }
  @keyframes usage-spin { to { transform: rotate(360deg); } }
  .usage-refresh :global(.is-spin) { animation: usage-spin 800ms linear infinite; }

  .usage-empty {
    padding: 14px 4px;
    text-align: center;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-muted);
  }
  .usage-list { display: flex; flex-direction: column; gap: 11px; }
  .usage-item { display: flex; flex-direction: column; gap: 5px; }
  .usage-item-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .usage-item-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-primary);
  }
  .usage-plan {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-weight: 500;
    color: var(--text-secondary);
    text-transform: capitalize;
  }
  .usage-item-total {
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-weight: 500;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  .usage-track {
    width: 100%;
    height: 5px;
    border-radius: 999px;
    background: var(--bg-surface-hover);
    overflow: hidden;
  }
  .usage-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    transition: width 260ms var(--ease-spring-smooth);
  }
  .usage-fill.is-amber { background: var(--amber); }
  .usage-fill.is-red { background: var(--red); }
  .usage-item-sub {
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .usage-foot {
    padding-top: 8px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
  }

  @media (prefers-reduced-motion: reduce) {
    .usage-fill { transition: none; }
    .usage-refresh :global(.is-spin) { animation: none; }
  }
</style>
