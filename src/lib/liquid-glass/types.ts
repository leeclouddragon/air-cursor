// Shared types and helpers for Svelte 5 Liquid Glass components.
// Adapted from https://github.com/bilalgursen/liquid-glass (MIT).

import { getGlassEngine } from './engine';

export type GlassMaterial = 'clear' | 'tinted';
export type GlassDroplet = 'none' | 'apart' | 'merged';

export type GlassOptics = {
  tintColor?: string;
  borderColor?: string;
  borderAlpha?: number;
  borderWidth?: number;
  outlineColor?: string;
  outlineAlpha?: number;
  outlineWidth?: number;
  frostMix?: number;
  frostEdge?: number;
  saturation?: number;
  clearBlur?: number;
  clearBlurEdge?: number;
  refraction?: number;
  bendMode?: 'edge' | 'radial' | 'bezel';
  bendDepth?: number;
  bendCurve?: number;
  dispersion?: number;
  magnify?: number;
  zoom?: number;
  rimShine?: number;
  light?: number;
  rim?: number;
  rimWidth?: number;
  bevel?: number;
  fresnel?: number;
  inner?: number;
  reflection?: number;
  caustic?: number;
  mirror?: number;
  cursorLight?: boolean;
  shadow?: number;
  shadowSoftness?: number;
  shadowOffset?: number;
  shadowFlush?: boolean;
  dark?: {
    tint?: number;
    tintColor?: string;
    borderColor?: string;
    borderAlpha?: number;
    outlineColor?: string;
    outlineAlpha?: number;
  };
};

export const CARD_OPTICS: GlassOptics = {
  bendMode: 'radial',
  borderColor: '#000000',
  borderAlpha: 0,
  borderWidth: 0.95,
  outlineColor: '#000000',
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  light: 0,
  cursorLight: false,
  shadow: 0,
};

export const CARD_DARK_DEFAULTS = {
  tintColor: '#1f1f23',
  tint: 0.74,
  borderColor: '#ffffff',
  borderAlpha: 0.13,
  outlineColor: '#000000',
  outlineAlpha: 0.28,
};

const SETTLE = { after: 120, apart: 50 };
let settleFrom = 0;
let movedAt = 0;

export function markGlassMoved(now: number) {
  movedAt = now;
}

export function whenSettled(hold: (timer: number) => void, take: () => void) {
  const settle = () => {
    const wait = Math.max(settleFrom, movedAt + SETTLE.after) - performance.now();
    if (wait > 0) return hold(window.setTimeout(settle, wait));
    settleFrom = performance.now() + SETTLE.apart;
    hold(0);
    take();
  };
  hold(window.setTimeout(settle, SETTLE.after));
}

const lightOf = new WeakMap<Element, () => void>();
export const registerLight = (host: Element, fn: () => void) => lightOf.set(host, fn);
export const unregisterLight = (host: Element) => lightOf.delete(host);
export const lightGlass = (host: Element) => lightOf.get(host)?.();

const followed = new WeakSet<Element>();
export function followGlass(root: Element) {
  const engine = getGlassEngine();
  if (!engine || followed.has(root)) return;
  followed.add(root);
  const placed = new Map<Element, string>();
  let still = 0;
  engine.drive((dt) => {
    let moved = false;
    const hosts = root.querySelectorAll('[data-glass-host]');
    for (const el of root.matches('[data-glass-host]') ? [root, ...hosts] : hosts) {
      const box = el.getBoundingClientRect();
      const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`;
      if (at === placed.get(el)) continue;
      placed.set(el, at);
      el.dispatchEvent(new Event('glass-measure'));
      moved = true;
    }
    still = moved ? 0 : still + dt;
    if (still < 0.25 && root.isConnected) return true;
    followed.delete(root);
    return false;
  });
}
