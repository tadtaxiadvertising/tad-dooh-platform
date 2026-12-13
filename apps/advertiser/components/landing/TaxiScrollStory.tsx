"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  LazyMotion,
  domAnimation,
  m,
  useReducedMotion,
  useScroll,
  useTransform,
} from "framer-motion";
import { CITIES, type DemoCity } from "../../lib/landing/model";
import StoryChapterArt from "./StoryChapterArt";
import styles from "./taxi-scroll-story.module.css";

type Props = {
  city: DemoCity;
  brandName: string;
  onQrClick?: () => void;
};

const scenes = [
  {
    number: "01 / 03",
    eyebrow: "DESCUBRE OTRO LUGAR PARA TU MENSAJE",
    title: "Una ciudad que nunca deja de moverse.",
    description:
      "Mientras la ciudad avanza, tu creatividad puede acompañar los recorridos en taxis.",
  },
  {
    number: "02 / 03",
    eyebrow: "UNA PANTALLA FRENTE AL PASAJERO",
    title: "El mensaje encuentra su espacio.",
    description:
      "La pantalla va detrás del reposacabezas del copiloto y se orienta hacia las personas que viajan atrás.",
  },
  {
    number: "03 / 03",
    eyebrow: "DE LA REPRODUCCIÓN AL CONTEXTO",
    title: "Cada reproducción cuenta una parte de la historia.",
    description:
      "La telemetría puede sincronizarse al recuperar la conexión y someterse a validación. Reproducciones, impresiones estimadas y personas alcanzadas son conceptos distintos.",
  },
] as const;

/**
 * Linear clamp/interpolation for the small local scroll narrative.
 *
 * The native ViewTimeline accelerator in Motion 12.43.0 has been observed
 * returning different effective progress for each scene opacity despite the
 * public progress bar showing the correct value. Function-based transforms
 * stay synchronized to the same scrollYProgress MotionValue.
 */
function interpolateScrollProgress(
  progress: number,
  stops: readonly number[],
  values: readonly number[],
): number {
  if (progress <= stops[0]) return values[0];
  for (let index = 1; index < stops.length; index += 1) {
    if (progress <= stops[index]) {
      const fraction =
        (progress - stops[index - 1]) / (stops[index] - stops[index - 1]);
      return values[index - 1] + fraction * (values[index] - values[index - 1]);
    }
  }
  return values[values.length - 1];
}

/** Smoothstep keeps the camera, spatial reveal and report fade reversible.
 * The transition centers retain the existing chapter crossover points.
 */
function sceneBlend(progress: number, start: number, end: number): number {
  const t = interpolateScrollProgress(progress, [start, end], [0, 1]);
  return t * t * (3 - 2 * t);
}

const TAXI_TO_TABLET = [0.246, 0.406] as const;
const TABLET_TO_REPORT = [0.66, 0.81] as const;
const REPORT_HANDOFF = 0.705;
const REPORT_READY = 0.735;

/** Chapter handoffs: taxi → tablet = .326, report fully revealed at .735. */
function activeCaptionIndex(progress: number): number {
  return progress < 0.326 ? 0 : progress < 0.735 ? 1 : 2;
}

/** Defer the supporting photo until its chapter approaches the viewport. */
function ExteriorPhoto() {
  const pictureRef = useRef<HTMLPictureElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [requested, setRequested] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const picture = pictureRef.current;
    if (!picture) return;
    if (typeof IntersectionObserver === "undefined") {
      setRequested(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRequested(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(picture);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!requested) return;
    const image = imageRef.current;
    if (image?.complete && image.naturalWidth > 0) setReady(true);
  }, [requested]);

  return (
    <picture
      ref={pictureRef}
      className={styles.exteriorPhoto}
      data-exterior-photo
      data-exterior-ready={ready ? "true" : undefined}
      aria-hidden="true"
    >
      <source
        media="(max-width: 900px)"
        srcSet={requested ? "/tad-taxi-exterior-mobile-v1.webp" : undefined}
      />
      <img
        ref={imageRef}
        src={requested ? "/tad-taxi-exterior-desktop-v1.webp" : undefined}
        width={1200}
        height={675}
        alt=""
        loading="lazy"
        fetchPriority="low"
        decoding="async"
        onLoad={(event) => setReady(event.currentTarget.naturalWidth > 0)}
        onError={() => setReady(false)}
      />
    </picture>
  );
}

/** Keep the approved hero cabin geometry and its creative on one plate. */
function storyCabinRendition(
  image: HTMLImageElement,
): "desktop" | "mobile" | null {
  if (!image.complete || !image.naturalWidth) return null;
  if (image.currentSrc.endsWith("/tad-cabin-desktop-v3.webp")) return "desktop";
  if (image.currentSrc.endsWith("/tad-cabin-mobile-v3.webp")) return "mobile";
  return null;
}

