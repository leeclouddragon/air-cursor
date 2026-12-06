// Apple CASpringAnimation Physics & 120Hz ProMotion Motion Kit (0% idle CPU).
import type { TransitionConfig } from 'svelte/transition';

export interface SpringSpec {
  stiffness: number;
  damping: number;
  mass?: number;
  precision?: number;
}

export const SPRING = {
  SNAPPY: { stiffness: 460, damping: 34, mass: 1 } as SpringSpec,
  SMOOTH: { stiffness: 320, damping: 36, mass: 1 } as SpringSpec,
  BOUNCY: { stiffness: 520, damping: 28, mass: 1 } as SpringSpec,
  CRISP: { stiffness: 620, damping: 42, mass: 1 } as SpringSpec,
  ZOOM: { stiffness: 380, damping: 36, mass: 1, precision: 0.0004 } as SpringSpec,
} as const;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}

/** Exact analytical closed-form damped harmonic oscillator x(t) from 0 -> 1. */
export function evaluateSpring(tSec: number, spec: SpringSpec): number {
  if (tSec <= 0) return 0;
  const m = spec.mass ?? 1;
  const w0 = Math.sqrt(spec.stiffness / m);
  const zeta = spec.damping / (2 * Math.sqrt(spec.stiffness * m));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * w0 * tSec);
    return 1 - e * (Math.cos(wd * tSec) + ((zeta * w0) / wd) * Math.sin(wd * tSec));
  }
  if (Math.abs(zeta - 1) < 1e-4) {
    return 1 - Math.exp(-w0 * tSec) * (1 + w0 * tSec);
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  const c2 = r1 / (r1 - r2);
  return 1 - ((1 - c2) * Math.exp(r1 * tSec) + c2 * Math.exp(r2 * tSec));
}

export function createSpringEasing(spec: SpringSpec, durationMs = 300): (t: number) => number {
  const durSec = durationMs / 1000;
  const endVal = evaluateSpring(durSec, spec) || 1;
  return (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : evaluateSpring(t * durSec, spec) / endVal);
}

const easeSnappy = createSpringEasing(SPRING.SNAPPY, 300);
const easeSmooth = createSpringEasing(SPRING.SMOOTH, 320);
const easeCrisp = createSpringEasing(SPRING.CRISP, 220);

export function macosPopover(
  _node: Element,
  p: { origin?: string; y?: number; scale?: number; duration?: number } = {}
): TransitionConfig {
  const r = prefersReducedMotion();
  const y = r ? 0 : (p.y ?? 6);
  const s0 = r ? 1 : (p.scale ?? 0.94);
  return {
    duration: r ? 90 : (p.duration ?? 240),
    easing: r ? (t) => t : easeSnappy,
    css: (t) =>
      `transform-origin:${p.origin ?? 'bottom right'};transform:translate3d(0,${((1 - t) * y).toFixed(2)}px,0) scale(${(s0 + (1 - s0) * t).toFixed(4)});opacity:${clamp01(t * 1.45).toFixed(3)};`,
  };
}

export function macosSheet(
  _node: Element,
  p: { y?: number; scale?: number; duration?: number } = {}
): TransitionConfig {
  const r = prefersReducedMotion();
  const y = r ? 0 : (p.y ?? -12);
  const s0 = r ? 1 : (p.scale ?? 0.94);
  return {
    duration: r ? 100 : (p.duration ?? 260),
    easing: r ? (t) => t : easeSnappy,
    css: (t) =>
      `transform:translate3d(0,${((1 - t) * y).toFixed(2)}px,0) scale(${(s0 + (1 - s0) * t).toFixed(4)});opacity:${clamp01(t * 1.4).toFixed(3)};`,
  };
}

export function macosBackdrop(_node: Element, p: { duration?: number } = {}): TransitionConfig {
  return {
    duration: prefersReducedMotion() ? 80 : (p.duration ?? 200),
    easing: (t) => 1 - (1 - t) ** 3,
    css: (t) => `opacity:${t.toFixed(3)};`,
  };
}

export function macosSlide(
  node: Element,
  p: { duration?: number; y?: number } = {}
): TransitionConfig {
  const r = prefersReducedMotion();
  const st = getComputedStyle(node);
  const h = parseFloat(st.height) || 0;
  const pt = parseFloat(st.paddingTop) || 0;
  const pb = parseFloat(st.paddingBottom) || 0;
  const mt = parseFloat(st.marginTop) || 0;
  const mb = parseFloat(st.marginBottom) || 0;
  const y = r ? 0 : (p.y ?? -4);
  return {
    duration: r ? 90 : (p.duration ?? 240),
    easing: r ? (t) => t : easeSmooth,
    css: (t) => {
      const c = clamp01(t);
      return `overflow:hidden;height:${(c * h).toFixed(2)}px;padding-top:${(c * pt).toFixed(2)}px;padding-bottom:${(c * pb).toFixed(2)}px;margin-top:${(c * mt).toFixed(2)}px;margin-bottom:${(c * mb).toFixed(2)}px;opacity:${clamp01(c * 1.3).toFixed(3)};transform:translate3d(0,${((1 - c) * y).toFixed(2)}px,0);`;
    },
  };
}

