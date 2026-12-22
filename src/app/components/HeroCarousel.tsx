import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { m, useReducedMotion } from 'framer-motion';
import { useLanguage, type Language } from '../../app/providers/LanguageContext';
import type { Theme } from '../../hooks/useTheme';
import { CustomHeroSlide } from '../../types';
import { FALLBACK_SLIDES } from '../config/fallbackHeroSlides';
import {
  RESORT_SLIDE_RANDOM_IMAGE_KEY,
  RESORT_SLIDE_WALL_IMAGE_KEYS,
} from '@ski-academy/shared-domain/resortSlideImages';
import {
  heroBackgroundSrcSet,
  preloadHeroLcpImage,
  resolveHeroBackgroundUrl,
  resolveHeroOriginUrl,
} from '../../lib/mediaAssets';
import {
  deriveBannerVideoUrl,
  isConstrainedConnection,
  normalizeBannerMediaMode,
  resolveBannerFocalPoint,
} from '../../lib/bannerMedia';
import { staticStill, staticVideo } from '../../lib/staticMedia';
import { useCurrentMedia } from '../../lib/staticMediaFreshness';
import {
  BannerMedia,
  type BannerVideoFailureKind,
  type BannerVideoRole,
} from '../../ui/BannerMedia';
import { logger } from '../../shared';

interface HeroCarouselProps {
  data: {
    slides?: CustomHeroSlide[];
    /** When false, skip FALLBACK_SLIDES so the default hero does not flash before Firestore. */
    configReady?: boolean;
    language: Language;
    theme: Theme;
    slideIntervalSeconds?: number;
    slidesRandomOrder?: boolean;
    /** Авторизованный пользователь — другой текст CTA */
    isAuthenticated?: boolean;
  };
  actions: {
    onScrollToSection: (id: string) => void;
  };
}

