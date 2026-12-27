import { describe, expect, it } from 'vitest';

import { chartFormat, chartHeight, showLegend, trackerColor } from './chartProps';

describe('chartHeight', () => {
  it('defaults to 240 and keeps an explicit height', () => {
    expect(chartHeight({})).toBe(240);
    expect(chartHeight({ height: 320 })).toBe(320);
  });
});

describe('showLegend', () => {
  it('hides the legend of a single series unless asked', () => {
    expect(showLegend({}, 1)).toBe(false);
    expect(showLegend({}, 2)).toBe(true);
    expect(showLegend({ 'show-legend': true }, 1)).toBe(true);
    expect(showLegend({ 'show-legend': false }, 3)).toBe(false);
  });
});

describe('chartFormat', () => {
  it('hands number formats to the chart so ticks stay compact', () => {
    expect(chartFormat({ 'unit': 'ms', 'value-format': 'compact' })).toEqual({
      format: 'compact',
      unit: 'ms',
    });
    expect(chartFormat({})).toEqual({ format: undefined, unit: undefined });
  });

  it('formats percent itself, since shares may come as 0-1 or 0-100', () => {
    const { format, valueFormatter } = chartFormat({ 'value-format': 'percent' });
    expect(format).toBeUndefined();
    expect(valueFormatter?.(0.25)).toBe('25%');
    expect(valueFormatter?.(25)).toBe('25%');
  });
});

describe('trackerColor', () => {
  const theme = {
    blue: '#00f',
    colorError: 'red-token',
    colorFillSecondary: 'grey-token',
    colorSuccess: 'green-token',
    colorWarning: 'amber-token',
  };

  it('maps status words to semantic tokens', () => {
    expect(['good', 'warn', 'bad', 'neutral'].map((color) => trackerColor(color, theme))).toEqual([
      'green-token',
      'amber-token',
      'red-token',
      'grey-token',
    ]);
  });

  it('still takes palette names and raw colors', () => {
    expect(trackerColor('blue', theme)).toBe('#00f');
    expect(trackerColor('emerald', theme)).toBe('emerald');
  });
});
