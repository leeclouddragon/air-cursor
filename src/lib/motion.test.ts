import { describe, expect, test } from 'bun:test';
import {
  SPRING,
  SpringValue,
  createSpringEasing,
  evaluateSpring,
  safeSliceChars,
} from './motion';

describe('Apple Spring Physics Engine (motion.ts)', () => {
  test('analytical spring evaluates accurately from 0 to 1', () => {
    expect(evaluateSpring(0, SPRING.SNAPPY)).toBe(0);
    expect(evaluateSpring(0, SPRING.SMOOTH)).toBe(0);

    // Snappy underdamped spring reaches near target quickly with slight organic settle
    const mid = evaluateSpring(0.16, SPRING.SNAPPY);
    expect(mid).toBeGreaterThan(0.8);
    expect(mid).toBeLessThan(1.05);

    const end = evaluateSpring(0.8, SPRING.SNAPPY);
    expect(Math.abs(end - 1)).toBeLessThan(0.005);

    // Critically damped smooth spring never overshoots 1
    for (let t = 0; t <= 1.0; t += 0.05) {
      expect(evaluateSpring(t, SPRING.SMOOTH)).toBeLessThanOrEqual(1.0001);
    }
  });

  test('normalized spring easing pins endpoints f(0)=0 and f(1)=1', () => {
    const ease = createSpringEasing(SPRING.SNAPPY, 300);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeGreaterThan(0.75);
  });

  test('SpringValue integrates consistently across 60Hz and 120Hz frame steps', () => {
    const s60 = new SpringValue(0, SPRING.SMOOTH, () => {});
    const s120 = new SpringValue(0, SPRING.SMOOTH, () => {});
    s60.target = 100;
    s120.target = 100;

    // Simulate 166.67ms: 10 frames at 60Hz vs 20 frames at 120Hz
    for (let i = 0; i < 10; i++) s60.step(16.6667);
    for (let i = 0; i < 20; i++) s120.step(8.3333);

    expect(Math.abs(s60.value - s120.value)).toBeLessThan(0.25);

    // Run until settled
    let settled = false;
    for (let i = 0; i < 120; i++) {
      settled = s120.step(8.3333);
      if (settled) break;
    }
    expect(settled).toBe(true);
    expect(s120.value).toBe(100);
    expect(s120.velocity).toBe(0);
  });

  test('safeSliceChars never splits UTF-16 emoji surrogate pairs', () => {
    const str = 'Hi🚀✨ok';
    // 'Hi' is 2 code units, '🚀' is 2 code units (indices 2..4)
    const [head, rest] = safeSliceChars(str, 3);
    expect(head).toBe('Hi🚀');
    expect(rest).toBe('✨ok');
  });
});
