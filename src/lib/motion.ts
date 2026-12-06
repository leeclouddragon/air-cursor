// Native macOS ProMotion (120Hz) Apple-Physics Spring & Spatial Scaling Engine.
// Zero dependencies, framerate-independent (60Hz / 120Hz / 144Hz+), and strictly
// auto-hibernating (0% idle CPU/GPU when settled).

import type { TransitionConfig } from 'svelte/transition';

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
  precision?: number;
}

/**
 * Apple CoreAnimation / SwiftUI-calibrated spring presets.
 * - SNAPPY: Popovers, menus, chips, active highlight glide (~1% organic settle)
 * - SMOOTH: Sidebar, sheets, disclosures, canvas transitions (critically damped, zero bounce)
 * - BOUNCY: Toggle knobs, micro tactile feedback (~6-8% lively rebound)
 * - CRISP:  Chevrons, floating toolbars, fast micro-states
 * - SCROLL: Display-linked scroll-to-bottom & streaming auto-follow (critically damped)
 * - ZOOM:   Continuous trackpad pinch & Cmd+/-/0 spatial zoom
 */
export const SPRING = {
  SNAPPY: { stiffness: 420, damping: 32, mass: 0.9, precision: 0.001 },
  SMOOTH: { stiffness: 280, damping: 33.47, mass: 1.0, precision: 0.001 },
  BOUNCY: { stiffness: 420, damping: 24, mass: 0.9, precision: 0.001 },
  CRISP: { stiffness: 540, damping: 36, mass: 0.85, precision: 0.001 },
  SCROLL: { stiffness: 190, damping: 27.6, mass: 1.0, precision: 0.35 },
  ZOOM: { stiffness: 320, damping: 34, mass: 1.0, precision: 0.0005 },
} as const satisfies Record<string, SpringConfig>;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Exact closed-form damped harmonic oscillator response y(t) from 0 -> 1.
 * Matches Apple's CASpringAnimation analytical curve.
 */
export function evaluateSpring(tSec: number, cfg: SpringConfig): number {
  if (tSec <= 0) return 0;
  const { stiffness: k, damping: c, mass: m } = cfg;
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));

  if (zeta < 1 - 1e-6) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * w0 * tSec);
    return 1 - decay * (Math.cos(wd * tSec) + ((zeta * w0) / wd) * Math.sin(wd * tSec));
  }
  if (Math.abs(zeta - 1) <= 1e-6) {
    const decay = Math.exp(-w0 * tSec);
    return 1 - decay * (1 + w0 * tSec);
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1);
}

/**
 * Build a normalized easing function f(0)=0, f(1)=1 for Svelte's Web Animations
 * compositor transitions (which run on CoreAnimation at native 120Hz).
 */
export function createSpringEasing(
  cfg: SpringConfig,
  durationMs: number
): (t: number) => number {
  const durSec = Math.max(0.05, durationMs / 1000);
  const endVal = evaluateSpring(durSec, cfg) || 1;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return evaluateSpring(t * durSec, cfg) / endVal;
  };
}

const easeSnappy300 = createSpringEasing(SPRING.SNAPPY, 300);
const easeSmooth320 = createSpringEasing(SPRING.SMOOTH, 320);
const easeCrisp220 = createSpringEasing(SPRING.CRISP, 220);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Native macOS NSPopover / Menu scale + lift transition.
 * Anchors to the trigger edge (`origin`) so popovers grow organically out of their button.
 */
export function macosPopover(
  _node: Element,
  params: {
    origin?: string;
    y?: number;
    scale?: number;
    duration?: number;
  } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const origin = params.origin ?? 'bottom right';
  const y = reduced ? 0 : (params.y ?? 6);
  const fromScale = reduced ? 1 : (params.scale ?? 0.93);
  const duration = reduced ? 100 : (params.duration ?? 260);
  const easing = reduced ? (t: number) => t : easeSnappy300;

  return {
    duration,
    easing,
    css: (t) => {
      const scale = fromScale + (1 - fromScale) * t;
      const ty = (1 - t) * y;
      const opacity = clamp01(t * 1.35);
      return `transform-origin: ${origin}; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}); opacity: ${opacity.toFixed(3)};`;
    },
  };
}

