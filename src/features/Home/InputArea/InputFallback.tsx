import { ActionIcon, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowUpIcon, PlusIcon, RotateCwIcon } from 'lucide-react';
import {
  type ChangeEventHandler,
  type CompositionEventHandler,
  memo,
  useLayoutEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';

import { closeHomeDraft, watchHomeDraft } from '@/spa/homeDraft';
import { densityTokens } from '@/styles/density.stylex';

import { HOME_INPUT_BOTTOM_PADDING, HOME_INPUT_METRICS } from './constants';
import DeviceSelectSkeleton from './DeviceSelectSkeleton';

const { compact, loose } = HOME_INPUT_METRICS;

const COMPACT = ':is(html[data-density="compact"] *)';

// The metrics live in ./constants, which StyleX cannot read at build time, so
// they arrive as dynamic values; density still switches them in CSS.
const styles = stylex.create({
  actionBar: (looseHeight: string, compactHeight: string) => ({
    flex: 'none',

    boxSizing: 'border-box',
    width: '100%',
    height: { default: looseHeight, [COMPACT]: compactHeight },
    paddingBlock: '4px',
    paddingInline: '8px',
  }),
  frame: (
    looseHeight: string,
    compactHeight: string,
    looseRadius: string,
    compactRadius: string,
  ) => ({
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',

    boxSizing: 'border-box',
    width: '100%',
    height: { default: looseHeight, [COMPACT]: compactHeight },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFill,
    borderRadius: { default: looseRadius, [COMPACT]: compactRadius },

    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: '0 12px 32px rgb(0 0 0 / 4%)',
  }),
  root: (looseHeight: string, compactHeight: string, paddingBlockEnd: string) => ({
    boxSizing: 'border-box',
    width: '100%',
    height: { default: looseHeight, [COMPACT]: compactHeight },
    paddingBlockEnd,
  }),
  textarea: {
    resize: 'none',

    display: 'block',
    flex: '1',

    boxSizing: 'border-box',
    width: '100%',
    minHeight: 0,
    paddingBlockStart: '8px',
    paddingBlockEnd: 0,
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',

    fontFamily: 'inherit',
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.4,
    color: {
      'default': cssVar.colorText,
      '::placeholder': cssVar.colorTextPlaceholder,
    },

    backgroundColor: 'transparent',
    backgroundImage: 'none',
    outline: '0',
  },
});

const px = (value: number) => `${value}px`;

interface InputFallbackProps {
  isAgentConfigLoading: boolean;
  loading: boolean;
  onCompositionEnd: CompositionEventHandler<HTMLTextAreaElement>;
  onCompositionStart: CompositionEventHandler<HTMLTextAreaElement>;
  onRetry?: () => void;
  onValueChange: (value: string) => void;
  placeholder?: string;
  value: string;
}

const InputFallback = memo<InputFallbackProps>(
  ({
    isAgentConfigLoading,
    loading,
    onCompositionEnd,
    onCompositionStart,
    onRetry,
    onValueChange,
    placeholder,
    value,
  }) => {
    const { t } = useTranslation('common');
    const textarea = useRef<HTMLTextAreaElement>(null);
    // A failed editor import must not leave the entire application inert.
    // The existing plain-text composer can take over after the same checks.
    useLayoutEffect(() => {
      if (!onRetry) return;
      return watchHomeDraft((input) => {
        const target = textarea.current;
        if (!target?.isConnected) return;
        const focused = document.activeElement === input;
        const { value, selectionStart, selectionEnd, selectionDirection } = input;
        // Set the live value before restoring the selection. React will
        // reconcile the controlled textarea with the same value.
        target.value = value;
        onValueChange(value);
        closeHomeDraft();
        if (focused) {
          target.focus({ preventScroll: true });
          target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
        }
      })?.detach;
    }, [onRetry, onValueChange]);
    const handleChange: ChangeEventHandler<HTMLTextAreaElement> = (event) => {
      onValueChange(event.currentTarget.value);
    };

    return (
      <div
        aria-busy={!onRetry}
        data-testid="home-input-fallback"
        {...stylex.props(
          styles.root(
            px(loose.reservedHeight),
            px(compact.reservedHeight),
            px(HOME_INPUT_BOTTOM_PADDING),
          ),
        )}
      >
        <div
          {...stylex.props(
            styles.frame(
              px(loose.frameHeight),
              px(compact.frameHeight),
              px(loose.radius),
              px(compact.radius),
            ),
          )}
        >
          <textarea
            autoFocus
            data-home-draft
            data-private
            aria-label={placeholder}
            placeholder={placeholder}
            ref={textarea}
            value={value}
            onChange={handleChange}
            onCompositionEnd={onCompositionEnd}
            onCompositionStart={onCompositionStart}
            {...stylex.props(styles.textarea)}
          />
          <Flexbox
            horizontal
            align="center"
            aria-hidden={!onRetry}
            justify="space-between"
            {...stylex.props(
              styles.actionBar(px(loose.actionBarHeight), px(compact.actionBarHeight)),
            )}
          >
            <Flexbox horizontal align="center" gap={4}>
              <ActionIcon disabled icon={PlusIcon} size={'small'} title={t('loading')} />
              <DeviceSelectSkeleton />
            </Flexbox>
            {onRetry ? (
              <ActionIcon
                aria-label={t('retry')}
                icon={RotateCwIcon}
                title={t('retry')}
                onClick={onRetry}
              />
            ) : (
              <ActionIcon
                disabled
                icon={ArrowUpIcon}
                loading={loading || isAgentConfigLoading}
                size={'small'}
                title={t('send')}
              />
            )}
          </Flexbox>
        </div>
      </div>
    );
  },
);

InputFallback.displayName = 'InputFallback';

export default InputFallback;
