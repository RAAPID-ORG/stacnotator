import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ImagerySourceOut, TimeseriesCreate, TimeseriesOut } from '~/api/client';
import {
  StepAddTimeseries,
  imageryPeriod,
} from '~/features/campaigns/components/creation/steps/StepAddTimeseries';
import { Button } from '~/shared/ui/forms';

interface Props {
  newTimeseries: TimeseriesCreate[];
  setNewTimeseries: (items: TimeseriesCreate[]) => void;
  timeseries: TimeseriesOut[];
  imagery: ImagerySourceOut[];
  handleAddTimeseries: () => void;
  handleRenamePanel: (oldName: string, newName: string) => Promise<void>;
  setDeleteConfirm: (v: { timeseriesId?: number } | null) => void;
  saving: boolean;
}

export const TimeseriesTab: React.FC<Props> = ({
  newTimeseries,
  setNewTimeseries,
  timeseries,
  imagery,
  handleAddTimeseries,
  handleRenamePanel,
  setDeleteConfirm,
  saving,
}) => {
  const { t } = useTranslation('campaigns');
  const knownWindowNames = Array.from(
    new Set(timeseries.map((t) => t.window_name?.trim()).filter((n): n is string => !!n))
  );

  return (
    <div id="tab-timeseries" role="tabpanel">
      <section className="space-y-4">
        <StepAddTimeseries
          items={newTimeseries}
          onChange={setNewTimeseries}
          knownWindowNames={knownWindowNames}
          existingTimeseries={timeseries}
          onRemoveExisting={(timeseriesId) => setDeleteConfirm({ timeseriesId })}
          onRenameExistingPanel={handleRenamePanel}
          imagery={imageryPeriod(
            (imagery[0]?.collections ?? []).flatMap((c) =>
              c.slices.map((slice) => ({ start: slice.start_date, end: slice.end_date }))
            )
          )}
          saving={saving}
        />

        {newTimeseries.length > 0 && (
          <Button onClick={handleAddTimeseries} disabled={saving}>
            {t('settingsPage.timeseries.addCount', { count: newTimeseries.length })}
          </Button>
        )}
      </section>
    </div>
  );
};
