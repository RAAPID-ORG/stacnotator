import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import { IconInfo, IconSliders } from '~/shared/ui/Icons';
import { useDismissOnOutside } from '~/shared/hooks/useDismissOnOutside';
import { markLanes } from '../../campaign/timeMarks';
import { useCampaign } from '../../stores/campaign';
import { usePrefsStore } from '../../stores/prefs';
import { OptionsPopover } from './TimeseriesOptions';

/**
 * The chart's own controls, in the panel header rather than above the plot.
 *
 * They act on the whole window and never change with the data, so the chart
 * body is left to the legend and the plot - which is what the header is for.
 * Options are global preferences, so this owns them directly instead of
 * reaching into the chart.
 */
/** The popover's `w-52`. */
const OPTIONS_WIDTH = 208;

export function TimeseriesHeader() {
  const { t } = useTranslation('panels');
  const { removeCloudy, showDots, smoothEnabled, smoothing } = usePrefsStore(
    (s) => s.timeseriesChart
  );
  const setChartOptions = usePrefsStore((s) => s.setTimeseriesChart);
  const snapMarks = usePrefsStore((s) => s.snapMarks);
  const setSnapMarks = usePrefsStore((s) => s.setSnapMarks);
  const hideDatedFields = usePrefsStore((s) => s.hideDatedFields);
  const setHideDatedFields = usePrefsStore((s) => s.setHideDatedFields);
  const lanesAsMenu = usePrefsStore((s) => s.lanesAsMenu);
  const setLanesAsMenu = usePrefsStore((s) => s.setLanesAsMenu);
  const marksDates = markLanes(useCampaign().settings.form_fields).length > 0;

  const infoTopics = [
    'navigate',
    ...(marksDates ? (['mark'] as const) : []),
    'dots',
    'removeCloudy',
    'smooth',
    'showDots',
  ] as const;

  const [infoOpen, setInfoOpen] = useState(false);
  const [infoPos, setInfoPos] = useState<{ top: number; left: number } | null>(null);
  const infoBtnRef = useRef<HTMLButtonElement>(null);
  const [optionsPos, setOptionsPos] = useState<{ top: number; left: number } | null>(null);
  const optionsOpen = optionsPos !== null;
  const optionsBtnRef = useRef<HTMLButtonElement>(null);
  const optionsPanelRef = useRef<HTMLDivElement>(null);

  useDismissOnOutside([optionsBtnRef, optionsPanelRef], () => setOptionsPos(null), optionsOpen);

  /** Under its button and right-aligned to it, kept on the page: drawn in the
   *  panel it would be cut off wherever the panel is small. */
  const toggleOptions = () => {
    const button = optionsBtnRef.current;
    if (optionsOpen || !button) return setOptionsPos(null);
    const rect = button.getBoundingClientRect();
    const pageWidth = (button.ownerDocument.defaultView ?? window).innerWidth;
    setOptionsPos({
      top: rect.bottom + 4,
      left: Math.max(Math.min(rect.right - OPTIONS_WIDTH, pageWidth - OPTIONS_WIDTH - 4), 4),
    });
  };

  const showInfo = () => {
    const rect = infoBtnRef.current?.getBoundingClientRect();
    if (rect) setInfoPos({ top: rect.bottom + 4, left: rect.left });
    setInfoOpen(true);
  };

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        ref={infoBtnRef}
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700"
        aria-label={t('timeseries.legendInfo')}
        onMouseEnter={showInfo}
        onMouseLeave={() => setInfoOpen(false)}
        onFocus={showInfo}
        onBlur={() => setInfoOpen(false)}
      >
        <IconInfo className="h-3 w-3" />
      </button>

      <button
        ref={optionsBtnRef}
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        className={`flex h-5 w-5 items-center justify-center rounded-md transition-colors cursor-pointer ${
          optionsOpen
            ? 'bg-neutral-100 text-neutral-700'
            : 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700'
        }`}
        aria-label={t('timeseries.chartOptions')}
        aria-expanded={optionsOpen}
        title={t('timeseries.chartOptions')}
        onClick={toggleOptions}
      >
        <IconSliders className="h-3.5 w-3.5" />
      </button>

      {optionsPos &&
        createPortal(
          <OptionsPopover
            ref={optionsPanelRef}
            position={optionsPos}
            removeCloudy={removeCloudy}
            onRemoveCloudyChange={(removeCloudy) => setChartOptions({ removeCloudy })}
            smoothEnabled={smoothEnabled}
            onSmoothEnabledChange={(smoothEnabled) => setChartOptions({ smoothEnabled })}
            smoothing={smoothing}
            onSmoothingChange={(smoothing) => setChartOptions({ smoothing })}
            showDots={showDots}
            onShowDotsChange={(showDots) => setChartOptions({ showDots })}
            dated={
              marksDates
                ? {
                    snapMarks,
                    onSnapMarksChange: setSnapMarks,
                    hideDatedFields,
                    onHideDatedFieldsChange: setHideDatedFields,
                    lanesAsMenu,
                    onLanesAsMenuChange: setLanesAsMenu,
                  }
                : undefined
            }
          />,
          optionsBtnRef.current?.ownerDocument.body ?? document.body
        )}

      {infoOpen &&
        infoPos &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[10000] w-72 space-y-1.5 rounded-md bg-neutral-800 px-3 py-2 text-[11px] leading-relaxed text-white shadow-lg"
            style={{
              top: infoPos.top,
              left: Math.min(
                infoPos.left,
                (infoBtnRef.current?.ownerDocument.defaultView ?? window).innerWidth - 296
              ),
            }}
          >
            {infoTopics.map((key) => (
              <p key={key}>
                <Trans
                  t={t}
                  i18nKey={`timeseries.info.${key}`}
                  components={{ strong: <strong /> }}
                />
              </p>
            ))}
          </div>,
          infoBtnRef.current?.ownerDocument.body ?? document.body
        )}
    </div>
  );
}
