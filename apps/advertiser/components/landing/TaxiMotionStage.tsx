"use client";

import type { RefObject } from "react";
import {
  LazyMotion,
  domAnimation,
  m,
  useScroll,
  useTransform,
} from "framer-motion";
import { CITIES } from "../../lib/landing/model";
import {
  ExteriorPhoto,
  StoryCabinPhoto,
  ReportMetricGuide,
  scenes,
  type StoryProps,
} from "./TaxiStoryEditorial";
import styles from "./taxi-scroll-story.module.css";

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

type StageProps = StoryProps & {
  sectionRef: RefObject<HTMLElement | null>;
};

function TaxiMotionContent({
  sectionRef,
  city,
  brandName,
  onQrClick,
}: StageProps) {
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
  const displayBrand =
    brandName.trim().replace(/\s+/g, " ").slice(0, 24) || "TU MARCA";

  return (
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
  );
}

export default function TaxiMotionStage(props: StageProps) {
  return (
    <LazyMotion features={domAnimation} strict>
      <TaxiMotionContent {...props} />
    </LazyMotion>
  );
}
