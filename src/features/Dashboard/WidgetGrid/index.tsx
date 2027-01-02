'use client';

import * as stylex from '@stylexjs/stylex';
import { memo, useMemo, useState } from 'react';

import type { DashboardProjectWidgetItem } from '@/services/dashboard';
import { sx } from '@/styles/sx';

import BoardWidgetCard from '../Board/BoardWidgetCard';
import { cellStyle, gridStyles } from '../Board/style';
import { resolveLayouts } from '../utils/layout';
import WidgetDetailDrawer from '../WidgetDetail';

export interface DashboardWidgetGridProps {
  widgets: DashboardProjectWidgetItem[];
}

/**
 * Widgets that are not tied to one board (e.g. everything a project owns),
 * packed at their default sizes in the board grid, with refresh and drill-down.
 */
const DashboardWidgetGrid = memo<DashboardWidgetGridProps>(({ widgets }) => {
  const [openWidgetId, setOpenWidgetId] = useState<string>();

  const layouts = useMemo(
    () =>
      resolveLayouts(
        widgets.map((widget) => ({ id: widget.id, outputType: widget.latestOutput?.type })),
      ),
    [widgets],
  );

  const openWidget = widgets.find((widget) => widget.id === openWidgetId);

  return (
    <>
      <div {...stylex.props(gridStyles.grid)} data-dashboard-grid={'widgets'}>
        {widgets.map((widget) => (
          <div
            data-widget-id={widget.id}
            key={widget.id}
            {...sx(gridStyles.cell, cellStyle(layouts[widget.id]))}
          >
            <BoardWidgetCard view={widget.publishedView} widget={widget} onOpen={setOpenWidgetId} />
          </div>
        ))}
      </div>
      <WidgetDetailDrawer widget={openWidget} onClose={() => setOpenWidgetId(undefined)} />
    </>
  );
});

DashboardWidgetGrid.displayName = 'DashboardWidgetGrid';

export default DashboardWidgetGrid;