const shuffleSlides = (items: CustomHeroSlide[]): CustomHeroSlide[] => {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

export const HERO_CROSSFADE_MS = 1400;

const HERO_SCRIM = { light: '255, 255, 255', dark: '10, 10, 10' };

const resolveSlideBackgroundKey = (
  activeSlide: CustomHeroSlide | undefined,
  slideIndex: number
): string => {
  let bg = activeSlide?.backgroundImage || 'wall';
  if (bg === RESORT_SLIDE_RANDOM_IMAGE_KEY) {
    const slideId = activeSlide?.id || String(slideIndex);
    const hash = Array.from(slideId).reduce((acc, char) => acc + char.charCodeAt(0), 0);
    bg = RESORT_SLIDE_WALL_IMAGE_KEYS[hash % RESORT_SLIDE_WALL_IMAGE_KEYS.length];
  }
  return bg;
};

const buildScrimGradient = (theme: Theme, isMobile = false): string => {
  const scrim = HERO_SCRIM;
  if (theme === 'light') {
    return isMobile
      ? `linear-gradient(90deg, rgba(${scrim.light},0.95) 0%, rgba(${scrim.light},0.8) 35%, rgba(${scrim.light},0.2) 100%)`
      : `linear-gradient(90deg, rgba(${scrim.light},0.95) 0%, rgba(${scrim.light},0.8) 35%, rgba(${scrim.light},0) 100%)`;
  }
  return isMobile
    ? `linear-gradient(90deg, rgba(${scrim.dark},0.88) 0%, rgba(${scrim.dark},0.71) 25%, rgba(${scrim.dark},0.54) 50%, rgba(${scrim.dark},0.37) 75%, rgba(${scrim.dark},0.2) 100%)`
    : `linear-gradient(90deg, rgba(${scrim.dark},0.88) 0%, rgba(${scrim.dark},0.62) 28%, rgba(${scrim.dark},0.32) 52%, rgba(${scrim.dark},0.1) 72%, rgba(${scrim.dark},0) 100%)`;
};

const padSlideIndex = (n: number) => String(n).padStart(2, '0');

const isVideoSlide = (slide: CustomHeroSlide | undefined): boolean =>
  normalizeBannerMediaMode(slide?.backgroundMediaMode) === 'video';

/** Configured URL of the media that the slide shows: its image, or the video derived from it. */
const slideMediaUrl = (slide: CustomHeroSlide | undefined, slideIndex: number): string => {
  const origin = resolveHeroOriginUrl(resolveSlideBackgroundKey(slide, slideIndex));
  return isVideoSlide(slide) ? deriveBannerVideoUrl(origin) : origin;
};

export const HeroCarousel: React.FC<HeroCarouselProps> = ({
  data: {
    slides: rawSlides,
    configReady = true,
    language,
    theme,
    slideIntervalSeconds = 6,
    slidesRandomOrder = false,
  },
  actions: { onScrollToSection },
}) => {
  const { t } = useLanguage();
  const sectionRef = useRef<HTMLElement | null>(null);
  const shouldReduceMotion = useReducedMotion();
  const [constrainedConnection] = useState(isConstrainedConnection);
  /** The first slide's still has loaded, so other slides may use the connection. */
  const [leadStillSettled, setLeadStillSettled] = useState(false);
  const [carousel, setCarousel] = useState<{
    current: number;
    presented: number | null;
    outgoing: number | null;
    activation: number;
    pending: number | null;
  }>({
    current: 0,
    presented: null,
    outgoing: null,
    activation: 0,
    pending: null,
  });
  const currentSlide = carousel.current;
  const outgoingSlide = carousel.outgoing;
  const [readyVideo, setReadyVideo] = useState<{
    activation: number;
    slideId: string | undefined;
    source: string;
    hasVisibleMedia: boolean;
    failureKind?: BannerVideoFailureKind;
  } | null>(null);

  const slideReadinessRef = useRef<
    (
      index: number,
      activation: number
    ) => {
      settled: boolean;
      visible: boolean;
      video: boolean;
    }
  >(() => ({ settled: false, visible: false, video: false }));
  const setCurrentSlide = useCallback((update: number | ((prev: number) => number)) => {
    setCarousel((prev) => {
      const next = typeof update === 'function' ? update(prev.pending ?? prev.current) : update;
      if (next === prev.current) return prev.pending === null ? prev : { ...prev, pending: null };
      const previous = slideReadinessRef.current(prev.current, prev.activation);
      if (
        previous.settled &&
        !previous.visible &&
        next === prev.presented &&
        slideReadinessRef.current(next, prev.activation).video
      )
        return prev;
      // Restarting the only visible outgoing video would erase its retained frame.
      // Finish the pending incoming frame first, then use it as the outgoing layer.
      if (
        !previous.settled &&
        next === prev.outgoing &&
        slideReadinessRef.current(next, prev.activation).video
      )
        return { ...prev, pending: next };
      return {
        ...prev,
        current: next,
        outgoing: previous.visible ? prev.current : (prev.outgoing ?? prev.current),
        activation: prev.activation + 1,
        pending: null,
      };
    });
  }, []);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false
  );

  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [touchStartY, setTouchStartY] = useState<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const slides = useMemo(() => {
    if (!configReady) return [];
    const source = rawSlides && rawSlides.length > 0 ? rawSlides : FALLBACK_SLIDES;
    const visible = source.filter((s) => !s.hidden);
    const base = visible.length > 0 ? visible : FALLBACK_SLIDES;
    if (slidesRandomOrder && base.length > 1) {
      return shuffleSlides(base);
    }
    return base;
  }, [rawSlides, slidesRandomOrder, configReady]);
  const currentMedia = useCurrentMedia(slides.map(slideMediaUrl));
  /** Background URL of a slide; a replaced file gets a versioned URL. */
  const slideOrigin = useCallback(
    (slide: CustomHeroSlide | undefined, slideIndex: number): string => {
      const media = slideMediaUrl(slide, slideIndex);
      const current = currentMedia(media);
      return current === media
        ? resolveHeroOriginUrl(resolveSlideBackgroundKey(slide, slideIndex))
        : current;
    },
    [currentMedia]
  );
  /** Prepared first frame of the slide's video, when that video is a known one. */
  const slidePoster = useCallback(
    (slide: CustomHeroSlide | undefined, slideIndex: number) =>
      isVideoSlide(slide) ? staticStill(currentMedia(slideMediaUrl(slide, slideIndex))) : undefined,
    [currentMedia]
  );
  const usesVideo = useCallback(
    (slide: CustomHeroSlide | undefined): boolean =>
      isVideoSlide(slide) &&
      shouldReduceMotion !== true &&
      !(constrainedConnection && slidePoster(slide, 0)),
    [shouldReduceMotion, constrainedConnection, slidePoster]
  );

  const slideInterval = slideIntervalSeconds || 6;

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      setTouchStartX(e.touches[0].clientX);
      setTouchStartY(e.touches[0].clientY);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX === null || touchStartY === null) return;
    const touchEndX = e.changedTouches[0].clientX;
    const touchEndY = e.changedTouches[0].clientY;

    const deltaX = touchEndX - touchStartX;
    const deltaY = touchEndY - touchStartY;

    const minSwipeDistance = 40;

    if (Math.abs(deltaX) > minSwipeDistance && Math.abs(deltaX) > Math.abs(deltaY)) {
      if (deltaX < 0) {
        setCurrentSlide((prev) => (prev + 1) % slides.length);
      } else {
        setCurrentSlide((prev) => (prev - 1 + slides.length) % slides.length);
      }
    }

    setTouchStartX(null);
    setTouchStartY(null);
  };

  useEffect(() => {
    if (slides.length > 0 && currentSlide >= slides.length) {
      setCurrentSlide(0);
    }
  }, [slides.length, currentSlide, setCurrentSlide]);

  const activeSlide = slides[currentSlide];
  const activeNeedsVideo = usesVideo(activeSlide);
  const activeVideoSource = slideOrigin(activeSlide, currentSlide);
  slideReadinessRef.current = (index, activation) => {
    const video = usesVideo(slides[index]);
    const settled =
      !video ||
      (readyVideo?.activation === activation &&
        readyVideo.slideId === slides[index]?.id &&
        readyVideo.source === slideOrigin(slides[index], index));
    return { video, settled, visible: !video || (settled && readyVideo?.hasVisibleMedia === true) };
  };
  const activeFrameReady =
    Boolean(activeSlide) &&
    (!activeNeedsVideo ||
      (readyVideo?.activation === carousel.activation &&
        readyVideo.slideId === activeSlide?.id &&
        readyVideo.source === activeVideoSource));
  const activeMediaVisible =
    Boolean(activeSlide) &&
    (!activeNeedsVideo || (activeFrameReady && readyVideo?.hasVisibleMedia === true));
  // Commit all presentation bindings in the same render; keep the full previous slide while preparing.
  // Nothing presented yet: show the copy at once, its media appears underneath when it arrives.
  const presentedSlide =
    activeMediaVisible || (carousel.presented === null && activeSlide)
      ? currentSlide
      : carousel.presented;
  const sourceKey = useCallback(
    (index: number) => `${slides[index]?.id}:${slideOrigin(slides[index], index)}`,
    [slides, slideOrigin]
  );
  const mediaConfiguration = slides
    .map(
      (slide, index) => `${sourceKey(index)}:${normalizeBannerMediaMode(slide.backgroundMediaMode)}`
    )
    .join('|');
  const failedSourceState = useMemo(
    () => ({
      configuration: mediaConfiguration,
      sources: new Set<string>(),
      resources: new Set<string>(),
    }),
    [mediaConfiguration]
  );
  const failedSources = failedSourceState.sources;
  const runtimeTrace = useRef<(event: string, extra?: Record<string, unknown>) => void>(() => {});
  runtimeTrace.current = (event, extra) => {
    if (!import.meta.env.DEV || import.meta.env.MODE === 'test') return;
    const video = sectionRef.current
      ?.querySelectorAll('.ui-hero > .z-0 > div')
      [currentSlide]?.querySelector('video');
    logger.debug('[hero-video]', event, {
      timestamp: new Date().toISOString(),
      slideIndex: currentSlide,
      slideId: activeSlide?.id,
      activationId: carousel.activation,
      desiredSlide: currentSlide,
      currentSlide,
      outgoingSlide,
      presentedSlide,
      elementId: video?.dataset.heroElementId,
      readyState: video?.readyState,
      networkState: video?.networkState,
      currentTime: video?.currentTime,
      paused: video?.paused,
      error: video?.error?.code ?? null,
      reason: null,
      ...extra,
    });
  };
  useEffect(() => {
    runtimeTrace.current('carousel-init');
  }, []);
  useEffect(() => {
    if (slides.length)
      runtimeTrace.current('slides-ready', {
        slides: slides.map((slide, index) => ({
          index,
          slideId: slide.id,
          source: sourceKey(index),
        })),
      });
  }, [slides, sourceKey]);

  useLayoutEffect(() => {
    if (!activeFrameReady) return;
    if (!activeMediaVisible) {
      failedSources.add(sourceKey(currentSlide));
      if (readyVideo?.failureKind === 'resource')
        failedSourceState.resources.add(sourceKey(currentSlide));
      // Skip empty failures. If only the presented slide remains, preserve it without restarting its video.
      const candidates = Array.from(
        { length: slides.length },
        (_, offset) => (currentSlide + offset + 1) % slides.length
      );
      if (carousel.pending !== null) candidates.unshift(carousel.pending);
      const next = candidates.find(
        (index) => index !== carousel.presented && !failedSources.has(sourceKey(index))
      );
      runtimeTrace.current('skip-slide', {
        reason: readyVideo?.failureKind,
        nextSlide: next ?? null,
      });
      setCarousel((prev) =>
        prev.activation !== carousel.activation
          ? prev
          : next === undefined
            ? prev.pending === null
              ? prev
              : { ...prev, pending: null }
            : { ...prev, current: next, activation: prev.activation + 1, pending: null }
      );
      return;
    }
    // Bound a chain of failed skips; allow transient failures again after a successful presentation.
    failedSources.clear();
    failedSourceState.resources.delete(sourceKey(currentSlide));
    failedSourceState.resources.forEach((source) => failedSources.add(source));
    setCarousel((prev) =>
      prev.activation !== carousel.activation
        ? prev
        : prev.pending === null
          ? prev.presented === prev.current
            ? prev
            : { ...prev, presented: prev.current }
          : {
              ...prev,
              current: prev.pending,
              presented: prev.current,
              outgoing: prev.current,
              activation: prev.activation + 1,
              pending: null,
            }
    );
  }, [
    activeFrameReady,
    activeMediaVisible,
    carousel.activation,
    carousel.pending,
    carousel.presented,
    currentSlide,
    slides,
    failedSources,
    failedSourceState,
    sourceKey,
    readyVideo?.failureKind,
  ]);

  useEffect(() => {
    if (outgoingSlide === null || !activeMediaVisible) return;
    const id = window.setTimeout(() => {
      if (import.meta.env.DEV && import.meta.env.MODE !== 'test') {
        logger.debug('[hero-video]', 'crossfade-end', {
          timestamp: new Date().toISOString(),
          currentSlide,
          outgoingSlide,
          presentedSlide,
        });
      }
      setCarousel((prev) => (prev.outgoing === null ? prev : { ...prev, outgoing: null }));
    }, HERO_CROSSFADE_MS);
    return () => window.clearTimeout(id);
  }, [outgoingSlide, currentSlide, carousel.activation, activeMediaVisible, presentedSlide]);
  const carouselHasVideo = slides.some((slide) => usesVideo(slide));
  // Keep the two banner decoders/resources across cycles, including image slides.
  // Larger configurations retain the existing active/outgoing/next eviction budget.
  const retainVideos = slides.filter((slide) => usesVideo(slide)).length <= 2;

  // Image-only carousels keep a continuous interval that does not reset on manual navigation.
  useEffect(() => {
    if (slides.length <= 1) return;
    if (carouselHasVideo) return;

    const interval = window.setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % slides.length);
    }, slideInterval * 1000);

    return () => window.clearInterval(interval);
  }, [slides.length, slideInterval, carouselHasVideo, setCurrentSlide]);

  // Video slides start their duration only after the MP4 can play.
  useEffect(() => {
    if (slides.length <= 1) return;
    if (!carouselHasVideo) return;
    if (!activeMediaVisible) return;
    runtimeTrace.current('carousel-timer-start', { intervalMs: slideInterval * 1000 });

    const id = window.setTimeout(() => {
      runtimeTrace.current('carousel-next', { reason: 'duration' });
      setCurrentSlide((prev) => (prev + 1) % slides.length);
    }, slideInterval * 1000);

    return () => window.clearTimeout(id);
  }, [
    slides.length,
    slideInterval,
    carouselHasVideo,
    activeMediaVisible,
    currentSlide,
    carousel.activation,
    setCurrentSlide,
  ]);

  const crossfadeStyle = {
    transitionDuration: `${HERO_CROSSFADE_MS}ms`,
    transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)',
  } as const;

  // Preload the first slide image only when it is dynamic and not a healthy video.
  // A prepared picture is requested in the same commit, with its own format and priority.
  useLayoutEffect(() => {
    if (slides.length === 0) return;
    if (usesVideo(slides[0])) {
      return preloadHeroLcpImage('');
    }
    const lcpKey = slideOrigin(slides[0], 0);
    if (staticStill(lcpKey)) return preloadHeroLcpImage('');
    const lcpUrl = resolveHeroBackgroundUrl(lcpKey);
    return preloadHeroLcpImage(lcpUrl, heroBackgroundSrcSet(lcpKey));
  }, [slides, usesVideo, slideOrigin]);

  const leadHasStill = Boolean(slidePoster(slides[0], 0) ?? staticStill(slideOrigin(slides[0], 0)));
  // After any navigation a slide that is no longer active may still be the visible one.
  const otherSlidesAllowed = !leadHasStill || leadStillSettled || carousel.activation > 0;

  const scrim = buildScrimGradient(theme, isMobile);
  const outgoingVideoRetained = outgoingSlide !== null && usesVideo(slides[outgoingSlide]);
  const nextVideoIndex = slides.length > 1 ? (currentSlide + 1) % slides.length : -1;
  const videoRoles = new Map<number, BannerVideoRole>();
  if (usesVideo(slides[currentSlide])) {
    videoRoles.set(currentSlide, 'ACTIVE');
  }
  if (
    outgoingVideoRetained &&
    outgoingSlide !== null &&
    outgoingSlide !== currentSlide &&
    !videoRoles.has(outgoingSlide)
  ) {
    videoRoles.set(outgoingSlide, 'OUTGOING');
  }
  if (
    !outgoingVideoRetained &&
    nextVideoIndex >= 0 &&
    nextVideoIndex !== currentSlide &&
    usesVideo(slides[nextVideoIndex]) &&
    !videoRoles.has(nextVideoIndex)
  ) {
    videoRoles.set(nextVideoIndex, 'NEXT_PRELOAD');
  }

  const videoRoleKey = [...videoRoles.entries()]
    .map(([index, role]) => `${index}:${slides[index]?.id ?? ''}:${role}`)
    .join('|');
  const previousTrace = useRef({ current: -1, presented: null as number | null });

  useEffect(() => {
    if (!import.meta.env.DEV || import.meta.env.MODE === 'test') return;
    const trace = {
      timestamp: new Date().toISOString(),
      activationId: carousel.activation,
      currentSlide,
      outgoingSlide,
      presentedSlide,
    };
    if (previousTrace.current.current !== currentSlide)
      logger.debug('[hero-video]', 'carousel-next', trace);
    if (previousTrace.current.current !== currentSlide) runtimeTrace.current('desired-slide');
    if (previousTrace.current.presented !== presentedSlide)
      logger.debug('[hero-video]', 'crossfade-start', trace);
    if (previousTrace.current.presented !== presentedSlide) {
      runtimeTrace.current('presented-slide');
      if (presentedSlide !== null) runtimeTrace.current('presentation-commit');
    }
    previousTrace.current = { current: currentSlide, presented: presentedSlide };
    logger.debug('[hero-video] mounted-count', {
      timestamp: new Date().toISOString(),
      count: sectionRef.current?.querySelectorAll('video').length ?? 0,
      current: currentSlide,
      outgoing: outgoingSlide,
      presented: presentedSlide,
      roles: videoRoleKey,
    });
  }, [videoRoleKey, currentSlide, outgoingSlide, presentedSlide, carousel.activation]);

  return (
    <section
      ref={sectionRef}
      data-desired-slide={currentSlide}
      data-presented-slide={presentedSlide ?? ''}
      data-outgoing-slide={outgoingSlide ?? ''}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="ui-hero hero-layout relative w-full shrink-0 overflow-hidden touch-pan-y"
    >
      <div className="absolute inset-0 z-0" aria-hidden="true">
        {slides.length === 0 ? (
          <div className="absolute inset-0 bg-[var(--bg)]">
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ backgroundImage: scrim }}
            />
          </div>
        ) : (
          slides.map((slide, idx) => {
            const isActive = idx === currentSlide;
            const isVisible = idx === presentedSlide;
            const videoRole = videoRoles.get(idx);
            const bgOriginUrl = slideOrigin(slide, idx);
            const slideIsVideo = usesVideo(slide);
            const bgUrl = slideIsVideo ? bgOriginUrl : resolveHeroBackgroundUrl(bgOriginUrl);
            const srcSet = slideIsVideo ? undefined : heroBackgroundSrcSet(bgOriginUrl);
            const mountMedia = idx === 0 || isActive || otherSlidesAllowed;
            return (
              <div
                key={slide.id || `hero-bg-${idx}`}
                className={`absolute inset-0 will-change-[opacity] transition-opacity ${
                  isVisible ? 'opacity-100' : 'opacity-0'
                }`}
                style={{
                  ...crossfadeStyle,
                  zIndex: isActive ? 2 : 1,
                }}
              >
                {mountMedia && (
                  <BannerMedia
                    imageUrl={bgUrl}
                    videoSourceImageUrl={bgOriginUrl}
                    mediaMode={slide.backgroundMediaMode}
                    still={staticStill(bgOriginUrl)}
                    poster={slidePoster(slide, idx)}
                    preparedVideoUrl={staticVideo(currentMedia(slideMediaUrl(slide, idx)))}
                    stillOnly={!slideIsVideo}
                    onStillSettled={idx === 0 ? () => setLeadStillSettled(true) : undefined}
                    isActive={isActive}
                    shouldLoadVideo={videoRole === 'ACTIVE'}
                    shouldPreloadVideo={videoRole === 'NEXT_PRELOAD' || videoRole === 'OUTGOING'}
                    retainVideo={retainVideos}
                    videoRole={videoRole}
                    slideIndex={idx}
                    slideId={slide.id}
                    onVideoActivationStart={
                      videoRole === 'ACTIVE'
                        ? () => {
                            setReadyVideo(null);
                            // A source/mode replacement cannot retain a presentation whose resource was replaced.
                            setCarousel((prev) => ({
                              ...prev,
                              activation: prev.activation + 1,
                              presented:
                                prev.presented === idx && prev.current === idx
                                  ? null
                                  : prev.presented,
                            }));
                          }
                        : undefined
                    }
                    onVideoReady={
                      videoRole === 'ACTIVE'
                        ? (hasVisibleMedia, failureKind) =>
                            setReadyVideo({
                              activation: carousel.activation,
                              slideId: slide.id,
                              source: bgOriginUrl,
                              hasVisibleMedia,
                              failureKind,
                            })
                        : undefined
                    }
                    mobileFocalPointX={resolveBannerFocalPoint(slide.mobileFocalPointX)}
                    className="hero-banner-media absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none"
                    srcSet={srcSet}
                    sizes="100vw"
                    fetchpriority={idx === 0 ? 'high' : 'low'}
                    decoding={isActive ? 'sync' : 'async'}
                    loading={idx === 0 ? 'eager' : 'lazy'}
                    draggable={false}
                  />
                )}
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ backgroundImage: scrim }}
                />
              </div>
            );
          })
        )}
      </div>

      {slides.length > 0 && (
        <div className="hero-stage relative z-10 w-full">
          <div className="hero-copy-shell w-full">
            <div className="hero-copy-shell-inner w-full max-w-7xl mx-auto px-6 md:px-10 lg:px-12">
              <div className="hero-copy-stack w-full max-w-[min(42rem,70vw)]">
                <div className="grid relative w-full [&>*]:col-start-1 [&>*]:row-start-1 min-w-0">
                  {slides.map((slide, idx) => {
                    const isActive = idx === presentedSlide;
                    return (
                      <div
                        key={slide.id || `hero-copy-${idx}`}
                        aria-hidden={!isActive}
                        className={`col-start-1 row-start-1 will-change-[opacity] transition-opacity ${
                          isActive
                            ? 'relative opacity-100 z-[2]'
                            : 'relative opacity-0 z-[1] pointer-events-none'
                        }`}
                        style={crossfadeStyle}
                      >
                        <div className="hero-copy space-y-3">
                          <m.span
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
                            animate={
                              isActive
                                ? { opacity: 1, y: 0 }
                                : { opacity: 0, y: shouldReduceMotion ? 0 : 10 }
                            }
                            transition={{
                              duration: shouldReduceMotion ? 0 : 0.65,
                              delay: isActive && !shouldReduceMotion ? 0.12 : 0,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="hero-copy-eyebrow text-xs font-mono font-medium uppercase tracking-[0.1em] block"
                          >
                            {language === 'en' ? slide.line1En : slide.line1Ru}
                          </m.span>
                          <m.h2
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 16 }}
                            animate={
                              isActive
                                ? { opacity: 1, y: 0 }
                                : { opacity: 0, y: shouldReduceMotion ? 0 : 16 }
                            }
                            transition={{
                              duration: shouldReduceMotion ? 0 : 0.75,
                              delay: isActive && !shouldReduceMotion ? 0.26 : 0,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="hero-copy-title text-4xl md:text-5xl lg:text-6xl font-serif font-light leading-tight tracking-tight"
                          >
                            {language === 'en' ? slide.line2En : slide.line2Ru}
                          </m.h2>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hero-actions-shell">
                  <m.div
                    initial={shouldReduceMotion ? false : { opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: shouldReduceMotion ? 0 : 0.75,
                      delay: shouldReduceMotion ? 0 : 0.42,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className="hero-actions"
                  >
                    <button
                      type="button"
                      onClick={() => onScrollToSection('coaches-grid')}
                      className="hero-cta hero-primary-cta btn-primary-hero"
                    >
                      <span>{t('startYourJourney')}</span>
                      <ArrowRight className="hero-cta-arrow w-4 h-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onScrollToSection('courses-grid')}
                      className="hero-cta hero-secondary-cta"
                    >
                      <span>{t('chooseCourse')}</span>
                      <ArrowRight className="hero-cta-arrow w-4 h-4 shrink-0" />
                    </button>
                  </m.div>
                </div>
              </div>
            </div>
          </div>

          {slides.length > 1 && (
            <div className="hero-pagination-shell md:hidden">
              <button
                type="button"
                onClick={() => setCurrentSlide((prev) => (prev + 1) % slides.length)}
                className="hero-pagination font-mono text-xs font-medium tracking-[0.2em] text-[var(--hero-ink)]/70 flex items-center gap-2 bg-transparent border-0 p-0 cursor-pointer hover:text-[var(--hero-ink)] transition-colors"
                style={{ visibility: presentedSlide === null ? 'hidden' : undefined }}
                aria-label={`${t('goToSlide')} ${(presentedSlide ?? currentSlide) + 1} / ${slides.length}`}
              >
                <span aria-hidden="true">
                  {padSlideIndex((presentedSlide ?? currentSlide) + 1)}
                </span>
                <span className="w-8 h-px bg-[var(--hero-ink)]/20" aria-hidden="true" />
                <span className="text-[var(--hero-ink)]/40" aria-hidden="true">
                  {padSlideIndex(slides.length)}
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
