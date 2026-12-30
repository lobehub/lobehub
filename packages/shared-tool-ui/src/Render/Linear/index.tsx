'use client';

import type { BuiltinRenderProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { EntityResult } from '../Entities';
import { buildLinearRenderModel, isUuidLike } from './utils';

const LinearRender = memo<BuiltinRenderProps<Record<string, unknown>, unknown, unknown>>(
  ({ apiName, args, content, pluginError }) => {
    const { t } = useTranslation('plugin');
    const model = useMemo(
      () => buildLinearRenderModel({ apiName, args, content, pluginError }),
      [apiName, args, content, pluginError],
    );
    // `LIN-123` tells an issue from another, a bare UUID tells a reader nothing.
    const entities = useMemo(
      () =>
        model.resultEntities.map((entity) =>
          entity.id && isUuidLike(entity.id) ? { ...entity, id: undefined } : entity,
        ),
      [model.resultEntities],
    );

    return (
      <EntityResult
        entities={entities}
        errorText={model.errorText}
        rawJson={model.rawResultJson}
        text={model.resultText}
        empty={
          model.emptyCollectionKey &&
          t('builtins.linear.render.empty', { collection: model.emptyCollectionKey })
        }
      />
    );
  },
);

LinearRender.displayName = 'LinearRender';

export default LinearRender;
