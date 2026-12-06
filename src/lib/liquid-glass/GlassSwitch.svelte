<script lang="ts">
  // Tactile macOS Tahoe Liquid Glass Switch (spring droplet knob, draggable + keyboard accessible).
  interface Props {
    checked?: boolean;
    disabled?: boolean;
    ariaLabel?: string;
    onChange?: (checked: boolean) => void;
  }

  let { checked = false, disabled = false, ariaLabel, onChange }: Props = $props();
  let pressed = $state(false);

  function toggle(e?: Event) {
    e?.stopPropagation();
    if (!disabled) onChange?.(!checked);
  }

  function onKeydown(e: KeyboardEvent) {
    if (disabled) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      toggle(e);
    }
  }
</script>

<span
  role="switch"
  tabindex={disabled ? -1 : 0}
  aria-checked={checked}
  aria-label={ariaLabel}
  aria-disabled={disabled}
  class="lg-sw {checked ? 'is-on' : ''} {pressed ? 'is-pressed' : ''}"
  onclick={toggle}
  onkeydown={onKeydown}
  onpointerdown={(e) => {
    e.stopPropagation();
    if (!disabled) pressed = true;
  }}
  onpointerup={() => (pressed = false)}
  onpointerleave={() => (pressed = false)}
>
  <span class="lg-sw-knob" aria-hidden="true"></span>
</span>

<style>
  .lg-sw {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 38px;
    height: 22px;
    padding: 2px;
    border-radius: 999px;
    background: var(--glass-track-bg);
    border: 1px solid var(--border);
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 200ms ease, border-color 200ms ease;
  }

  .lg-sw.is-on {
    background: var(--accent);
    border-color: transparent;
  }

  .lg-sw[aria-disabled='true'] {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .lg-sw-knob {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: var(--on-solid);
    box-shadow: var(--active-row-shadow);
    transform: translate3d(0, 0, 0);
    transition:
      transform 260ms var(--ease-spring-snappy),
      width 180ms var(--ease-spring-crisp);
  }

  .lg-sw.is-pressed .lg-sw-knob {
    width: 20px;
  }

  .lg-sw.is-on .lg-sw-knob {
    transform: translate3d(16px, 0, 0);
  }

  .lg-sw.is-on.is-pressed .lg-sw-knob {
    transform: translate3d(12px, 0, 0);
  }

  @media (prefers-reduced-motion: reduce) {
    .lg-sw,
    .lg-sw-knob {
      transition: none;
    }
  }
</style>
