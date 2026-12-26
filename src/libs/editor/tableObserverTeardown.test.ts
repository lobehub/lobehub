import {
  $createTableNodeWithDimensions,
  registerTablePlugin,
  registerTableSelectionObserver,
  TableCellNode,
  TableNode,
  TableObserver,
  TableRowNode,
} from '@lexical/table';
import { $createParagraphNode, $getRoot, createEditor, type LexicalEditor } from 'lexical';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { installTableObserverTeardownFix } from './tableObserverTeardown';

const flushMutationRecords = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `$lookup` calls that threw (Lexical #231 / #232) since the spy was installed. */
const lookupThrows = (spy: { mock: { results: { type: string; value: unknown }[] } }) =>
  spy.mock.results.filter((result) => result.type === 'throw').map((result) => result.value);

describe('installTableObserverTeardownFix', () => {
  let editor: LexicalEditor;
  let container: HTMLDivElement;
  let unregister: () => void;

  beforeAll(() => {
    installTableObserverTeardownFix();
  });

  beforeEach(() => {
    container = document.createElement('div');
    container.contentEditable = 'true';
    document.body.append(container);

    editor = createEditor({
      namespace: 'table-observer-teardown',
      nodes: [TableNode, TableRowNode, TableCellNode],
      onError: (error) => {
        throw error;
      },
    });
    editor.setRootElement(container);
    const unregisterPlugin = registerTablePlugin(editor);
    const unregisterObserver = registerTableSelectionObserver(editor);
    unregister = () => {
      unregisterObserver();
      unregisterPlugin();
    };

    editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createTableNodeWithDimensions(2, 2, false));
      },
      { discrete: true },
    );
  });

  afterEach(() => {
    unregister();
    editor.setRootElement(null);
    container.remove();
    vi.restoreAllMocks();
  });

  const getTableElement = () => {
    const table = container.querySelector('table');
    if (!table) throw new Error('expected the table to be rendered');
    return table;
  };

  it('stops observing a table once its node leaves the editor', async () => {
    const table = getTableElement();
    const row = table.querySelector('tr')!;
    const lookup = vi.spyOn(TableObserver.prototype, '$lookup');

    // The document is re-hydrated with content that no longer has this table.
    editor.update(
      () => {
        $getRoot().clear().append($createParagraphNode());
      },
      { discrete: true },
    );
    expect(container.querySelector('table')).toBeNull();

    // Something still touches the detached table afterwards (a hover/resize
    // handler, a class toggled on cleanup).
    row.setAttribute('data-hovered', 'true');
    table.classList.add('detached');
    await flushMutationRecords();

    expect(lookupThrows(lookup)).toEqual([]);
  });

  it('ignores records already queued when the table node is removed', async () => {
    const table = getTableElement();
    const lookup = vi.spyOn(TableObserver.prototype, '$lookup');

    // Queue a record in the same task as the removal: it is delivered after
    // the table node is gone.
    table.querySelector('tr')!.setAttribute('data-hovered', 'true');
    editor.update(
      () => {
        $getRoot().clear().append($createParagraphNode());
      },
      { discrete: true },
    );
    await flushMutationRecords();

    expect(lookupThrows(lookup)).toEqual([]);
  });

  it('still tracks a live table', async () => {
    const table = getTableElement();
    const lookup = vi.spyOn(TableObserver.prototype, '$lookup');

    table.querySelector('tr')!.setAttribute('data-hovered', 'true');
    await flushMutationRecords();

    expect(lookup).toHaveBeenCalled();
    expect(lookupThrows(lookup)).toEqual([]);
  });

  it('disconnects the tracking observer with the other table listeners', () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');

    unregister();
    unregister = () => {};

    expect(disconnect).toHaveBeenCalled();
  });
});
