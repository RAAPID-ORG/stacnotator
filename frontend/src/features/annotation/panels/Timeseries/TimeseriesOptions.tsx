import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '~/shared/ui/SegmentedControl';
import type { SmoothingOptions, SnapMarks } from '../../stores/prefs';

interface ToggleRowProps {
  option: string;
  label: string;
  title: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

function ToggleRow({ option, label, title, checked, onChange }: ToggleRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-ts-option={option}
      className="w-full flex items-center justify-between gap-3 cursor-pointer select-none"
      title={title}
      onClick={() => onChange(!checked)}
    >
      <span className="text-[10px] text-neutral-700">{label}</span>
      <div
        className={`relative w-6 h-3.5 rounded-full transition-colors flex-shrink-0 ${checked ? 'bg-brand-600' : 'bg-neutral-300'}`}
      >
        <div
          className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-3' : 'translate-x-0.5'}`}
        />
      </div>
    </button>
  );
}

export interface OptionsPopoverProps {
  removeCloudy: boolean;
  onRemoveCloudyChange: (v: boolean) => void;
  smoothEnabled: boolean;
  onSmoothEnabledChange: (v: boolean) => void;
  smoothing: SmoothingOptions;
  onSmoothingChange: (next: SmoothingOptions) => void;
  showDots: boolean;
  onShowDotsChange: (v: boolean) => void;
  /** The form's dated questions, when it has any. */
  /** Where the popover sits on the page; it is drawn outside its panel. */
  position: { top: number; left: number };
  dated?: {
    snapMarks: SnapMarks;
    onSnapMarksChange: (snap: SnapMarks) => void;
    hideDatedFields: boolean;
    onHideDatedFieldsChange: (hide: boolean) => void;
    lanesAsMenu: boolean;
    onLanesAsMenuChange: (asMenu: boolean) => void;
  };
}

export const OptionsPopover = forwardRef<HTMLDivElement, OptionsPopoverProps>(
  function OptionsPopover(
    {
      removeCloudy,
      onRemoveCloudyChange,
      smoothEnabled,
      onSmoothEnabledChange,
      smoothing,
      onSmoothingChange,
      showDots,
      onShowDotsChange,
      position,
      dated,
    },
    ref
  ) {
    const { t } = useTranslation('panels');
    return (
      <div
        ref={ref}
        className="fixed z-[10000] w-52 overflow-y-auto bg-white border border-neutral-200 rounded-lg shadow-lg p-2.5 space-y-2"
        style={{ ...position, maxHeight: `calc(100vh - ${position.top + 8}px)` }}
      >
        <ToggleRow
          option="remove-cloudy"
          label={t('timeseries.options.removeCloudy')}
          title={t('timeseries.options.removeCloudyTitle')}
          checked={removeCloudy}
          onChange={onRemoveCloudyChange}
        />

        <ToggleRow
          option="smooth"
          label={t('timeseries.options.smooth')}
          title={t('timeseries.options.smoothTitle')}
          checked={smoothEnabled}
          onChange={onSmoothEnabledChange}
        />
        {smoothEnabled && (
          <div className="flex items-center gap-2 pl-2">
            <label className="flex items-center gap-1" title={t('timeseries.options.windowTitle')}>
              <span className="text-[9px] text-neutral-500">
                {t('timeseries.options.windowShort')}
              </span>
              <input
                type="number"
                min={5}
                max={31}
                step={2}
                value={smoothing.window}
                onChange={(e) => {
                  let v = parseInt(e.target.value, 10);
                  if (isNaN(v)) return;
                  v = Math.max(5, Math.min(31, v));
                  if (v % 2 === 0) v += 1;
                  // Ensure poly order stays valid for the new window.
                  const order = smoothing.order >= v ? Math.max(1, v - 2) : smoothing.order;
                  onSmoothingChange({ window: v, order });
                }}
                className="w-10 text-[9px] px-0.5 py-0 bg-white border border-neutral-300 rounded text-center"
              />
            </label>
            <label className="flex items-center gap-1" title={t('timeseries.options.orderTitle')}>
              <span className="text-[9px] text-neutral-500">
                {t('timeseries.options.orderShort')}
              </span>
              <input
                type="number"
                min={1}
                max={Math.min(5, smoothing.window - 1)}
                value={smoothing.order}
                onChange={(e) => {
                  let v = parseInt(e.target.value, 10);
                  if (isNaN(v)) return;
                  v = Math.max(1, Math.min(smoothing.window - 1, v));
                  onSmoothingChange({ window: smoothing.window, order: v });
                }}
                className="w-10 text-[9px] px-0.5 py-0 bg-white border border-neutral-300 rounded text-center"
              />
            </label>
          </div>
        )}

        <ToggleRow
          option="dots"
          label={t('timeseries.options.dots')}
          title={t('timeseries.options.dotsTitle')}
          checked={showDots}
          onChange={onShowDotsChange}
        />

        {dated && (
          <div className="space-y-2 border-t border-neutral-100 pt-2">
            <div className="space-y-1" title={t('timeLanes.snapTitle')}>
              <span className="text-[10px] text-neutral-700">{t('timeLanes.snap')}</span>
              <SegmentedControl
                size="compact"
                aria-label={t('timeLanes.snap')}
                data-testid="snap-marks"
                value={dated.snapMarks}
                onChange={dated.onSnapMarksChange}
                segments={[
                  { value: 'imagery', label: t('timeLanes.snapImagery') },
                  { value: 'points', label: t('timeLanes.snapPoints') },
                  { value: 'off', label: t('timeLanes.snapOff') },
                ]}
              />
            </div>
            <ToggleRow
              option="hide-dated-fields"
              label={t('timeLanes.hideInControls')}
              title={t('timeLanes.hideInControlsTitle')}
              checked={dated.hideDatedFields}
              onChange={dated.onHideDatedFieldsChange}
            />
            <ToggleRow
              option="lanes-as-menu"
              label={t('timeLanes.asMenu')}
              title={t('timeLanes.asMenuTitle')}
              checked={dated.lanesAsMenu}
              onChange={dated.onLanesAsMenuChange}
            />
          </div>
        )}
      </div>
    );
  }
);