function StoryCabinPhoto({ brand }: { brand: string }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [rendition, setRendition] = useState<"desktop" | "mobile" | null>(null);

  useEffect(() => {
    if (imageRef.current) setRendition(storyCabinRendition(imageRef.current));
  }, []);

  return (
    <div
      className={styles.storyCabin}
      data-story-cabin-ready={rendition ?? undefined}
      aria-hidden="true"
    >
      <div className={styles.storyCabinPlate} data-story-cabin-plate>
        <picture>
          <source
            media="(max-width: 960px)"
            srcSet="/tad-cabin-mobile-v3.webp"
          />
          <img
            ref={imageRef}
            src="/tad-cabin-desktop-v3.webp"
            width={1200}
            height={800}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(event) =>
              setRendition(storyCabinRendition(event.currentTarget))
            }
            onError={() => setRendition(null)}
          />
        </picture>
        <div
          className={styles.storyCabinAd}
          data-story-cabin-ad
          data-long-brand={brand.length > 12 ? "true" : undefined}
        >
          <span>TAD · SIMULACIÓN</span>
          <strong>{brand}</strong>
        </div>
      </div>
    </div>
  );
}

/** A qualitative report guide shared by the animated and static chapters. */
function ReportMetricGuide() {
  return (
    <dl className={styles.reportMetrics} data-report-metrics>
      <div>
        <dt>Reproducciones</dt>
        <dd>Eventos sujetos a validación.</dd>
      </div>
      <div>
        <dt>Impresiones estimadas</dt>
        <dd>Proyección según el modelo.</dd>
      </div>
      <div>
        <dt>Personas alcanzadas</dt>
        <dd>No se infieren de las reproducciones.</dd>
      </div>
    </dl>
  );
}

/**
 * Scrubbed narrative built from local art and an optional photo. This component never
 * contacts the player, telemetry API or advertiser storage.
 * Without JavaScript, on mobile, and with reduced motion, the three chapters
 * remain readable as static editorial cards.
 */
