import { Github } from '@lobehub/icons';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import {
  safeScmUrl,
  type ScmEventAttributes,
  scmEventTitle,
} from '@/features/Conversation/Markdown/plugins/ScmEvent/parseScmEvent';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  link: {
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    color: { 'default': 'inherit', ':hover': cssVar.colorTextSecondary },
  },
  mark: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    // The user avatar's size, so an event source sits in the same slot.
    inlineSize: `calc(${densityTokens['--lobe-density-header-avatar-size']} - 4px)`,
    blockSize: `calc(${densityTokens['--lobe-density-header-avatar-size']} - 4px)`,
    borderRadius: '6px',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  mono: { fontFamily: cssVar.fontFamilyCode, fontSize: '12px', lineHeight: '16px' },
  title: { lineHeight: '20px', whiteSpace: 'nowrap' },
});

/** GitHub mark standing in for the avatar of a wake-up message. */
export const ScmEventAvatar = memo(() => (
  <span {...stylex.props(styles.mark)}>
    <Github size={ICON_SIZE.sm} />
  </span>
));

ScmEventAvatar.displayName = 'ScmEventAvatar';

/**
 * The pull request as the sender name of a wake-up message: `owner/repo #n`
 * linking to it, with the branch and commit it is about on a second line —
 * beside the GitHub mark in the avatar slot.
 */
export const ScmEventSenderTitle = memo<{ source: ScmEventAttributes }>(({ source }) => {
  const title = scmEventTitle(source);
  const subtitle = [source.branch, source.sha].filter(Boolean).join(' @ ');
  // The url is a tag attribute, so it skips the parser's guard.
  const url = safeScmUrl(source.url);

  return (
    <Flexbox align={'flex-end'} style={{ minWidth: 0 }}>
      <Text className={stylex.props(styles.title).className} weight={500}>
        {url ? (
          <a {...stylex.props(styles.link)} href={url} rel="noreferrer" target="_blank">
            {title}
          </a>
        ) : (
          title
        )}
      </Text>
      {subtitle ? (
        <Text ellipsis className={stylex.props(styles.mono).className} type={'secondary'}>
          {subtitle}
        </Text>
      ) : null}
    </Flexbox>
  );
});

ScmEventSenderTitle.displayName = 'ScmEventSenderTitle';
