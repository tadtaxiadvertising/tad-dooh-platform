"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./creative-preview.module.css";

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16_000_000;
const MAX_VIDEO_EDGE = 4096;
const MAX_VIDEO_PIXELS = 4096 * 2160;
const MAX_JPEG_HEADER_BYTES = 256 * 1024;
const TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/webm",
]);
type Selection = { file: File };
type Preview = {
  selection: Selection;
  url: string;
  type: "image" | "video";
  name: string;
};

type CreativePreviewProps = {
  onSimulatorClick?: () => void;
};

function cabinRendition(image: HTMLImageElement): "desktop" | "mobile" | null {
  if (!image.complete || !image.naturalWidth) return null;
  if (image.currentSrc.endsWith("/tad-cabin-desktop-v3.webp")) return "desktop";
  if (image.currentSrc.endsWith("/tad-cabin-mobile-v3.webp")) return "mobile";
  return null;
}

// PNG signature, first IHDR chunk length/type, and unsigned dimensions.
// This is a bounded metadata check, not complete validation of the image.
function pngExceedsPixelBudget(header: ArrayBuffer): boolean {
  if (header.byteLength < 24) return false;
  const view = new DataView(header);
  if (
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== 0x49484452
  )
    return false;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > Math.floor(MAX_IMAGE_PIXELS / width);
}

// RFC 9649 / RFC 6386: dimensions in the first VP8X, VP8L or VP8 chunk.
// Unknown or incomplete metadata remains the native decoder's responsibility.
function webpExceedsPixelBudget(header: ArrayBuffer): boolean {
  if (header.byteLength < 20) return false;
  const view = new DataView(header);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250)
    return false;
  const chunk = view.getUint32(12);
  const size = view.getUint32(16, true);
  if (view.getUint32(4, true) < 12 + size + (size % 2)) return false;

  let width: number;
  let height: number;
  if (chunk === 0x56503858 && size === 10 && header.byteLength >= 30) {
    // VP8X canvas dimensions are stored as 24-bit little-endian minus one.
    const read24 = (offset: number) =>
      view.getUint8(offset) + 256 * view.getUint16(offset + 1, true);
    width = read24(24) + 1;
    height = read24(27) + 1;
  } else if (
    chunk === 0x5650384c &&
    size >= 5 &&
    header.byteLength >= 25 &&
    view.getUint8(20) === 0x2f
  ) {
    // VP8L: 14-bit width and height minus one, followed by alpha/version bits.
    const bits = view.getUint32(21, true);
    if (bits >>> 29 !== 0) return false;
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (
    chunk === 0x56503820 &&
    size >= 10 &&
    header.byteLength >= 30 &&
    (view.getUint8(20) & 1) === 0 &&
    view.getUint8(23) === 0x9d &&
    view.getUint16(24) === 0x012a
  ) {
    // VP8 key frame: 14-bit dimensions, excluding scaling bits.
    width = view.getUint16(26, true) & 0x3fff;
    height = view.getUint16(28, true) & 0x3fff;
  } else {
    return false;
  }
  return width > 0 && height > Math.floor(MAX_IMAGE_PIXELS / width);
}

// ITU-T T.81: walk marker segments until a Start of Frame (SOF).
// A truncated prefix or unknown layout is not proof of invalid content.
function jpegExceedsPixelBudget(header: ArrayBuffer): boolean {
  const view = new DataView(header);
  if (view.byteLength < 2 || view.getUint16(0) !== 0xffd8) return false;
  let offset = 2;
  while (offset < view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) return false;
    // Marker fill bytes are legal before the marker code.
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset >= view.byteLength) return false;
    const marker = view.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9 || marker === 0x00) return false;
    if (marker === 0x01) continue;
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return false;
    if (offset + 2 > view.byteLength) return false;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) return false;
    // SOF0/1/2 and other SOF markers; exclude DHT, JPG and DAC.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (length < 8) return false;
      const components = view.getUint8(offset + 7);
      if (!components || length !== 8 + 3 * components) return false;
      const height = view.getUint16(offset + 3);
      const width = view.getUint16(offset + 5);
      return width > 0 && height > Math.floor(MAX_IMAGE_PIXELS / width);
    }
    offset += length;
  }
  return false;
}

// Intrinsic display dimensions from the native video element.
// This playback budget does not bound initial decoder allocations.
function videoExceedsPixelBudget(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  return (
    width > MAX_VIDEO_EDGE ||
    height > MAX_VIDEO_EDGE ||
    height > Math.floor(MAX_VIDEO_PIXELS / width)
  );
}