export function macosPageSlide(
  _node: Element,
  p: { direction?: 1 | -1; duration?: number; distance?: number } = {}
): TransitionConfig {
  const r = prefersReducedMotion();
  const travel = r ? 0 : (p.distance ?? 10) * (p.direction ?? 1);
  return {
    duration: r ? 80 : (p.duration ?? 180),
    easing: r ? (t) => t : easeCrisp,
    css: (t) => `transform:translate3d(${((1 - t) * travel).toFixed(2)}px,0,0);opacity:${clamp01(t * 1.45).toFixed(3)};`,
  };
}

export function macosPop(
  _node: Element,
  p: { y?: number; scale?: number; duration?: number } = {}
): TransitionConfig {
  const r = prefersReducedMotion();
  const y = r ? 0 : (p.y ?? 6);
  const s0 = r ? 1 : (p.scale ?? 0.88);
  return {
    duration: r ? 90 : (p.duration ?? 220),
    easing: r ? (t) => t : easeSnappy,
    css: (t) =>
      `transform:translate3d(0,${((1 - t) * y).toFixed(2)}px,0) scale(${(s0 + (1 - s0) * t).toFixed(4)});opacity:${clamp01(t * 1.45).toFixed(3)};`,
  };
}

export function macosCanvasReveal(_node: Element, p: { duration?: number } = {}): TransitionConfig {
  const r = prefersReducedMotion();
  return {
    duration: r ? 80 : (p.duration ?? 200),
    easing: r ? (t) => t : easeSmooth,
    css: (t) => {
      const c = clamp01(t);
      return `opacity:${clamp01(c * 1.35).toFixed(3)};transform:translate3d(0,${((1 - c) * (r ? 0 : 4)).toFixed(2)}px,0);`;
    },
  };
}

/** Frame-rate independent continuous spring driver (sub-stepped 2ms RK-semi-implicit, 0% idle CPU). */
export class SpringValue {
  value: number;
  target: number;
  velocity = 0;
  private spec: SpringSpec;
  private onUpdate: (value: number, settled: boolean) => void;
  private raf: number | null = null;
  private lastTs = 0;

  constructor(initial: number, spec: SpringSpec, onUpdate: (value: number, settled: boolean) => void) {
    this.value = initial;
    this.target = initial;
    this.spec = spec;
    this.onUpdate = onUpdate;
  }

  jump(v: number) {
    this.cancel();
    this.value = v;
    this.target = v;
    this.velocity = 0;
    this.onUpdate(v, true);
  }

  setTarget(next: number) {
    this.target = next;
    if (prefersReducedMotion()) return this.jump(next);
    if (this.raf === null && typeof window !== 'undefined') {
      this.lastTs = performance.now();
      this.raf = window.requestAnimationFrame(this.tick);
    }
  }

  step(dtMs: number): boolean {
    const m = this.spec.mass ?? 1;
    const prec = this.spec.precision ?? 0.001;
    let rem = Math.min(dtMs, 64) / 1000;
    while (rem > 0) {
      const dt = Math.min(rem, 0.002);
      const a = (-this.spec.stiffness * (this.value - this.target) - this.spec.damping * this.velocity) / m;
      this.velocity += a * dt;
      this.value += this.velocity * dt;
      rem -= dt;
    }
    if (Math.abs(this.value - this.target) <= prec && Math.abs(this.velocity) <= prec * 10) {
      this.value = this.target;
      this.velocity = 0;
      return true;
    }
    return false;
  }

  private tick = (now: number) => {
    this.raf = null;
    const settled = this.step(Math.max(1, now - this.lastTs));
    this.lastTs = now;
    this.onUpdate(this.value, settled);
    if (!settled) this.raf = window.requestAnimationFrame(this.tick);
  };

