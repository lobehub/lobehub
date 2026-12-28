'use client';

import { ActionIcon, Input } from '@lobehub/ui';
import { useDebounce } from 'ahooks';
import { SearchIcon, XIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useHeaderActionSize } from '@/styles/density';

interface SearchInputProps {
  /** Tells the header when the field opens, so a narrow one can make room for it. */
  onExpandedChange?: (expanded: boolean) => void;
}

const SearchInput = memo<SearchInputProps>(({ onExpandedChange }) => {
  const { t } = useTranslation('components');
  const headerActionSize = useHeaderActionSize(true);
  const [expanded, setExpanded] = useState(false);
  const [showIcon, setShowIcon] = useState(true);
  const [localQuery, setLocalQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const setSearchQuery = useResourceManagerStore((s) => s.setSearchQuery);

  const debouncedQuery = useDebounce(localQuery, { wait: 350 });

  useEffect(() => {
    if (!expanded) return;
    setSearchQuery(debouncedQuery || null);
  }, [debouncedQuery, expanded, setSearchQuery]);

  const handleExpand = useCallback(() => {
    setShowIcon(false);
    setExpanded(true);
    onExpandedChange?.(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [onExpandedChange]);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
    setLocalQuery('');
    setSearchQuery(null);
    onExpandedChange?.(false);
  }, [onExpandedChange, setSearchQuery]);

  const handleBlur = useCallback(() => {
    if (!localQuery) {
      handleCollapse();
    }
  }, [localQuery, handleCollapse]);

  const handleTransitionEnd = useCallback(() => {
    if (!expanded) {
      setShowIcon(true);
    }
  }, [expanded]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCollapse();
      }
    },
    [handleCollapse],
  );

  return (
    <>
      <div
        style={{
          opacity: expanded ? 1 : 0,
          overflow: 'hidden',
          transition: 'width 240ms ease-out, opacity 200ms ease-out',
          width: expanded ? 200 : 0,
        }}
        onTransitionEnd={handleTransitionEnd}
      >
        <Input
          placeholder={t('FileManager.search.placeholder')}
          prefix={<SearchIcon size={ICON_SIZE.sm} />}
          ref={inputRef}
          size="small"
          style={{ width: 200 }}
          value={localQuery}
          suffix={
            localQuery ? (
              <XIcon size={ICON_SIZE.sm} style={{ cursor: 'pointer' }} onClick={handleCollapse} />
            ) : undefined
          }
          onBlur={handleBlur}
          onChange={(e) => setLocalQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
      {showIcon && (
        <ActionIcon
          icon={SearchIcon}
          size={headerActionSize}
          style={{ marginRight: 4 }}
          onClick={handleExpand}
        />
      )}
    </>
  );
});

SearchInput.displayName = 'SearchInput';

export default SearchInput;