/**
 * Native macOS Spotlight / Sheet scale transition for Cmd+K Command Palette.
 */
export function macosSheet(
  _node: Element,
  params: { y?: number; scale?: number; duration?: number } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const y = reduced ? 0 : (params.y ?? -10);
  const fromScale = reduced ? 1 : (params.scale ?? 0.945);
  const duration = reduced ? 110 : (params.duration ?? 280);
  const easing = reduced ? (t: number) => t : easeSnappy300;

  return {
    duration,
    easing,
    css: (t) => {
      const scale = fromScale + (1 - fromScale) * t;
      const ty = (1 - t) * y;
      const opacity = clamp01(t * 1.45);
      return `transform-origin: center top; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}); opacity: ${opacity.toFixed(3)};`;
    },
  };
}

/**
 * Crisp backdrop fade paired with `macosSheet`.
 */
export function macosBackdrop(
  _node: Element,
  params: { duration?: number } = {}
): TransitionConfig {
  const duration = prefersReducedMotion() ? 90 : (params.duration ?? 210);
  return {
    duration,
    easing: (t) => 1 - Math.pow(1 - t, 3),
    css: (t) => `opacity: ${t.toFixed(3)};`,
  };
}

/**
 * Smooth macOS disclosure / accordion spring reveal (Sidebar groups, Thinking rail,
 * Tool activity rail, File list, Inline diffs).
 */
export function macosSlide(
  node: Element,
  params: { duration?: number; y?: number } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const style = getComputedStyle(node);
  const height = parseFloat(style.height) || (node as HTMLElement).scrollHeight || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const paddingBottom = parseFloat(style.paddingBottom) || 0;
  const marginTop = parseFloat(style.marginTop) || 0;
  const marginBottom = parseFloat(style.marginBottom) || 0;
  const y = reduced ? 0 : (params.y ?? -4);
  const duration = reduced ? 90 : (params.duration ?? 280);

  return {
    duration,
    easing: reduced ? (t: number) => t : easeSmooth320,
    css: (t) => {
      const ct = clamp01(t);
      const opacity = clamp01(ct * 1.3);
      const ty = (1 - ct) * y;
      return [
        'overflow: hidden',
        `height: ${(ct * height).toFixed(2)}px`,
        `padding-top: ${(ct * paddingTop).toFixed(2)}px`,
        `padding-bottom: ${(ct * paddingBottom).toFixed(2)}px`,
        `margin-top: ${(ct * marginTop).toFixed(2)}px`,
        `margin-bottom: ${(ct * marginBottom).toFixed(2)}px`,
        `opacity: ${opacity.toFixed(3)}`,
        `transform: translate3d(0, ${ty.toFixed(2)}px, 0)`,
      ].join('; ') + ';';
    },
  };
}

/**
 * macOS Control Center / System Settings horizontal drill-down slide for popover subpages.
 */
export function macosPageSlide(
  _node: Element,
  params: { direction?: 1 | -1; duration?: number } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const dir = params.direction ?? 1;
  const duration = reduced ? 80 : (params.duration ?? 220);
  const travel = reduced ? 0 : 14 * dir;

  return {
    duration,
    easing: reduced ? (t: number) => t : easeCrisp220,
    css: (t) => {
      const tx = (1 - t) * travel;
      const scale = reduced ? 1 : 0.985 + 0.015 * clamp01(t);
      const opacity = clamp01(t * 1.4);
      return `transform: translate3d(${tx.toFixed(2)}px, 0, 0) scale(${scale.toFixed(4)}); opacity: ${opacity.toFixed(3)};`;
    },
  };
}

