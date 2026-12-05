import { Alert, Empty } from '@lobehub/ui';
import { Section } from '@lobehub/ui/dashboard';
import { Globe, Quote } from 'lucide-react';

import type { CanvasView, CanvasViewContext } from '../element';
import { canvasIcon } from './icon';
import { asArray, FlowSlot, Slot } from './shared';

const actionOf = (context: CanvasViewContext) =>
  context.props['action-label']
    ? { label: context.props['action-label'], onClick: () => context.change('action') }
    : undefined;

const SAFE_URL = /^(https?:|mailto:)/i;

const safeHref = (value: unknown) =>
  typeof value === 'string' && SAFE_URL.test(value.trim()) ? value.trim() : undefined;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export const contentViews: Record<string, CanvasView> = {
  'lobe-callout': (context) => {
    const Icon = canvasIcon(context.props.icon);
    return (
      <Alert
        action={actionOf(context)}
        description={<Slot slot={context.slot} />}
        icon={Icon}
        title={context.props.title}
        type={context.props.type ?? 'info'}
        variant={context.props.type ? 'a2ui' : 'a2ui-callout'}
      />
    );
  },
  'lobe-empty': (context) => (
    <Empty
      action={actionOf(context)}
      description={context.props.description}
      icon={canvasIcon(context.props.icon)}
      title={context.props.title}
      variant={'a2ui'}
    />
  ),
  'lobe-kbd': ({ props }) => (
    <span data-lobe-canvas-kbd="">
      <span data-lobe-canvas-kbd-keys="">
        {asArray(props.keys).map((key, index) => (
          <kbd key={index}>{String(key)}</kbd>
        ))}
      </span>
      {props.label && <span data-lobe-canvas-muted="">{props.label}</span>}
    </span>
  ),
  'lobe-link-card': ({ props }) => {
    const href = safeHref(props.href);
    if (!href) return null;
    return (
      <a data-lobe-canvas-link-card="" href={href} rel={'noopener noreferrer'} target={'_blank'}>
        <span data-lobe-canvas-link-card-text="">
          <span data-lobe-canvas-link-card-domain="">
            <Globe aria-hidden size={13} />
            {props.domain ?? hostOf(href)}
          </span>
          <span data-lobe-canvas-link-card-title="">{props.title}</span>
          {props.description && (
            <span data-lobe-canvas-link-card-description="">{props.description}</span>
          )}
        </span>
        {props['image-src'] && <img alt="" src={props['image-src']} />}
      </a>
    );
  },
  'lobe-quote': ({ props, text }) => (
    <figure data-lobe-canvas-quote="">
      <Quote aria-hidden data-lobe-canvas-quote-mark="" size={32} />
      <blockquote>{text.trim()}</blockquote>
      {props.author && (
        <figcaption data-lobe-canvas-muted="">
          <span data-lobe-canvas-quote-author="">{props.author}</span>
          {props.role && <span>, {props.role}</span>}
        </figcaption>
      )}
    </figure>
  ),
  'lobe-section': (context) => {
    const Icon = canvasIcon(context.props.icon);
    return (
      <Section
        desc={context.props.description}
        eyebrow={context.props.eyebrow}
        icon={Icon ? <Icon size={16} /> : undefined}
        title={context.props.title}
        variant={'a2ui'}
      >
        <FlowSlot slot={context.slot} />
      </Section>
    );
  },
};