export default function CreativePreview({
  onSimulatorClick,
}: CreativePreviewProps) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  // Remove the old element in the selection commit, before effect cleanup.
  const media = preview?.selection === selection ? preview : null;
  const [error, setError] = useState("");
  const [fit, setFit] = useState<"contain" | "cover">("contain");
  const [dragging, setDragging] = useState(false);
  const activeSelection = useRef<Selection | null>(null);
  const activeUrl = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const cabinRef = useRef<HTMLImageElement>(null);
  const [rendition, setRendition] = useState<"desktop" | "mobile" | null>(null);

  useEffect(() => {
    if (cabinRef.current) setRendition(cabinRendition(cabinRef.current));
  }, []);

  useEffect(() => {
    if (!selection || selection !== activeSelection.current) {
      setPreview(null);
      return;
    }
    // Allocate only for a committed, still-current selection.
    const file = selection.file;
    let cancelled = false;
    let url: string | null = null;

    const prepare = async () => {
      try {
        // Inspect all accepted files by signature, not their declared MIME.
        const header = await file.slice(0, 30).arrayBuffer();
        if (cancelled || activeSelection.current !== selection) return;
        let oversizedFormat = pngExceedsPixelBudget(header)
          ? "PNG"
          : webpExceedsPixelBudget(header)
            ? "WebP"
            : null;
        if (
          !oversizedFormat &&
          header.byteLength >= 2 &&
          new DataView(header).getUint16(0) === 0xffd8
        ) {
          const jpegHeader = await file
            .slice(0, MAX_JPEG_HEADER_BYTES)
            .arrayBuffer();
          if (cancelled || activeSelection.current !== selection) return;
          if (jpegExceedsPixelBudget(jpegHeader)) oversizedFormat = "JPEG";
        }
        if (oversizedFormat) {
          activeSelection.current = null;
          setSelection(null);
          setError(
            `La imagen ${oversizedFormat} supera el límite de 16 megapíxeles.`,
          );
          return;
        }
        url = URL.createObjectURL(file);
        activeUrl.current = url;
        setPreview({
          selection,
          url,
          type: file.type.startsWith("video/") ? "video" : "image",
          name: file.name,
        });
      } catch {
        if (cancelled || activeSelection.current !== selection) return;
        activeSelection.current = null;
        setSelection(null);
        setError("No se pudo leer el archivo. Selecciónalo de nuevo.");
      }
    };
    void prepare();
    return () => {
      cancelled = true;
      if (url) {
        if (activeUrl.current === url) activeUrl.current = null;
        URL.revokeObjectURL(url);
      }
    };
  }, [selection]);

  function replaceSelection(next: Selection | null) {
    activeSelection.current = next;
    setSelection(next);
  }

  function choose(file?: File) {
    if (!file) return;
    // Reset even on rejection so the same file can be selected again.
    if (input.current) input.current.value = "";
    setError("");
    if (!TYPES.has(file.type)) {
      replaceSelection(null);
      setError("Formato no admitido. Selecciona JPG, PNG, WebP, MP4 o WebM.");
      return;
    }
    if (file.size === 0 || file.size > MAX_BYTES) {
      replaceSelection(null);
      setError("Selecciona un archivo de hasta 30 MB que no esté vacío.");
      return;
    }
    // This only validates browser-provided metadata; server-side validation remains mandatory.
    replaceSelection({ file });
    setFit("contain");
  }

  function failPreview(failed: Preview, message: string) {
    // A delayed error from a superseded element must not clear its replacement.
    if (
      activeSelection.current !== failed.selection ||
      activeUrl.current !== failed.url
    )
      return;
    replaceSelection(null);
    setError(message);
  }

  function checkVideoDimensions(current: Preview, video: HTMLVideoElement) {
    if (
      activeSelection.current !== current.selection ||
      activeUrl.current !== current.url
    )
      return;
    if (videoExceedsPixelBudget(video.videoWidth, video.videoHeight)) {
      video.pause();
      failPreview(
        current,
        "El video supera el límite de resolución (8,85 MP y 4096 px por lado).",
      );
    }
  }

  function clear() {
    replaceSelection(null);
    setError("");
    if (input.current) {
      input.current.value = "";
      input.current.focus();
    }
  }

  return (
    <section
      className={styles.section}
      aria-labelledby="creative-preview-title"
    >
      <div className={styles.intro}>
        <p className={styles.eyebrow}>
          ESTUDIO CREATIVO · DEMOSTRACIÓN GRATUITA
        </p>
        <h2 id="creative-preview-title" tabIndex={-1}>
          Tu marca, <span>en el recorrido.</span>
        </h2>
        <p>
          Sube una imagen o video y descubre cómo se vería en una pantalla TAD
          frente al pasajero. Sin registro y sin enviar el archivo a nuestros
          servidores.
        </p>
      </div>
      <div className={styles.layout}>
        <div className={styles.stage}>
          <div className={styles.stageHeader}>
            <span className={styles.liveDot} /> VISTA PREVIA EN EL TAXI{" "}
            <span>
              {media?.type === "video"
                ? "VIDEO · VISTA AMPLIADA"
                : "COMPOSICIÓN ILUSTRATIVA"}
            </span>
          </div>
          <div
            className={styles.cabin}
            data-creative-cabin
            data-creative-rendition={rendition ?? undefined}
            data-creative-media={media?.type ?? "empty"}
          >
            <picture className={styles.cabinPhoto} aria-hidden="true">
              <source
                media="(max-width: 960px)"
                srcSet="/tad-cabin-mobile-v3.webp"
              />
              <img
                ref={cabinRef}
                src="/tad-cabin-desktop-v3.webp"
                width={1200}
                height={800}
                alt=""
                loading="lazy"
                decoding="async"
                onLoad={(event) =>
                  setRendition(cabinRendition(event.currentTarget))
                }
                onError={() => setRendition(null)}
              />
            </picture>
            <div className={styles.headrest} aria-hidden="true" />
            <div className={styles.screen} data-creative-screen>
              {media?.type === "image" ? (
                <img
                  key={media.url}
                  src={media.url}
                  alt="Vista previa de la creatividad seleccionada"
                  style={{ objectFit: fit }}
                  onLoad={(event) => {
                    const { naturalWidth, naturalHeight } =
                      event.currentTarget;
                    if (
                      naturalWidth > 0 &&
                      naturalHeight > Math.floor(MAX_IMAGE_PIXELS / naturalWidth)
                    ) {
                      failPreview(
                        media,
                        "La imagen supera el límite de 16 megapíxeles.",
                      );
                    }
                  }}
                  onError={() =>
                    failPreview(
                      media,
                      "El navegador no pudo abrir esta imagen. Comprueba el archivo o prueba otro.",
                    )
                  }
                />
              ) : media?.type === "video" ? (
                <video
                  key={media.url}
                  src={media.url}
                  controls
                  playsInline
                  preload="metadata"
                  aria-label="Reproducir video de prueba"
                  style={{ objectFit: fit }}
                  onLoadedMetadata={(event) =>
                    checkVideoDimensions(media, event.currentTarget)
                  }
                  onResize={(event) =>
                    checkVideoDimensions(media, event.currentTarget)
                  }
                  onError={() =>
                    failPreview(
                      media,
                      "El navegador no pudo reproducir este video. Comprueba el códec o prueba otro archivo.",
                    )
                  }
                />
              ) : (
                <div className={styles.placeholder}>
                  <strong>
                    TAD<span>▶</span>
                  </strong>
                  <small>Tu anuncio puede estar aquí</small>
                </div>
              )}
            </div>
            <div className={styles.mount} aria-hidden="true" />
          </div>
          <p className={styles.stageCaption}>
            Pantalla instalada detrás del reposacabezas del copiloto, orientada
            hacia los pasajeros. Composición de referencia, no una instalación
            real.
            {media?.type === "video" &&
              " El video se muestra ampliado para facilitar su reproducción."}
          </p>
        </div>
        <div className={styles.editor}>
          <div className={styles.step}>01 / SUBE TU CREATIVIDAD</div>
          <h3>Haz la prueba con tu anuncio.</h3>
          <p>
            Elige el archivo que deseas mostrar. Podrás ajustar su encuadre
            antes de continuar.
          </p>
          <div
            className={styles.dropzone}
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              choose(e.dataTransfer.files[0]);
            }}
          >
            <label htmlFor="creative-preview-file">
              Seleccionar imagen o video
            </label>
            <input
              id="creative-preview-file"
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
              onChange={(e) => choose(e.target.files?.[0])}
              aria-describedby="creative-preview-help"
            />
            <small id="creative-preview-help">
              También puedes arrastrar un archivo aquí. JPG, PNG, WebP, MP4 o
              WebM · Máximo 30 MB · Imágenes hasta 16 megapíxeles. Videos hasta
              8,85 MP (máximo 4096 px por lado).
            </small>
          </div>
          <p role="status" className={styles.selectionStatus}>
            {media
              ? "Archivo seleccionado."
              : selection
                ? "Preparando vista previa."
                : "Ningún archivo seleccionado."}
          </p>
          {selection && (
            <div className={styles.selected}>
              <span title={selection.file.name}>{selection.file.name}</span>
              <button type="button" onClick={clear}>
                Quitar
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <div className={styles.step}>02 / AJUSTA LA PRESENTACIÓN</div>
          <div
            className={styles.fitControls}
            role="group"
            aria-label="Encuadre de la creatividad"
          >
            <button
              type="button"
              disabled={!media}
              aria-pressed={media !== null && fit === "contain"}
              onClick={() => setFit("contain")}
            >
              Mostrar completa
            </button>
            <button
              type="button"
              disabled={!media}
              aria-pressed={media !== null && fit === "cover"}
              onClick={() => setFit("cover")}
            >
              Llenar pantalla
            </button>
          </div>
          <p className={styles.privacy}>
            Tu archivo permanece en este navegador. Esta prueba no crea una
            campaña, no confirma inventario ni garantiza compatibilidad con el
            reproductor final.
          </p>
          <a
            className={styles.cta}
            href="#experiencia"
            onClick={onSimulatorClick}
          >
            Calcular mi campaña <span aria-hidden="true">↗</span>
          </a>
        </div>
      </div>
    </section>
  );
}
