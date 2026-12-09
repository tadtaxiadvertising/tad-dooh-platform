import {
  CITIES,
  type DemoCity,
  type LandingRole,
} from "../../lib/landing/model";
import { OBJECTIVES, type DemoObjective } from "../../lib/landing/content";
import { useEffect, useRef, useState } from "react";
import styles from "./cabin-hero.module.css";

function loadedRendition(image: HTMLImageElement): "desktop" | "mobile" | null {
  if (!image.complete || !image.naturalWidth) return null;
  if (image.currentSrc.endsWith("/tad-cabin-desktop-v3.webp")) return "desktop";
  if (image.currentSrc.endsWith("/tad-cabin-mobile-v3.webp")) return "mobile";
  return null;
}

export default function CityScene({
  role = "advertiser",
  city = "sd",
  objective = "awareness",
  brandName = "",
}: {
  role?: LandingRole;
  city?: DemoCity;
  objective?: DemoObjective;
  brandName?: string;
}) {
  const photoRef = useRef<HTMLImageElement>(null);
  const [photoReady, setPhotoReady] = useState<"desktop" | "mobile" | null>(
    null,
  );
  useEffect(() => {
    if (photoRef.current) setPhotoReady(loadedRendition(photoRef.current));
  }, []);
  // Text is for this illustrative preview only: no persistence or analytics.
  const displayBrand = brandName.trim().replace(/\s+/g, " ").slice(0, 24);
  const preview = {
    awareness: {
      tag: "TU MARCA, PRESENTE",
      first: "tu marca.",
      second: "en camino.",
      note: "Una idea que acompaña el recorrido.",
    },
    launch: {
      tag: "UNA NOVEDAD",
      first: "algo nuevo.",
      second: "en la ciudad.",
      note: "Presenta lo nuevo durante el trayecto.",
    },
    local: {
      tag: "CERCA DE TU GENTE",
      first: "tu ciudad.",
      second: "tu historia.",
      note: "Conecta tu mensaje con lo local.",
    },
  }[objective];
  const scene =
    role === "driver"
      ? {
          label: "TU RECORRIDO ABRE POSIBILIDADES",
          tag: "UN NUEVO CAMINO",
          title: (
            <>
              tu taxi.
              <br />
              <em>tu recorrido.</em>
            </>
          ),
          note: (
            <>
              Participa con
              <br />
              condiciones claras.
            </>
          ),
        }
      : {
          label: "LA CIUDAD ES TU ESCENARIO",
          tag: preview.tag,
          title: (
            <>
              {displayBrand || preview.first}
              <br />
              <em>{preview.second}</em>
            </>
          ),
          note: <>{preview.note}</>,
        };
  const sceneDescription =
    role === "advertiser"
      ? "Ilustración desde el asiento trasero: tablet detrás del reposacabezas del copiloto"
      : `Ilustración de taxi y pantalla: ${scene.label.toLowerCase()}`;
  const sceneClassName =
    role === "advertiser" ? `landing-scene ${styles.cabin}` : "landing-scene";
  const sceneAriaLabel =
    sceneDescription +
    (role === "advertiser"
      ? `, ciudad elegida para la simulación: ${CITIES[city]}, imagen de referencia, objetivo ${OBJECTIVES[objective]}` +
        (displayBrand ? `, marca de ejemplo ${displayBrand}` : "")
      : "");
  const screen = (
    <div className="landing-screen">
      <div className="landing-screen-camera" />
      <div className="landing-screen-content">
        <span className="landing-screen-tag">{scene.tag}</span>
        <strong>{scene.title}</strong>
        <div className="landing-screen-footer">
          <span>
            TAD<span className="landing-brand-dot">.</span>
          </span>
          <span>PUBLICIDAD EN MOVIMIENTO ↗</span>
        </div>
      </div>
    </div>
  );
  return (
    <div
      className={sceneClassName}
      data-perspective={role}
      data-city={city}
      data-objective={role === "advertiser" ? objective : undefined}
      data-brand-custom={
        role === "advertiser" && displayBrand ? "true" : undefined
      }
      aria-label={sceneAriaLabel}
      role="img"
    >
      <div className="landing-scene-label">
        <span />{" "}
        {role === "advertiser"
          ? `CIUDAD ELEGIDA · ${CITIES[city].toUpperCase()}`
          : scene.label}
      </div>
      <div
        className={role === "advertiser" ? styles.frame : styles.legacyFrame}
        data-photo-ready={
          role === "advertiser" ? (photoReady ?? undefined) : undefined
        }
      >
        {role === "advertiser" ? (
          <div aria-hidden="true" data-cabin-illustration>
            <div className={styles.window} />
            <div className={styles.seat} />
            <div className={styles.passenger} />
            <picture className={styles.photo}>
              <source
                media="(max-width: 960px)"
                srcSet="/tad-cabin-mobile-v3.webp"
              />
              <img
                ref={photoRef}
                data-cabin-photo
                src="/tad-cabin-desktop-v3.webp"
                width={1200}
                height={800}
                alt=""
                loading="eager"
                fetchPriority="high"
                onLoad={(event) =>
                  setPhotoReady(loadedRendition(event.currentTarget))
                }
                onError={() => setPhotoReady(null)}
              />
            </picture>
          </div>
        ) : (
          <div className="landing-scene-grid" />
        )}
        {role === "driver" && (
          <>
            <div className="landing-orbit landing-orbit-one" />
            <div className="landing-orbit landing-orbit-two" />
            <div className="landing-road">
              <span />
              <span />
              <span />
            </div>
            <div className="landing-taxi">
              <div className="landing-taxi-roof">TAXI</div>
              <div className="landing-taxi-window" />
              <div className="landing-taxi-door" />
              <div className="landing-wheel landing-wheel-left" />
              <div className="landing-wheel landing-wheel-right" />
            </div>
          </>
        )}
        {screen}
      </div>
      <div className="landing-scene-note">
        <span>{role === "advertiser" ? "01" : "02"} /</span>
        {scene.note}
      </div>
      <span className="landing-scene-caption">
        {role === "advertiser"
          ? "IMAGEN DE REFERENCIA · NO REPRESENTA UNA CAMPAÑA PUBLICADA"
          : "VISTA CONCEPTUAL · NO REPRESENTA UNA CAMPAÑA PUBLICADA"}
      </span>
    </div>
  );
}
