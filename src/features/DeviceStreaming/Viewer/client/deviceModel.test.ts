import { describe, expect, it } from 'vitest';

import { bodyThickness, cameraLayout } from './deviceModel';

describe('cameraLayout', () => {
  const lenses = (model: string) => cameraLayout(model).lenses.length;

  it('tells the camera systems of the iPhone lines apart', () => {
    expect(lenses('iPhone 17 Pro')).toBe(3);
    expect(lenses('iPhone 15 Pro Max')).toBe(3);
    expect(lenses('iPhone 17')).toBe(2);
    expect(lenses('iPhone Air')).toBe(1);
    expect(lenses('iPhone 16e')).toBe(1);
    expect(lenses('iPhone SE (3rd generation)')).toBe(1);
    expect(lenses('iPhone 8')).toBe(1);
  });

  it('gives the 17 Pro and later the full-width plateau', () => {
    const width = (model: string) => cameraLayout(model).bump?.width ?? 0;
    expect(width('iPhone 17 Pro')).toBeGreaterThan(width('iPhone 16 Pro') * 1.5);
    expect(width('iPhone 18 Pro Max')).toBe(width('iPhone 17 Pro'));
  });

  it('has a camera for a device it does not know', () => {
    expect(lenses('iPhone 99 Ultra')).toBeGreaterThan(0);
    expect(lenses('iPad mini (A20 Pro)')).toBe(1);
  });
});

describe('bodyThickness', () => {
  it('makes the Air and iPads thinner than other iPhones', () => {
    const phone = bodyThickness({ model: 'iPhone 17' });
    expect(bodyThickness({ model: 'iPhone Air' })).toBeLessThan(phone);
    expect(bodyThickness({ model: 'iPad (A16)' })).toBeLessThan(phone);
  });
});