  cancel() {
    if (this.raf !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }
}

export function createSpringScroll(getEl: () => HTMLElement | undefined, onPosition: (top: number) => void) {
  let raf: number | null = null;
  let target = 0;
  let cur = 0;
  let vel = 0;
  let last = 0;
  let writing = false;
  let followBottom = false;

  const stop = () => {
    if (raf !== null) window.cancelAnimationFrame(raf);
    raf = null;
    vel = 0;
    followBottom = false;
  };

  const loop = (now: number) => {
    raf = null;
    const el = getEl();
    if (!el) return stop();
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    target = followBottom ? maxTop : Math.min(maxTop, Math.max(0, target));
    const dt = Math.min(32, Math.max(1, now - last)) / 1000;
    last = now;
    vel += (-300 * (cur - target) - 35 * vel) * dt;
    cur += vel * dt;

    if (Math.abs(cur - target) < 0.6 && Math.abs(vel) < 6) {
      cur = target;
      vel = 0;
      writing = true;
      el.scrollTop = cur;
      writing = false;
      onPosition(cur);
      followBottom = false;
      return;
    }
    writing = true;
    el.scrollTop = cur;
    writing = false;
    onPosition(cur);
    raf = window.requestAnimationFrame(loop);
  };

  const start = (next: number, bottom: boolean) => {
    const el = getEl();
    if (!el) return;
    if (prefersReducedMotion()) {
      stop();
      el.scrollTop = next;
      onPosition(el.scrollTop);
      return;
    }
    followBottom = bottom;
    target = next;
    if (raf === null) {
      cur = el.scrollTop;
      vel = 0;
      last = performance.now();
      raf = window.requestAnimationFrame(loop);
    }
  };

  return {
    get isWriting() {
      return writing;
    },
    get isActive() {
      return raf !== null;
    },
    scrollTo: (top: number) => start(top, false),
    chaseBottom: () => {
      const el = getEl();
      if (!el) return;
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (Math.abs(maxTop - el.scrollTop) < 1.5 && raf === null) return;
      start(maxTop, true);
    },
    cancel: stop,
    destroy: stop,
  };
}

/** UTF-16 surrogate-safe string slicer (never splits emoji pairs). */
export function safeSliceChars(str: string, targetCount: number): [string, string] {
  if (targetCount >= str.length) return [str, ''];
  let idx = 0;
  let taken = 0;
  while (idx < str.length && taken < targetCount) {
    const cp = str.codePointAt(idx)!;
    idx += cp > 0xffff ? 2 : 1;
    taken++;
  }
  return [str.slice(0, idx), str.slice(idx)];
}

export interface StreamChunk {
  taskId: string;
  messageId: string;
  field: 'text' | 'thinking';
  delta: string;
  seq: number;
  timestamp: number;
}

export function createStreamSmoother(onEmit: (entries: StreamChunk[]) => void) {
  const queue = new Map<string, StreamChunk>();
  let raf: number | null = null;

  const stop = () => {
    if (raf !== null) window.cancelAnimationFrame(raf);
    raf = null;
  };

  const step = () => {
    raf = null;
    const out: StreamChunk[] = [];
    for (const [key, item] of queue.entries()) {
      const rem = item.delta.length;
      if (rem <= 6 || rem > 1600) {
        out.push(item);
        queue.delete(key);
        continue;
      }
      const take = Math.max(3, Math.ceil(rem * (rem > 240 ? 0.42 : 0.3)));
      const [head, rest] = safeSliceChars(item.delta, take);
      out.push({ ...item, delta: head });
      if (rest) item.delta = rest;
      else queue.delete(key);
    }
    if (out.length) onEmit(out);
    if (queue.size > 0) raf = window.requestAnimationFrame(step);
  };

  return {
    push(taskId: string, messageId: string, field: 'text' | 'thinking', delta: string, seq: number, timestamp: number) {
      if (!delta) return;
      if (prefersReducedMotion()) return onEmit([{ taskId, messageId, field, delta, seq, timestamp }]);
      const key = `${taskId}:${messageId}:${field}`;
      const prev = queue.get(key);
      if (prev) {
        prev.delta += delta;
        prev.seq = seq;
        prev.timestamp = timestamp;
      } else {
        queue.set(key, { taskId, messageId, field, delta, seq, timestamp });
      }
      if (raf === null) raf = window.requestAnimationFrame(step);
    },
    flush(taskId?: string) {
      const out: StreamChunk[] = [];
      for (const [k, v] of queue.entries()) {
        if (!taskId || v.taskId === taskId) {
          out.push(v);
          queue.delete(k);
        }
      }
      if (!queue.size) stop();
      if (out.length) onEmit(out);
    },
    clear(taskId?: string) {
      if (!taskId) queue.clear();
      else for (const [k, v] of queue.entries()) if (v.taskId === taskId) queue.delete(k);
      if (!queue.size) stop();
    },
    destroy: () => {
      queue.clear();
      stop();
    },
  };
}

export function probeEffectiveFps(samples = 18): Promise<number> {
  if (typeof window === 'undefined') return Promise.resolve(60);
  return new Promise((resolve) => {
    const dts: number[] = [];
    let last = 0;
    const frame = (now: number) => {
      if (last > 0) {
        const dt = now - last;
        if (dt > 2 && dt < 50) dts.push(dt);
      }
      last = now;
      if (dts.length >= samples) {
        dts.sort((a, b) => a - b);
        const hz = Math.round(1000 / (dts[Math.floor(dts.length / 2)] || 16.67));
        resolve(hz >= 105 ? 120 : hz >= 80 ? 90 : 60);
        return;
      }
      window.requestAnimationFrame(frame);
    };
    window.requestAnimationFrame(frame);
  });
}

export function withThemeTransition(apply: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (typeof document !== 'undefined' && typeof doc.startViewTransition === 'function' && !prefersReducedMotion()) {
    doc.startViewTransition(apply);
  } else {
    apply();
  }
}