/**
 * Crisp spring pop-in/out for Floating Jump-to-Bottom FAB, banners, pills, Zoom HUD.
 */
export function macosPop(
  _node: Element,
  params: { y?: number; scale?: number; duration?: number } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const y = reduced ? 0 : (params.y ?? 6);
  const fromScale = reduced ? 1 : (params.scale ?? 0.88);
  const duration = reduced ? 90 : (params.duration ?? 240);

  return {
    duration,
    easing: reduced ? (t: number) => t : easeSnappy300,
    css: (t) => {
      const scale = fromScale + (1 - fromScale) * t;
      const ty = (1 - t) * y;
      const opacity = clamp01(t * 1.45);
      return `transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}); opacity: ${opacity.toFixed(3)};`;
    },
  };
}

/**
 * Whisper-subtle spatial depth entrance when switching tasks or Draft <-> Active Chat.
 */
export function macosCanvasReveal(
  _node: Element,
  params: { duration?: number } = {}
): TransitionConfig {
  const reduced = prefersReducedMotion();
  const duration = reduced ? 80 : (params.duration ?? 220);

  return {
    duration,
    easing: reduced ? (t: number) => t : easeSmooth320,
    css: (t) => {
      const ct = clamp01(t);
      const scale = reduced ? 1 : 0.992 + 0.008 * ct;
      const ty = reduced ? 0 : (1 - ct) * 4;
      return `transform-origin: center 25%; transform: translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}); opacity: ${clamp01(ct * 1.35).toFixed(3)};`;
    },
  };
}

/**
 * Framerate-independent, velocity-preserving, auto-hibernating 1D spring.
 * Integrates with fixed 1ms substeps so 60Hz, 120Hz, 144Hz, and 240Hz displays
 * produce identical physical trajectories and stop rAF immediately at rest.
 */
export class SpringValue {
  value: number;
  target: number;
  velocity = 0;

  private config: SpringConfig;
  private onUpdate: (value: number, settled: boolean) => void;
  private rafId: number | null = null;
  private lastTs = 0;

  constructor(
    initial: number,
    config: SpringConfig,
    onUpdate: (value: number, settled: boolean) => void
  ) {
    this.value = initial;
    this.target = initial;
    this.config = config;
    this.onUpdate = onUpdate;
  }

  get active(): boolean {
    return this.rafId !== null;
  }

