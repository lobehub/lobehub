import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  oneLineEllipsis: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '1',

    textOverflow: 'ellipsis',
  },
});

export const oneLineEllipsis = styles.oneLineEllipsis;
