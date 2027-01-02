import { Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Component, createRef, type ReactNode } from 'react';

import { VLIST_CLASS_NAME } from '../../../ChatList/constants';
import { animateFoldGhosts } from './processFoldGhost';

const styles = stylex.create({
  container: { width: { 'default': null, ':has(.tool-blocks)': '100%' } },
});

interface Props {
  children: ReactNode;
  folded: boolean;
  latest?: boolean;
}

interface Snapshot {
  bottom: number;
  children: Map<Element, DOMRect>;
  list: HTMLElement;
  row: HTMLElement;
  scrollTop: number;
  viewport: DOMRect;
}

// React's pre-mutation snapshot is the last point where the streamed process
// still has its real height. Never observe or measure individual stream chunks.
export class ProcessFoldTransition extends Component<Props, unknown, Snapshot | null> {
  private group = createRef<HTMLDivElement>();
  private animations = new Set<Animation>();
  private clearGhosts?: () => void;
  private stopObserving?: () => void;

  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    if (previous.folded || !this.props.folded || !this.props.latest) return null;

    const group = this.group.current;
    const row = group?.closest<HTMLElement>('[data-conversation-row]');
    const list = row?.closest<HTMLElement>(`.${VLIST_CLASS_NAME}`);
    if (!group || !row || !list) return null;

    const { top, bottom } = group.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (top >= viewport.bottom || bottom <= viewport.top) return null;

    const children = new Map<Element, DOMRect>();
    if (
      typeof row.animate === 'function' &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      for (const child of group.children) children.set(child, child.getBoundingClientRect());
    }
    return { bottom, children, list, row, scrollTop: list.scrollTop, viewport };
  }

  componentDidUpdate(previous: Props, _: unknown, snapshot?: Snapshot | null) {
    if (previous.folded !== this.props.folded) this.stopTransition();
    const group = this.group.current;
    if (!snapshot || !group) return;

    const { bottom, children, list, row, scrollTop } = snapshot;
    const removed = bottom - group.getBoundingClientRect().bottom;
    if (removed <= 0) return;

    // Consume the offscreen distance in one commit. Only the remaining
    // on-screen displacement should animate, even after thousands of steps.
    const floor = Number(list.dataset.pinnedOffset ?? 0);
    list.scrollTop = Math.min(scrollTop, Math.max(floor, list.scrollTop - removed));

    if (!children.size) return;
    const timing = { duration: 360, easing: 'cubic-bezier(0.32, 0, 0.2, 1)' };
    const animate = (node: Element, frames: Keyframe[]) => {
      const animation = node.animate(frames, timing);
      this.animations.add(animation);
      animation.onfinish = animation.oncancel = () => this.animations.delete(animation);
    };
    const settle = () => {
      const delta = bottom - group.getBoundingClientRect().bottom;
      if (Math.abs(delta) <= 1 || Math.abs(delta) >= list.clientHeight) return;
      this.stopObserving?.();
      animate(row, [{ translate: `0 ${delta}px` }, { translate: '0 0' }]);
    };
    settle();
    // A full-screen answer may already be aligned. The run status tray
    // closes in a later ResizeObserver delivery, changing the bottom inset.
    if (!this.animations.size && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(settle);
      observer.observe(list);
      const timer = setTimeout(() => this.stopObserving?.(), timing.duration);
      this.stopObserving = () => {
        observer.disconnect();
        clearTimeout(timer);
        this.stopObserving = undefined;
      };
    }

    // The scroll correction can expose earlier messages and the avatar under
    // the outgoing tools. Wait until the ghost has cleared their space.
    const reveal = (node: Element) =>
      animate(node, [
        { opacity: 0, translate: '0 8px' },
        { offset: 0.55, opacity: 0, translate: '0 8px' },
        { opacity: 1, translate: '0 0' },
      ]);
    if (list.scrollTop < scrollTop) {
      const header = row.querySelector('.message-header');
      if (header && header.getBoundingClientRect().bottom > snapshot.viewport.top) reveal(header);
      for (const previousRow of list.querySelectorAll('[data-conversation-row]')) {
        if (previousRow === row) break;
        const { bottom } = previousRow.getBoundingClientRect();
        if (
          bottom > snapshot.viewport.top &&
          bottom <= snapshot.viewport.top + scrollTop - list.scrollTop
        )
          reveal(previousRow);
      }
    }
    // A reply above a steer can start outside the now-shorter message body.
    // Let it travel across that boundary without unclipping the scrollport.
    const groupTop = group.getBoundingClientRect().top;
    const crossesTop = Array.from(group.children).some((child) => {
      const old = children.get(child);
      return old && old.bottom > snapshot.viewport.top && old.top < groupTop - 1;
    });
    if (crossesTop) {
      for (
        let parent = group.parentElement;
        parent && parent !== row;
        parent = parent.parentElement
      ) {
        if (getComputedStyle(parent).overflowY === 'hidden') {
          animate(parent, [{ overflow: 'visible' }, { overflow: 'visible' }]);
        }
      }
    }
    this.clearGhosts = animateFoldGhosts(row, children, snapshot.viewport, timing);
    for (const child of group.children) {
      const old = children.get(child);
      if (old && old.bottom > snapshot.viewport.top) {
        const shift = old.top - child.getBoundingClientRect().top;
        if (Math.abs(shift) > 1 && Math.abs(shift) < list.clientHeight)
          animate(child, [{ translate: `0 ${shift}px` }, { translate: '0 0' }]);
        continue;
      }
      reveal(child);
    }
  }

  componentWillUnmount() {
    this.stopTransition();
  }

  private stopTransition() {
    this.stopObserving?.();
    this.clearGhosts?.();
    this.clearGhosts = undefined;
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
  }

  render() {
    return (
      <Flexbox {...stylex.props(styles.container)} gap={4} ref={this.group}>
        {this.props.children}
      </Flexbox>
    );
  }
}
