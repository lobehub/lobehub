import { describe, expect, it } from 'vitest';

import { cameraLayout, deviceForm } from './deviceModel';

const layout = (model: string, width = 438) => cameraLayout({ model, width });

describe('cameraLayout', () => {
  const lenses = (model: string) => layout(model).lenses.length;

  it('tells the camera systems of the iPhone lines apart', () => {
    expect(lenses('iPhone 17 Pro')).toBe(3);
    expect(lenses('iPhone 15 Pro Max')).toBe(3);
    expect(lenses('iPhone 17')).toBe(2);
    expect(lenses('iPhone Air')).toBe(1);
    expect(lenses('iPhone 16e')).toBe(1);
    expect(lenses('iPhone SE (3rd generation)')).toBe(1);
    expect(lenses('iPhone 8')).toBe(1);
  });

  it('sets the lenses of the 13 to 15 diagonally and those of the 16 on in a column', () => {
    const [first, second] = layout('iPhone 14').lenses;
    expect(second.x).toBeGreaterThan(first.x);
    const [top, bottom] = layout('iPhone 16').lenses;
    expect(bottom.x).toBe(top.x);
  });

  it('stretches the plateau with the body and keeps the flash at its right end', () => {
    const small = layout('iPhone 17 Pro', 438);
    const large = layout('iPhone 17 Pro Max', 476);
    expect(large.bump!.width - small.bump!.width).toBeCloseTo(38);
    expect(large.flash!.x - small.flash!.x).toBeCloseTo(38);
    expect(large.lenses).toEqual(small.lenses);
  });

  it("lays a foldable's two lenses side by side, away from its hinge", () => {
    const { flash, lenses: pair } = layout('iPhone Duo', 492);
    expect(pair[1].y).toBe(pair[0].y);
    expect(pair[1].x).toBeLessThan(492 / 2);
    expect(flash!.x).toBeGreaterThan(pair[1].x);
  });

  it('has a camera for a device it does not know', () => {
    expect(lenses('iPhone 99 Ultra')).toBeGreaterThan(0);
    expect(lenses('iPad mini (A20 Pro)')).toBe(1);
  });
});

describe('deviceForm', () => {
  it('makes the Air and iPads thinner than other iPhones', () => {
    const phone = deviceForm({ model: 'iPhone 17' }).thickness;
    expect(deviceForm({ model: 'iPhone Air' }).thickness).toBeLessThan(phone);
    expect(deviceForm({ model: 'iPad (A16)' }).thickness).toBeLessThan(phone);
  });

  it('insets a glass panel in aluminum from the 17 Pro on only', () => {
    expect(deviceForm({ model: 'iPhone 18 Pro Max' }).backPanel).toBeDefined();
    expect(deviceForm({ model: 'iPhone 16 Pro' }).backPanel).toBeUndefined();
    expect(deviceForm({ model: 'iPhone 17' }).backPanel).toBeUndefined();
  });
});
