import { createStaticStyles } from '@lobehub/ui';

export const styles = createStaticStyles(({ css, cssVar }) => ({
  innerContainerDark: css`
    position: relative;

    overflow: hidden;

    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadius};

    background: ${cssVar.colorBgContainer};

    @media (max-width: 575px) {
      border: none;
      border-radius: 0;
    }
  `,

  innerContainerLight: css`
    position: relative;

    overflow: hidden;

    border: 1px solid ${cssVar.colorBorder};
    border-radius: ${cssVar.borderRadius};

    background: ${cssVar.colorBgContainer};

    @media (max-width: 575px) {
      border: none;
      border-radius: 0;
    }
  `,

  /* The frame around the card is for a desktop window; a phone shows the card edge to edge. */
  outerContainer: css`
    position: relative;
    padding: 8px;

    @media (max-width: 575px) {
      padding: 0;
    }
  `,
}));
