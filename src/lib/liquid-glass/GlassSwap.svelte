<script lang="ts">
  // Liquid Glass `GlassSwap`: when a label changes, letters materialize out of a soft
  // optical blur in rapid stagger (10ms per char), matching liquidglass.onemorethink.dev.
  interface Props {
    text: string;
    class?: string;
  }

  let { text, class: className = '' }: Props = $props();

  let turn = $state(0);
  let lastText = '';
  let initialized = false;

  $effect(() => {
    const cur = text;
    if (!initialized) {
      initialized = true;
      lastText = cur;
      return;
    }
    if (cur !== lastText) {
      lastText = cur;
      turn += 1;
    }
  });
</script>

{#if turn === 0}
  <span class={className}>{text}</span>
{:else}
  {#key turn}
    <span class="lg-swap {className}" aria-label={text}>
      {#each Array.from(text) as char, i}
        <span data-glass-letter="" style="--glass-c: {i}" aria-hidden="true">{char}</span>
      {/each}
    </span>
  {/key}
{/if}

<style>
  .lg-swap {
    display: inline;
  }
</style>
