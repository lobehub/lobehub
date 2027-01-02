'use client';

import { Input, Spin } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useMemo, useState } from 'react';

import { devDockPanelStyles } from '@/features/DevDock/panelStyles';
import type { LocalDatabaseEntry } from '@/libs/localDatabase';

import { inspectorStyles as styles } from '../inspectorStyles';
import {
  filterLocalDatabaseFields,
  formatLocalDatabaseFieldValue,
  getLocalDatabaseFields,
  parseReplicaStorageKey,
} from './model';

const MAX_VALUE_CHARS = 20_000;

interface RecordDetailsProps {
  entry: LocalDatabaseEntry | null;
  isLoading: boolean;
  selectedKey: string | null;
}

const clip = (text: string): string =>
  text.length > MAX_VALUE_CHARS
    ? `${text.slice(0, MAX_VALUE_CHARS)}\n… ${text.length - MAX_VALUE_CHARS} more characters`
    : text;

const RecordDetails = ({ entry, isLoading, selectedKey }: RecordDetailsProps) => {
  const [search, setSearch] = useState('');
  // A single persisted value can be several MB; serialize it once per record, not per keystroke.
  const fields = useMemo(
    () =>
      entry
        ? getLocalDatabaseFields(entry, parseReplicaStorageKey(entry.key)).map((field) => ({
            ...field,
            text: clip(formatLocalDatabaseFieldValue(field.value)),
          }))
        : [],
    [entry],
  );
  const visibleFields = useMemo(() => filterLocalDatabaseFields(fields, search), [fields, search]);

  const renderBody = () => {
    if (selectedKey === null) {
      return <div {...stylex.props(styles.empty)}>Select a row to load its value.</div>;
    }

    if (!entry) {
      return (
        <div {...stylex.props(styles.empty)}>
          {isLoading ? <Spin /> : 'This record no longer exists.'}
        </div>
      );
    }

    return (
      <div {...stylex.props(styles.detailFields)}>
        {visibleFields.length === 0 ? (
          <div {...stylex.props(styles.empty)}>No fields match.</div>
        ) : (
          visibleFields.map((field) => (
            <div {...stylex.props(styles.detailField)} key={field.id}>
              <div {...stylex.props(styles.detailLabel)}>
                <span>{field.label}</span>
                <span {...stylex.props(styles.detailType)}>{field.type}</span>
              </div>
              <pre {...stylex.props(styles.detailValue)}>{field.text}</pre>
            </div>
          ))
        )}
      </div>
    );
  };

  return (
    <aside
      aria-label={'Selected record details'}
      {...stylex.props(styles.detailsPane, devDockPanelStyles.paneDividerStart)}
    >
      <div {...stylex.props(devDockPanelStyles.paneHeader)}>Details</div>
      <div {...stylex.props(devDockPanelStyles.paneSearch)}>
        <Input
          allowClear
          className={stylex.props(devDockPanelStyles.searchInput).className}
          disabled={!entry}
          placeholder={'Search fields…'}
          size={'small'}
          value={search}
          variant={'borderless'}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {renderBody()}
    </aside>
  );
};

export default RecordDetails;
