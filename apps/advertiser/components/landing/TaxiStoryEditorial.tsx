"use client";

import { useEffect, useRef, useState } from "react";
import type { DemoCity } from "../../lib/landing/model";
import styles from "./taxi-scroll-story.module.css";

export type StoryProps = {
  city: DemoCity;
  brandName: string;
  onQrClick?: () => void;
};

export const scenes = [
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

/** Defer the supporting photo until its chapter approaches the viewport. */
export function ExteriorPhoto() {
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

export function StoryCabinPhoto({ brand }: { brand: string }) {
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
export function ReportMetricGuide() {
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