  setTarget(nextTarget: number, opts?: { immediate?: boolean; velocity?: number }) {
    this.target = nextTarget;
    if (opts?.velocity !== undefined) {
      this.velocity = opts.velocity;
    }
    if (opts?.immediate || prefersReducedMotion()) {
      this.cancel();
      this.value = nextTarget;
      this.velocity = 0;
      this.onUpdate(this.value, true);
      return;
    }
    const eps = this.config.precision ?? 0.001;
    if (Math.abs(this.target - this.value) <= eps && Math.abs(this.velocity) <= eps) {
      this.value = nextTarget;
      this.velocity = 0;
      this.onUpdate(this.value, true);
      return;
    }
    if (this.rafId === null && typeof window !== 'undefined') {
      this.lastTs = performance.now();
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  jump(value: number) {
    this.cancel();
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  cancel() {
    if (this.rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.velocity = 0;
  }

  /** Step deterministically by `dtMs` milliseconds (exposed for unit tests too). */
  step(dtMs: number): boolean {
    const clampedMs = Math.min(Math.max(dtMs, 0.5), 40);
    const { stiffness, damping, mass } = this.config;
    const eps = this.config.precision ?? 0.001;
    const substeps = Math.max(1, Math.ceil(clampedMs));
    const h = (clampedMs / substeps) / 1000;

    for (let i = 0; i < substeps; i++) {
      const displacement = this.value - this.target;
      const accel = (-stiffness * displacement - damping * this.velocity) / mass;
      this.velocity += accel * h;
      this.value += this.velocity * h;
    }

    const settled =
      Math.abs(this.target - this.value) <= eps &&
      Math.abs(this.velocity) <= eps * 12;
    if (settled) {
      this.value = this.target;
      this.velocity = 0;
    }
    return settled;
  }

  private tick = (now: number) => {
    const dtMs = now - this.lastTs;
    this.lastTs = now;
    const settled = this.step(dtMs);
    if (settled) {
      this.rafId = null;
      this.onUpdate(this.value, true);
    } else {
      this.onUpdate(this.value, false);
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  };
}

/**
 * Display-linked 120Hz critically-damped scroll controller.
 * Smoothly glides to targets (jump-to-bottom, streaming follow) while
 * yielding immediately the instant the user touches the trackpad or scrollbar.
 */
export function createSpringScroll(
  getEl: () => HTMLElement | undefined,
  onSync?: (scrollTop: number) => void
) {
  let spring: SpringValue | null = null;
  let internalWriting = false;

  function ensureSpring(): SpringValue {
    if (!spring) {
      const current = getEl()?.scrollTop ?? 0;
      spring = new SpringValue(current, SPRING.SCROLL, (val) => {
        const el = getEl();
        if (!el) {
          spring?.cancel();
          return;
        }
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.min(maxTop, Math.max(0, val));
        internalWriting = true;
        el.scrollTop = clamped;
        internalWriting = false;
        onSync?.(clamped);
      });
    }
    return spring;
  }

  return {
    get isWriting(): boolean {
      return internalWriting;
    },
    get isActive(): boolean {
      return spring?.active ?? false;
    },
    /** Smoothly glide to a target scrollTop (e.g. clicking Jump-to-Bottom). */
    scrollTo(targetTop: number, immediate = false) {
      const el = getEl();
      if (!el) return;
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const clamped = Math.min(maxTop, Math.max(0, targetTop));
      const s = ensureSpring();
      if (!s.active) {
        s.jump(el.scrollTop);
      }
      // If very far (> 2800px), jump closer first so spring covers a snappy perceptual distance
      if (!immediate && Math.abs(clamped - s.value) > 2800) {
        s.jump(clamped > s.value ? clamped - 1400 : clamped + 1400);
      }
      s.setTarget(clamped, { immediate });
    },
    /** Chase the growing bottom smoothly during live token streaming. */
    chaseBottom(immediate = false) {
      const el = getEl();
      if (!el) return;
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxTop <= el.scrollTop + 0.5 && !(spring?.active)) return;
      const s = ensureSpring();
      if (!s.active) {
        s.jump(el.scrollTop);
      }
      // Keep tiny delta ultra-crisp, larger jumps silky
      if (immediate || Math.abs(maxTop - el.scrollTop) > 2200) {
        s.setTarget(maxTop, { immediate: true });
      } else {
        s.setTarget(maxTop);
      }
    },
    /** Cancel immediately when user scrolls with trackpad/wheel/keys. */
    cancel() {
      spring?.cancel();
    },
    destroy() {
      spring?.cancel();
      spring = null;
    },
  };
}

/**
 * Slice a UTF-16 string cleanly without splitting surrogate pairs (emojis / astral chars).
 */
export function safeSliceChars(text: string, approxChars: number): [string, string] {
  if (approxChars >= text.length) return [text, ''];
  if (approxChars <= 0) return ['', text];
  let idx = approxChars;
  const code = text.charCodeAt(idx - 1);
  // Avoid splitting a UTF-16 high surrogate (0xD800..0xDBFF) from its low surrogate
  if (code >= 0xd800 && code <= 0xdbff && idx < text.length) {
    idx += 1;
  }
  return [text.slice(0, idx), text.slice(idx)];
}

export interface StreamSmootherEntry {
  taskId: string;
  messageId: string;
  field: 'text' | 'thinking';
  seq: number;
  timestamp: number;
  buffer: string;
}

/**
 * 120Hz Adaptive Stream Smoother.
 * Turns chunky CLI bursts (e.g. 80 chars every 90ms) into fluid ProMotion token flow
 * while auto-accelerating on backlog and flushing instantaneously on turn completion.
 * Zero idle CPU: rAF stops the frame all buffers empty.
 */
export function createStreamSmoother(
  onEmit: (entries: Array<Omit<StreamSmootherEntry, 'buffer'> & { delta: string }>) => void
) {
  const queue = new Map<string, StreamSmootherEntry>();
  let rafId: number | null = null;
  let lastTs = 0;

  const keyOf = (taskId: string, messageId: string, field: 'text' | 'thinking') =>
    `${taskId}\0${messageId}\0${field}`;

  function schedule() {
    if (rafId !== null || typeof window === 'undefined') return;
    lastTs = performance.now();
    rafId = window.requestAnimationFrame(tick);
  }

  function tick(now: number) {
    rafId = null;
    if (queue.size === 0) return;

    const dtMs = Math.min(34, Math.max(4, now - lastTs));
    lastTs = now;
    // Scale release rate by frame time (normalized to 8.33ms = 120Hz frame)
    const frameFactor = dtMs / 8.333;
    const out: Array<Omit<StreamSmootherEntry, 'buffer'> & { delta: string }> = [];

    for (const [k, entry] of queue.entries()) {
      const len = entry.buffer.length;
      if (len === 0) {
        queue.delete(k);
        continue;
      }
      // Adaptive catch-up: release smoothly when small, accelerate cleanly if large burst arrives
      const take =
        len <= 4 || prefersReducedMotion()
          ? len
          : Math.min(len, Math.max(2, Math.ceil(len * 0.24 * frameFactor)));

      const [head, rest] = safeSliceChars(entry.buffer, take);
      entry.buffer = rest;
      out.push({
        taskId: entry.taskId,
        messageId: entry.messageId,
        field: entry.field,
        seq: entry.seq,
        timestamp: entry.timestamp,
        delta: head,
      });
      if (rest.length === 0) {
        queue.delete(k);
      }
    }

    if (out.length > 0) {
      onEmit(out);
    }
    if (queue.size > 0) {
      rafId = window.requestAnimationFrame(tick);
    }
  }

  return {
    push(
      taskId: string,
      messageId: string,
      field: 'text' | 'thinking',
      delta: string,
      seq: number,
      timestamp: number
    ) {
      if (!delta) return;
      const k = keyOf(taskId, messageId, field);
      const existing = queue.get(k);
      if (existing) {
        existing.buffer += delta;
        existing.seq = seq;
        existing.timestamp = timestamp;
      } else {
        queue.set(k, { taskId, messageId, field, seq, timestamp, buffer: delta });
      }
      schedule();
    },

    /** Flush immediately (0ms delay) for a specific task or all tasks. */
    flush(taskId?: string) {
      const out: Array<Omit<StreamSmootherEntry, 'buffer'> & { delta: string }> = [];
      for (const [k, entry] of queue.entries()) {
        if (taskId && entry.taskId !== taskId) continue;
        if (entry.buffer.length > 0) {
          out.push({
            taskId: entry.taskId,
            messageId: entry.messageId,
            field: entry.field,
            seq: entry.seq,
            timestamp: entry.timestamp,
            delta: entry.buffer,
          });
        }
        queue.delete(k);
      }
      if (queue.size === 0 && rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (out.length > 0) {
        onEmit(out);
      }
    },

    clear(taskId?: string) {
      if (!taskId) {
        queue.clear();
      } else {
        for (const [k, entry] of queue.entries()) {
          if (entry.taskId === taskId) queue.delete(k);
        }
      }
      if (queue.size === 0 && rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },

    destroy() {
      this.clear();
    },
  };
}

/**
 * Measure the real WebView rAF cadence briefly (e.g. 24 frames = ~200ms on 120Hz)
 * and immediately stop, so we know whether ProMotion 120Hz is live.
 */
export function probeEffectiveFps(samples = 24): Promise<number> {
  if (typeof window === 'undefined') return Promise.resolve(60);
  return new Promise((resolve) => {
    let count = 0;
    let firstTs = 0;
    const step = (ts: number) => {
      if (count === 0) {
        firstTs = ts;
      }
      count++;
      if (count <= samples) {
        window.requestAnimationFrame(step);
        return;
      }
      const elapsed = ts - firstTs;
      if (elapsed <= 0) {
        resolve(60);
        return;
      }
      const rawFps = (samples / elapsed) * 1000;
      // Snap cleanly to common Apple display rates (60 / 90 / 120 / 144)
      if (rawFps >= 105) resolve(120);
      else if (rawFps >= 80) resolve(90);
      else resolve(60);
    };
    window.requestAnimationFrame(step);
  });
}

/**
 * Smooth native macOS theme crossfade using WebKit View Transitions API when available.
 */
export function withThemeTransition(apply: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => unknown;
  };
  if (!prefersReducedMotion() && typeof doc.startViewTransition === 'function') {
    doc.startViewTransition(() => {
      apply();
    });
  } else {
    apply();
  }
}

/**
 * Svelte Action: GPU-composited sliding spring pill indicator (macOS Segmented Control feel).
 * Automatically tracks whichever child matches `selector` inside the container and
 * moves `.spring-pill-bg` with a 120Hz velocity-preserving spring.
 */
export function slidingPill(
  container: HTMLElement,
  params: { selector: string; dep?: unknown; pillClass?: string }
) {
  const pill = document.createElement('div');
  pill.className = params.pillClass ?? 'spring-pill-bg';
  pill.setAttribute('aria-hidden', 'true');
  pill.style.position = 'absolute';
  pill.style.top = '0';
  pill.style.left = '0';
  pill.style.pointerEvents = 'none';
  pill.style.opacity = '0';
  container.prepend(pill);

  let x = 0;
  let y = 0;
  let w = 0;
  let h = 0;
  let initialized = false;

  const applyTransform = () => {
    pill.style.width = `${w.toFixed(2)}px`;
    pill.style.height = `${h.toFixed(2)}px`;
    pill.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
  };

  const sx = new SpringValue(0, SPRING.SNAPPY, (v) => {
    x = v;
    applyTransform();
  });
  const sy = new SpringValue(0, SPRING.SNAPPY, (v) => {
    y = v;
    applyTransform();
  });
  const sw = new SpringValue(0, SPRING.SNAPPY, (v) => {
    w = v;
    applyTransform();
  });
  const sh = new SpringValue(0, SPRING.SNAPPY, (v) => {
    h = v;
    applyTransform();
  });

  function sync(immediate = false) {
    const active = container.querySelector<HTMLElement>(params.selector);
    if (!active) {
      pill.style.opacity = '0';
      initialized = false;
      return;
    }
    const nx = active.offsetLeft;
    const ny = active.offsetTop;
    const nw = active.offsetWidth;
    const nh = active.offsetHeight;
    if (nw <= 0 || nh <= 0) return;

    const snap = immediate || !initialized;
    initialized = true;
    pill.style.opacity = '1';
    sx.setTarget(nx, { immediate: snap });
    sy.setTarget(ny, { immediate: snap });
    sw.setTarget(nw, { immediate: snap });
    sh.setTarget(nh, { immediate: snap });
  }

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => sync(true));
    ro.observe(container);
  }

  window.requestAnimationFrame(() => sync(true));

  return {
    update(next: { selector: string; dep?: unknown; pillClass?: string }) {
      params = next;
      window.requestAnimationFrame(() => sync(false));
    },
    destroy() {
      ro?.disconnect();
      sx.cancel();
      sy.cancel();
      sw.cancel();
      sh.cancel();
      pill.remove();
    },
  };
}
