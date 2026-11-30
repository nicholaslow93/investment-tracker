import { describe, expect, it } from 'vitest';
import { FxTable } from '../src/index.js';
import { d, fxRate } from './fixtures.js';

describe('FxTable', () => {
  const fx = new FxTable([
    fxRate('2026-01-01', 'USD', '1.30'),
    fxRate('2026-01-10', 'USD', '1.35'),
    fxRate('2026-01-01', 'SGD', '5.80', 'HKD'),
  ]);

  it('uses the latest rate on or before the date, with its date and source', () => {
    const q = fx.quote('USD', 'SGD', '2026-01-09');
    expect(q.rate.toString()).toBe('1.3');
    expect(q.date).toBe('2026-01-01');
    expect(q.source).toBe('test FX');
    expect(fx.quote('USD', 'SGD', '2026-01-10').rate.toString()).toBe('1.35');
  });

  it('inverts a pair stored the other way round', () => {
    expect(fx.convert(d(130), 'SGD', 'USD', '2026-01-05').toString()).toBe('100');
    expect(fx.convert(d(58), 'HKD', 'SGD', '2026-01-05').toString()).toBe('10');
  });

  it('crosses through SGD', () => {
    // 1 USD = 1.30 SGD = 7.54 HKD
    expect(fx.quote('USD', 'HKD', '2026-01-05').rate.toString()).toBe('7.54');
  });

  it('throws rather than guessing when a rate is missing', () => {
    expect(() => fx.quote('USD', 'SGD', '2025-12-31')).toThrow(/No FX rate USD→SGD/);
    expect(() => fx.quote('SEK', 'SGD', '2026-01-05')).toThrow(/No FX rate SEK→SGD/);
  });
});
