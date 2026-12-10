import type { CanvasChildItem } from '../props';

const STEP_STATUS: Record<string, 'finish' | 'process'> = { current: 'process', done: 'finish' };

export const timelineItems = (items: Record<string, any>[]) =>
  items.map((item) => ({
    description: item.description,
    status: STEP_STATUS[item.status] ?? ('wait' as const),
    time: item.time,
    title: item.title,
  }));

export const galleryImages = (items: CanvasChildItem[]) =>
  items
    .filter((item) => item.tag === 'lobe-image' && item.attrs.src)
    .map((item) => ({ caption: item.attrs.caption, url: item.attrs.src }));

const isOn = (attrs: Record<string, string>, name: string) =>
  name in attrs && attrs[name] !== 'false';

export const listItems = (items: CanvasChildItem[]) =>
  items
    .filter((item) => item.tag === 'lobe-list-item')
    .map((item, index) => {
      const { attrs } = item;
      const hasLabel = attrs.label !== undefined;
      return {
        description: attrs.description,
        detail: hasLabel && item.label ? item.nodes : undefined,
        disabled: isOn(attrs, 'disabled'),
        icon: attrs.icon,
        key: String(index),
        label: hasLabel ? attrs.label : item.label,
        marker: attrs.marker,
        value: attrs.value,
      };
    });

const TRENDS = new Set(['up', 'down', 'flat']);
const SIGNED = /^[+\-−]/;

export const statGroupItems = (items: Record<string, any>[]) =>
  items.map((item) => {
    const direction = TRENDS.has(item.trend) ? (item.trend as 'up' | 'down' | 'flat') : undefined;
    const delta = typeof item.delta === 'string' ? item.delta.trim() : item.delta;
    const asChange = direction !== undefined || (typeof delta === 'string' && SIGNED.test(delta));
    return {
      delta: asChange ? delta : undefined,
      direction,
      hint: asChange ? undefined : delta,
      label: item.label,
      value: item.value,
    };
  });

export const stepItems = (items: Record<string, any>[]) =>
  items.map((item) => ({ ...item, status: item.status ?? ('wait' as const) }));
