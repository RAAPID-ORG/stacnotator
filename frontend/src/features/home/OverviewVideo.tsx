import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconCheck, IconFullscreen, IconFullscreenExit } from '~/shared/ui/Icons';

const SPEEDS = [0.5, 0.75, 1];
const PLAY_PATH = 'M8 5v14l11-7z';
const PAUSE_PATH = 'M6 5h4v14H6zM14 5h4v14h-4z';
const BAR_BUTTON = 'flex h-7 cursor-pointer items-center justify-center rounded px-1.5';

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export const OverviewVideo = () => {
  const { t } = useTranslation();
  const playerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement & { webkitEnterFullscreen?: () => void }>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const speedMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!speedMenuOpen) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') setSpeedMenuOpen(false);
      } else if (!speedMenuRef.current?.contains(event.target as Node)) {
        setSpeedMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [speedMenuOpen]);

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === playerRef.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  };

  const changeSpeed = (value: number) => {
    const video = videoRef.current;
    if (!video) return;
    // Loading the source resets the rate to the default one.
    video.defaultPlaybackRate = value;
    video.playbackRate = value;
  };

  const seek = (value: number) => {
    if (videoRef.current) videoRef.current.currentTime = value;
    setTime(value);
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    // iPhones can only put the video itself in fullscreen.
    else if (playerRef.current?.requestFullscreen) void playerRef.current.requestFullscreen();
    else videoRef.current?.webkitEnterFullscreen?.();
  };

  return (
    <div className="mb-10 max-w-2xl">
      <div
        ref={playerRef}
        className="group relative flex items-center overflow-hidden rounded-xl bg-black fullscreen:rounded-none"
      >
        <video
          ref={videoRef}
          playsInline
          preload="metadata"
          poster="/media/stacnotator-features-poster.jpg"
          aria-label={t('home.videoLabel')}
          onClick={togglePlay}
          onPlay={() => {
            setStarted(true);
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onDurationChange={(event) => setDuration(event.currentTarget.duration)}
          onRateChange={(event) => setSpeed(event.currentTarget.playbackRate)}
          className="block w-full aspect-[1920/1084] max-h-full cursor-pointer"
        >
          <source src="/media/stacnotator-features.mp4" type="video/mp4" />
        </video>

        {!started && (
          <button
            type="button"
            onClick={togglePlay}
            className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-7 cursor-pointer flex-col items-center gap-3 whitespace-nowrap text-sm font-medium text-white"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/60">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="h-7 w-7">
                <path d={PLAY_PATH} />
              </svg>
            </span>
            {t('home.videoCaption')}
          </button>
        )}

        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 pb-1.5 pt-6 text-xs text-white ${
            playing && !speedMenuOpen
              ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              : ''
          }`}
        >
          <input
            type="range"
            min={0}
            max={duration || 0}
            step="any"
            value={time}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label={t('home.videoSeek')}
            aria-valuetext={formatTime(time)}
            className="block h-1 w-full cursor-pointer accent-white"
          />
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={t(playing ? 'home.videoPause' : 'home.videoPlay')}
              className={BAR_BUTTON}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="h-5 w-5">
                <path d={playing ? PAUSE_PATH : PLAY_PATH} />
              </svg>
            </button>
            <span className="tabular-nums">
              {formatTime(time)} / {formatTime(duration)}
            </span>
            <div ref={speedMenuRef} className="relative ml-auto">
              {speedMenuOpen && (
                <div
                  role="menu"
                  aria-label={t('home.videoSpeed')}
                  className="absolute bottom-full right-0 mb-2 w-36 rounded-sm bg-neutral-900/95 py-1"
                >
                  <div className="border-b border-white/15 px-3 pb-1.5 pt-0.5 text-white/60">
                    {t('home.videoSpeed')}
                  </div>
                  {SPEEDS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={speed === value}
                      onClick={() => {
                        changeSpeed(value);
                        setSpeedMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 tabular-nums hover:bg-white/10"
                    >
                      <IconCheck className={`h-3.5 w-3.5 ${speed === value ? '' : 'invisible'}`} />
                      {value}×
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => setSpeedMenuOpen((open) => !open)}
                aria-label={`${t('home.videoSpeed')}: ${speed}×`}
                aria-haspopup="menu"
                aria-expanded={speedMenuOpen}
                title={t('home.videoSpeed')}
                className={`${BAR_BUTTON} gap-1.5 tabular-nums`}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden
                  className="h-5 w-5"
                >
                  <path d="M4.5 18.5a9 9 0 1 1 15 0M12 13l4-4" />
                </svg>
                {speed}×
              </button>
            </div>
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={t('home.videoFullscreen')}
              aria-pressed={fullscreen}
              className={BAR_BUTTON}
            >
              {fullscreen ? (
                <IconFullscreenExit className="h-5 w-5" />
              ) : (
                <IconFullscreen className="h-5 w-5" />
              )}
            </button>
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs text-neutral-500">{t('home.videoSpeedHint')}</p>
    </div>
  );
};
