"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, RefObject } from "react";
import {
  ExteriorPhoto,
  StoryCabinPhoto,
  ReportMetricGuide,
  scenes,
  type StoryProps,
} from "./TaxiStoryEditorial";
import StoryChapterArt from "./StoryChapterArt";
import styles from "./taxi-scroll-story.module.css";

const MOTION_QUERY =
  "(min-width: 901px) and (min-height: 691px) and (prefers-reduced-motion: no-preference)";

type StageComponent = ComponentType<
  StoryProps & {
    sectionRef: RefObject<HTMLElement | null>;
  }
>;

// SSR and compact/reduced-motion clients retain the full editorial sequence.
// Only an eligible browser imports the cinematic engine.
function TaxiScrollStory({ city, brandName, onQrClick }: StoryProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const [Stage, setStage] = useState<StageComponent | null>(null);
  const [failed, setFailed] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const editorialLocked = useRef(false);
  const editorialCta = useRef<HTMLAnchorElement>(null);
  const animatedFocused = useRef(false);
  const restoreEditorialFocus = useRef(false);

  useLayoutEffect(() => {
    if (Stage || !restoreEditorialFocus.current) return;
    restoreEditorialFocus.current = false;
    const link = editorialCta.current;
    const focused = document.activeElement;
    // Never override focus that moved to a different control.
    if (
      link &&
      (focused === document.body ||
        focused === document.documentElement ||
        focused === link)
    ) {
      link.focus({ preventScroll: true });
      link.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [Stage]);

  useEffect(() => {
    const media = window.matchMedia(MOTION_QUERY);
    let active = true;
    // CSS can hide the animated link before matchMedia delivers its change.
    // Track focus across that browser-generated blur, not normal navigation.
    const onFocusIn = (event: FocusEvent) => {
      animatedFocused.current =
        event.target instanceof Node &&
        !!sectionRef.current?.contains(event.target) &&
        event.target !== sectionRef.current &&
        event.target !== editorialCta.current;
    };
    const onFocusOut = (event: FocusEvent) => {
      if (media.matches || event.relatedTarget) {
        animatedFocused.current = false;
      }
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    const update = () => {
      if (editorialLocked.current) return;
      if (!media.matches) {
        if (animatedFocused.current) {
          restoreEditorialFocus.current = true;
          animatedFocused.current = false;
        }
        setStage(null);
        setFailed(false);
        return;
      }
      void import("./TaxiMotionStage")
        .then(({ default: MotionStage }) => {
          if (active && media.matches && !editorialLocked.current) {
            const section = sectionRef.current;
            // Do not replace a narrative the visitor has already reached.
            // Keep the same editorial DOM for the remainder of this visit.
            if (
              section &&
              (section.contains(document.activeElement) ||
                (window.scrollY > 0 &&
                  section.getBoundingClientRect().top < window.innerHeight))
            ) {
              editorialLocked.current = true;
              setDeferred(true);
              setFailed(false);
              return;
            }
            setStage(() => MotionStage);
            setFailed(false);
          }
        })
        .catch(() => {
          if (active && media.matches) setFailed(true);
        });
    };
    update();
    media.addEventListener("change", update);
    return () => {
      active = false;
      media.removeEventListener("change", update);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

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
      tabIndex={-1}
      ref={sectionRef}
      className={styles.section}
      data-motion-ready={Stage ? "true" : undefined}
      data-motion-unavailable={failed ? "true" : undefined}
      data-motion-deferred={deferred ? "true" : undefined}
      aria-label="De tu idea a la ciudad: recorrido publicitario ilustrativo"
    >
      {Stage && (
        <Stage
          sectionRef={sectionRef}
          city={city}
          brandName={brandName}
          onQrClick={onQrClick}
        />
      )}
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
        <a
          ref={editorialCta}
          className={styles.link}
          href="#interaccion-qr"
          onClick={onQrClick}
        >
          Ver la interacción QR <span aria-hidden="true">↗</span>
        </a>
      </div>
    </section>
  );
}

// Parent budget edits do not change the scene's props.
export default memo(TaxiScrollStory);