function TaxiScrollStoryContent({ city, brandName, onQrClick }: Props) {
  const sectionRef = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => setReady(true), []);

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start start", "end end"],
  });
  // Two complementary stationary masks prevent photographic double exposure.
  const taxiClip = useTransform(() => {
    const reveal = sceneBlend(scrollYProgress.get(), ...TAXI_TO_TABLET);
    return `inset(0 ${100 * reveal}% 0 0)`;
  });
  const tabletClip = useTransform(() => {
    const reveal = sceneBlend(scrollYProgress.get(), ...TAXI_TO_TABLET);
    return `inset(0 0 0 ${100 * (1 - reveal)}%)`;
  });
  // A restrained editorial edge follows the same complementary masks.
  const revealEdgeLeft = useTransform(() => {
    const reveal = sceneBlend(scrollYProgress.get(), ...TAXI_TO_TABLET);
    return `${100 * (1 - reveal)}%`;
  });
  const revealEdgeOpacity = useTransform(() => {
    const reveal = sceneBlend(scrollYProgress.get(), ...TAXI_TO_TABLET);
    return 4 * reveal * (1 - reveal);
  });
  const taxiOpacity = useTransform(() =>
    scrollYProgress.get() < TAXI_TO_TABLET[1] ? 1 : 0,
  );
  // Ease camera travel without changing the approved product framing.
  const taxiX = useTransform(() => {
    return 8 * sceneBlend(scrollYProgress.get(), 0, 0.34);
  });
  const taxiScale = useTransform(() => {
    return 1 + 0.045 * sceneBlend(scrollYProgress.get(), 0, 0.36);
  });
  const tabletOpacity = useTransform(() => {
    const progress = scrollYProgress.get();
    return progress < TAXI_TO_TABLET[0]
      ? 0
      : 1 - sceneBlend(progress, TABLET_TO_REPORT[0], REPORT_HANDOFF);
  });
  const tabletScale = useTransform(() => {
    const progress = scrollYProgress.get();
    return (
      0.97 +
      0.03 * sceneBlend(progress, 0.26, 0.44) +
      0.02 * sceneBlend(progress, 0.44, 0.66)
    );
  });
  // Fade through the neutral stage, never through the photograph. The
  // report is fully opaque when its chapter becomes active.
  const reportOpacity = useTransform(() =>
    sceneBlend(scrollYProgress.get(), REPORT_HANDOFF, REPORT_READY),
  );
  // A quiet editorial bridge fills only the neutral part of the handoff.
  // Keep the cue behind both scenes, with no additional scroll state.
  const handoffOpacity = useTransform(() => {
    const progress = scrollYProgress.get();
    const cabin = 1 - sceneBlend(progress, TABLET_TO_REPORT[0], REPORT_HANDOFF);
    const report = sceneBlend(progress, REPORT_HANDOFF, REPORT_READY);
    return sceneBlend(1 - Math.max(cabin, report), 0.75, 1);
  });
  const reportY = useTransform(() => {
    return 24 * (1 - sceneBlend(scrollYProgress.get(), ...TABLET_TO_REPORT));
  });
  // Switch captions at the spatial reveal midpoint or the report's full reveal.
  const firstCaption = useTransform(() =>
    activeCaptionIndex(scrollYProgress.get()) === 0 ? 1 : 0,
  );
  const secondCaption = useTransform(() =>
    activeCaptionIndex(scrollYProgress.get()) === 1 ? 1 : 0,
  );
  const thirdCaption = useTransform(() =>
    activeCaptionIndex(scrollYProgress.get()) === 2 ? 1 : 0,
  );
  const captions = [firstCaption, secondCaption, thirdCaption];
  const chapterLabels = ["La ciudad", "El pasajero", "Los resultados"] as const;
  const staticArtClasses = [
    styles.staticExterior,
    styles.staticCabin,
    styles.staticArtFrame,
  ];
  const displayBrand =
    brandName.trim().replace(/\s+/g, " ").slice(0, 24) || "TU MARCA";

  return (
    <section
      id="motion-story"
      ref={sectionRef}
      className={styles.section}
      data-motion-ready={ready ? "true" : undefined}
      data-reduced-motion={reducedMotion ? "true" : undefined}
      aria-label="De tu idea a la ciudad: recorrido publicitario ilustrativo"
    >
      <div className={styles.sticky}>
        <div className={styles.topline}>
          <span>TAD / EXPERIENCIA EN MOVIMIENTO</span>
          <span>
            DESLIZA PARA DESCUBRIR <span aria-hidden="true">↓</span>
          </span>
        </div>
        <div className={styles.layout}>
          <div className={styles.words}>
            <p className={styles.overline}>UNA NUEVA FORMA DE ESTAR PRESENTE</p>
            <h2 id="motion-story-title">
              De tu idea <em>a la ciudad.</em>
            </h2>
            <div className={styles.chapterWindow} aria-hidden="true">
              {scenes.map((chapter, index) => (
                <m.div
                  key={chapter.number}
                  className={styles.chapter}
                  data-story-caption={index}
                  style={{ opacity: captions[index] }}
                >
                  <span className={styles.chapterNumber}>{chapter.number}</span>
                  <p className={styles.chapterEyebrow}>{chapter.eyebrow}</p>
                  <h3>{chapter.title}</h3>
                  <p className={styles.chapterDescription}>
                    {chapter.description}
                  </p>
                </m.div>
              ))}
            </div>
            <ol className={styles.accessibleSummary}>
              {scenes.map((chapter) => (
                <li key={chapter.number}>
                  <strong>{chapter.title}</strong>
                  <p>{chapter.description}</p>
                </li>
              ))}
            </ol>
            <a
              className={styles.link}
              href="#interaccion-qr"
              onClick={onQrClick}
            >
              Ver la interacción QR <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className={styles.art} aria-hidden="true">
            <div className={styles.artGrid} />
            <div className={styles.artTop}>
              <span>IMAGEN DE REFERENCIA</span>
              <span data-story-selected-city>
                CIUDAD ELEGIDA · {CITIES[city].toUpperCase()}
              </span>
            </div>
            <m.div
              className={styles.reportHandoff}
              data-report-handoff
              style={{ opacity: handoffOpacity }}
            >
              <span>
                <svg
                  className={styles.handoffArt}
                  data-report-handoff-art
                  viewBox="0 0 144 56"
                  width="144"
                  height="56"
                  fill="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <rect
                    x="4"
                    y="10"
                    width="46"
                    height="32"
                    rx="6"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path d="M21 19L21 33L32 26Z" fill="#ffd400" />
                  <path
                    d="M59 26H84M78 20L84 26L78 32"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <rect
                    x="95"
                    y="4"
                    width="44"
                    height="48"
                    rx="6"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M105 17H129M105 27H129M105 37H121"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <rect
                    x="105"
                    y="42"
                    width="24"
                    height="3"
                    rx="1.5"
                    fill="#ffd400"
                  />
                </svg>
                De la pantalla al reporte
              </span>
            </m.div>
            <m.div
              className={styles.sceneMask}
              data-story-mask="taxi"
              style={{ clipPath: taxiClip }}
            >
              <m.div
                data-tad-stage="taxi"
                className={styles.taxiScene}
                style={{ opacity: taxiOpacity, x: taxiX, scale: taxiScale }}
              >
                <div className={styles.sun} />
                <div className={styles.route}>
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
                <div className={styles.taxi}>
                  <div className={styles.roofSign}>TAD TAXI</div>
                  <div className={styles.carWindow} />
                  <div className={styles.carDoor} />
                  <div className={styles.wheelLeft} />
                  <div className={styles.wheelRight} />
                  <div className={styles.carLight} />
                </div>
                <ExteriorPhoto />
              </m.div>
            </m.div>
            <m.div
              className={styles.sceneMask}
              data-story-mask="tablet"
              style={{ clipPath: tabletClip }}
            >
              <m.div
                data-tad-stage="tablet"
                className={styles.tabletScene}
                style={{ opacity: tabletOpacity, scale: tabletScale }}
              >
                <div className={styles.headrest} />
                <div className={styles.device}>
                  <div className={styles.deviceContent}>
                    <span>TAD · CREATIVIDAD DE EJEMPLO</span>
                    <strong>{displayBrand}</strong>
                    <p>Puede ir a su encuentro.</p>
                    <span className={styles.demoPill}>SIMULACIÓN</span>
                  </div>
                </div>
                <div className={styles.mount} />
                <StoryCabinPhoto brand={displayBrand} />
              </m.div>
            </m.div>
            <m.div
              className={styles.revealEdge}
              data-story-reveal-edge
              style={{ left: revealEdgeLeft, opacity: revealEdgeOpacity }}
            />
            <m.div
              data-tad-stage="report"
              className={styles.reportScene}
              style={{ opacity: reportOpacity, y: reportY }}
            >
              <div className={styles.reportCard}>
                <div className={styles.reportHeader}>
                  <strong>
                    TAD<span>.</span>
                  </strong>
                  <small>EJEMPLO DIDÁCTICO</small>
                </div>
                <h3>Actividad con contexto.</h3>
                <p>
                  Del contenido distribuido a la reproducción registrada y su
                  validación.
                </p>
                <ReportMetricGuide />
                <div className={styles.reportNote}>
                  SIN DATOS OPERATIVOS NI MÉTRICAS REALES
                </div>
              </div>
            </m.div>
            <m.span
              className={styles.artSceneLabel}
              data-story-art-caption="0"
              style={{ opacity: firstCaption }}
            >
              PUBLICIDAD EN MOVIMIENTO
            </m.span>
            <m.span
              className={styles.artSceneLabel}
              data-story-art-caption="1"
              style={{ opacity: secondCaption }}
            >
              PANTALLA DETRÁS DEL REPOSACABEZAS DEL COPILOTO
            </m.span>
            <div className={styles.artBottom}>
              <span>CONCEPTO VISUAL · NO REPRESENTA UNA CAMPAÑA PUBLICADA</span>
              <span>↗</span>
            </div>
          </div>
        </div>
        <div className={styles.progressTrack} aria-hidden="true">
          {chapterLabels.map((label, index) => (
            <div className={styles.progressChapter} key={label}>
              <span className={styles.progressSegment}>
                <m.span
                  data-story-progress={index}
                  style={{ opacity: captions[index] }}
                />
              </span>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </div>
      <div className={styles.staticSequence}>
        <p className={styles.overline}>TAD / EXPERIENCIA EN MOVIMIENTO</p>
        <h2 id="motion-story-title-static">
          De tu idea <em>a la ciudad.</em>
        </h2>
        {scenes.map((chapter, index) => (
          <article className={styles.staticCard} key={chapter.number}>
            <span className={styles.staticChapterLabel}>
              <strong>{chapter.number}</strong>
              <span>{chapter.eyebrow}</span>
            </span>
            <div className={styles.staticPicture} data-static-art={index}>
              <div className={staticArtClasses[index]}>
                <StoryChapterArt chapter={index} />
                {index === 0 && <ExteriorPhoto />}
                {index === 1 && <StoryCabinPhoto brand={displayBrand} />}
              </div>
              <span>
                {index === 0
                  ? "TAD · IMAGEN DE REFERENCIA"
                  : index === 1
                    ? displayBrand
                    : "TAD · ACTIVIDAD ILUSTRATIVA"}
              </span>
            </div>
            <h3>{chapter.title}</h3>
            <p>{chapter.description}</p>
            {index === 2 && (
              <>
                <ReportMetricGuide />
                <div className={styles.reportNote}>
                  SIN DATOS OPERATIVOS NI MÉTRICAS REALES
                </div>
              </>
            )}
          </article>
        ))}
        <a className={styles.link} href="#interaccion-qr" onClick={onQrClick}>
          Ver la interacción QR <span aria-hidden="true">↗</span>
        </a>
      </div>
    </section>
  );
}

// Load only the DOM animation features used by the scroll-driven scene.
// Synchronous features preserve first paint and the static SSR fallback.
function TaxiScrollStory(props: Props) {
  return (
    <LazyMotion features={domAnimation} strict>
      <TaxiScrollStoryContent {...props} />
    </LazyMotion>
  );
}

// Parent budget edits do not change the scene's props; local motion/state still updates.
export default memo(TaxiScrollStory);
