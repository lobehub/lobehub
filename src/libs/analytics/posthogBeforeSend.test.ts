import { describe, expect, it } from 'vitest';

import { dropTextlessAutocaptureClick } from './posthogBeforeSend';

type Event = Parameters<typeof dropTextlessAutocaptureClick>[0];

const event = (name: string, properties: Record<string, any>) =>
  ({ event: name, properties, uuid: 'u' }) as unknown as Event;

describe('dropTextlessAutocaptureClick', () => {
  it('drops a click whose `$elements` carry no text', () => {
    const e = event('$autocapture', {
      $el_text: '',
      $elements: [{ $el_text: '', tag_name: 'svg' }, { tag_name: 'button' }],
      $elements_chain: 'svg:nth-child="1"nth-of-type="1";button:nth-child="2"nth-of-type="1"',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(e)).toBeNull();
  });

  it('drops a textless click sent with only `$elements_chain`', () => {
    const e = event('$autocapture', {
      $elements_chain: 'button.icon:attr__aria-label="Close"nth-child="1"nth-of-type="1"',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(e)).toBeNull();
  });

  it('does not read a `text=` inside another attribute value as element text', () => {
    const e = event('$autocapture', {
      $elements_chain: 'div:attr__data-x="a\\"text=\\"b"attr__text="x"nth-child="1"nth-of-type="1"',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(e)).toBeNull();
  });

  it('treats an empty or whitespace-only chain text as no text', () => {
    const empty = event('$autocapture', {
      $elements_chain: 'button:nth-child="1"nth-of-type="1"text=""',
      $event_type: 'click',
    });
    const blank = event('$autocapture', {
      $elements_chain: 'button:nth-child="1"nth-of-type="1"text="  "',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(empty)).toBeNull();
    expect(dropTextlessAutocaptureClick(blank)).toBeNull();
  });

  it('keeps a click whose chain text starts with an escaped quote', () => {
    const e = event('$autocapture', {
      $elements_chain: 'button:nth-child="1"nth-of-type="1"text=" \\"Save\\""',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(e)).toBe(e);
  });

  it('keeps a click when any ancestor in `$elements` has text', () => {
    const e = event('$autocapture', {
      $elements: [{ tag_name: 'svg' }, { $el_text: 'Save', tag_name: 'button' }],
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(e)).toBe(e);
  });

  it('keeps a click when `$elements_chain` has a text attribute', () => {
    const first = event('$autocapture', {
      $elements_chain: 'span:nth-child="1"nth-of-type="1"text="Save"',
      $event_type: 'click',
    });
    const ancestor = event('$autocapture', {
      $elements_chain: 'svg:nth-child="1"nth-of-type="1";a:href="/x"nth-child="1"text="Docs"',
      $event_type: 'click',
    });

    expect(dropTextlessAutocaptureClick(first)).toBe(first);
    expect(dropTextlessAutocaptureClick(ancestor)).toBe(ancestor);
  });

  it('keeps non-click autocapture, rage clicks, heatmaps and custom events', () => {
    const textless = { $elements_chain: 'svg:nth-child="1"nth-of-type="1"' };
    const events = [
      event('$autocapture', { ...textless, $event_type: 'submit' }),
      event('$autocapture', { ...textless, $event_type: 'change' }),
      event('$rageclick', { ...textless, $event_type: 'click' }),
      event('$heatmap', {}),
      event('chat_sent', { $event_type: 'click' }),
    ];

    for (const e of events) expect(dropTextlessAutocaptureClick(e)).toBe(e);
  });

  it('passes a null event through', () => {
    expect(dropTextlessAutocaptureClick(null as unknown as Event)).toBeNull();
  });
});
