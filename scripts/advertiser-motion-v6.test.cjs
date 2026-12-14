const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

const landing = read("apps/advertiser/components/landing/LandingPage.tsx");
const shell = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
const stage = read("apps/advertiser/components/landing/TaxiMotionStage.tsx");
const editorial = read("apps/advertiser/components/landing/TaxiStoryEditorial.tsx");
const story = [shell, stage, editorial].join("\n");
const storyCss = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
const css = read("apps/advertiser/components/landing/landing.module.css");

test("advertiser motion narrative is connected to its public landing without replacing campaign logic", () => {
  assert.match(landing, /<TaxiScrollStory\s+city=\{city\}\s+brandName=\{brandName\}\s+onQrClick=\{trackCinematicQrClick\}\s*\/>/);
  assert.match(landing, /<CreativePreview\s+onSimulatorClick=\{\(\) => cta\("advertiser_lab", "creative_studio"\)\}\s*\/>/);
  assert.match(landing, /<CampaignJourney/);
  assert.match(landing, /function trackCinematicQrClick\(\)\s*\{\s*cta\("campaign_qr", "cinematic_story"\);\s*\}/);
  assert.match(story, /export default memo\(TaxiScrollStory\);/);
  assert.match(landing, /href="#motion-story"/);
  assert.match(story, /id="motion-story"/);
  assert.equal((story.match(/href="#interaccion-qr"/g) || []).length, 2);
  assert.equal((story.match(/href="#interaccion-qr"\s+onClick=\{onQrClick\}/g) || []).length, 2);
  assert.equal((story.match(/Ver la interacción QR/g) || []).length, 2);
  assert.doesNotMatch(story, /href="#creative-preview-title"/);
  assert.match(landing, /estimateCampaignDetailed\(config\)/);
  assert.match(landing, /setIncludeProduction\] = useState\(false\)/);
});

test("motion scrub includes reversible stages and a non-pinned reduced-motion fallback", () => {
  assert.match(story, /useScroll\(/);
  assert.match(story, /useTransform\(/);
  assert.match(shell, /\(prefers-reduced-motion: no-preference\)/);
  assert.match(shell, /if \(!media.matches\) \{[\s\S]*?setStage\(null\);/);
  assert.doesNotMatch(shell, /from "framer-motion"/);
  assert.match(story, /offset: \["start start", "end end"\]/);
  assert.match(shell, /media.addEventListener\("change", update\)/);
  assert.match(story, /className=\{styles\.staticSequence\}/);
  assert.match(shell, /data-motion-ready=\{Stage \? "true" : undefined\}/);
  assert.match(storyCss, /section:not\(\[data-motion-ready/);
  assert.match(storyCss, /position:sticky/);
  assert.match(storyCss, /@media\(max-width:900px\),\(max-height:690px\)/);
  assert.match(storyCss, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(storyCss, /\.sticky\{display:none\}/);
  assert.doesNotMatch(story, /preventDefault\(|onWheel=|window\.addEventListener/);
});

test("all cinematic stage/caption visual transforms derive from the same JS scroll value", () => {
  // A native ViewTimeline mapping previously painted taxi and report with
  // wrong opacities while the shared progress indicator showed 92%.
  assert.match(story, /function interpolateScrollProgress\(/);
  assert.match(story, /scrollYProgress\.get\(\)/);
  for (const name of [
    "taxiOpacity", "taxiClip", "tabletClip", "taxiX", "taxiScale", "tabletOpacity", "tabletScale",
    "reportOpacity", "reportY", "firstCaption", "secondCaption", "thirdCaption",
  ]) {
    assert.ok(
      new RegExp("const " + name + " = useTransform\\(\\s*\\(\\) =>").test(story),
      name + " must be sampled with the function-based transform",
    );
  }
  assert.match(story, /const TAXI_TO_TABLET = \[0\.246, 0\.406\] as const/);
  assert.match(story, /const TABLET_TO_REPORT = \[0\.66, 0\.81\] as const/);
  assert.match(story, /scrollYProgress\.get\(\) < TAXI_TO_TABLET\[1\] \? 1 : 0/);
  assert.match(story, /const REPORT_HANDOFF = 0\.705;/);
  assert.match(story, /const REPORT_READY = 0\.735;/);
  assert.match(story, /progress < TAXI_TO_TABLET\[0\]\s*\? 0\s*: 1 - sceneBlend\(progress, TABLET_TO_REPORT\[0\], REPORT_HANDOFF\)/);
  assert.match(story, /data-story-mask="taxi"\s*style=\{\{ clipPath: taxiClip \}\}/);
  assert.match(story, /data-story-mask="tablet"\s*style=\{\{ clipPath: tabletClip \}\}/);
  assert.match(story, /const reportOpacity = useTransform\(\(\) =>\s*sceneBlend\(scrollYProgress\.get\(\), REPORT_HANDOFF, REPORT_READY\)/);
  assert.match(story, /return 24 \* \(1 - sceneBlend\(scrollYProgress\.get\(\), \.\.\.TABLET_TO_REPORT\)\)/);
  assert.match(story, /return t \* t \* \(3 - 2 \* t\)/);
});

test("cinematic caption transforms select exactly one chapter without overlapping text", () => {
  assert.match(story, /function activeCaptionIndex\(progress: number\): number/);
  for (const [name, index] of [["firstCaption", 0], ["secondCaption", 1], ["thirdCaption", 2]]) {
    assert.ok(story.includes(
      "const " + name + " = useTransform(() =>\n    activeCaptionIndex(scrollYProgress.get()) === " + index + " ? 1 : 0,"
    ), name + " must select the exclusive chapter using shared scroll progress");
  }
  assert.match(story, /data-story-caption=\{index\}/);
});

test("hero entrance keeps no-JS headings opaque from the first frame", () => {
  const entry = css.match(/@keyframes advertiserHeroIn\s*\{([\s\S]*?)\n\}/)?.[1];
  assert.ok(entry, "The cinematic hero entrance should remain defined.");
  assert.doesNotMatch(entry, /opacity\s*:/, "The entrance must not hide SSR/no-JS text.");
  assert.match(entry, /translate3d\(0, 24px, 0\)/);
  assert.match(entry, /translate3d\(0, 0, 0\)/);
});

test("white page style remains scoped to the landing, keeping CTA and legible form controls", () => {
  assert.match(css, /Advertiser Motion V6/);
  assert.match(css, /background: #ffffff;/);
  assert.match(css, /\.landing :global\(\.landing-campaign-panel\)/);
  assert.match(css, /\.landing :global\(\.landing-hero-cities button\[aria-pressed="true"\]\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(storyCss, /url\(\s*https?:\/\//);
  assert.doesNotMatch(story, /fetch\(|navigator\.sendBeacon\(|localStorage|sessionStorage/);
});

test("report chapter explains three different metrics in animated and static layouts", () => {
  assert.equal((story.match(/<ReportMetricGuide \/>/g) || []).length, 2);
  for (const [label, description] of [
    ["Reproducciones", "Eventos sujetos a validación."],
    ["Impresiones estimadas", "Proyección según el modelo."],
    ["Personas alcanzadas", "No se infieren de las reproducciones."],
  ]) {
    assert.ok(story.includes("<dt>" + label + "</dt>"));
    assert.ok(story.includes("<dd>" + description + "</dd>"));
  }
  assert.match(story, /<dl className=\{styles\.reportMetrics\} data-report-metrics>/);
  assert.equal((story.match(/SIN DATOS OPERATIVOS NI MÉTRICAS REALES/g) || []).length, 2);
  assert.doesNotMatch(story, /styles\.progressRail/);
});

test("narrative does not convert illustrative telemetry into guaranteed exposure", () => {
  for (const exact of [
    "SIN DATOS OPERATIVOS NI MÉTRICAS REALES",
    "Reproducciones, impresiones estimadas y personas alcanzadas son conceptos distintos",
    "SIN DATOS OPERATIVOS",
  ]) {
    assert.ok(story.includes(exact), "Expected educational disclosure: " + exact);
  }
  assert.doesNotMatch(story, /retorno garantizado|impresiones verificadas|usuarios alcanzados: [0-9]/i);
});


test("animated opacity layers are not read as three simultaneous screen-reader chapters", () => {
  assert.match(story, /className=\{styles\.chapterWindow\}[\s\S]*?aria-hidden="true"/);
  assert.match(story, /className=\{styles\.accessibleSummary\}/);
  assert.match(story, /<li key=\{chapter\.number\}>/);
  assert.match(story, /aria-label="De tu idea a la ciudad: recorrido publicitario ilustrativo"/);
  for (const stage of ["taxi", "tablet", "report"]) {
    assert.ok(story.includes('data-tad-stage="' + stage + '"'), stage + " QA marker absent");
  }
});

function rgb(hex) {
  return hex.match(/[a-f0-9]{2}/ig).map(value => parseInt(value, 16) / 255);
}
function brightness(hex) {
  const [r, g, b] = rgb(hex).map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(foreground, background) {
  const a = brightness(foreground);
  const b = brightness(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("white editorial text tones meet WCAG AA contrast", () => {
  const values = [
    ["motion headline accent", "#171717", "#ffffff", 4.5],
    ["motion chapter numbers", "#525252", "#ffffff", 4.5],
    ["static cards' chapter labels", "#525252", "#f5f5f2", 4.5],
    ["hero small-step counters", "#171717", "#ffffff", 4.5],
    ["creative studio body", "#5e5e56", "#f7f7f2", 4.5],
    ["hero product heading", "#171717", "#ffffff", 4.5],
    ["selected city and login hover", "#171717", "#ffd400", 4.5],
    ["dark closing focus", "#ffd400", "#141414", 3],
    ["simulator total", "#171717", "#ffffff", 4.5],
  ];
  for (const [label, foreground, background, minimum] of values) {
    assert.ok(contrast(foreground, background) >= minimum,
      label + " must be at least " + minimum + ":1");
  }
  assert.match(css, /h1 > span\) \{ color: #171717; \}/);
  assert.match(storyCss, /\.staticCard > span \{ color: #525252; \}/);
  assert.match(storyCss, /\.sticky \{ top: 90px; height: calc\(100svh - 90px\); min-height: 0; \}/);
  assert.match(storyCss, /\.section \{ scroll-margin-top: 110px; \}/);
  assert.match(storyCss, /@media \(max-width: 900px\) \{\s*\.section \{ scroll-margin-top: 78px; \}\s*\}/);
});

test("exterior photography keeps local lazy assets and original art fallback", () => {
  const middleware = read("apps/advertiser/middleware.ts");
  for (const name of ["tad-taxi-exterior-desktop-v1.webp", "tad-taxi-exterior-mobile-v1.webp"]) {
    const bytes = fs.readFileSync(path.join(root, "apps/advertiser/public", name));
    assert.ok(bytes.length <= 150 * 1024, name + " exceeds supporting art budget");
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    assert.ok(story.includes("/" + name));
    assert.ok(middleware.includes('"/' + name + '"'));
  }
  assert.match(story, /loading="lazy"/);
  assert.match(story, /new IntersectionObserver\(/);
  assert.match(story, /rootMargin: "200px 0px"/);
  assert.match(story, /srcSet=\{requested \? "\/tad-taxi-exterior-mobile-v1\.webp" : undefined\}/);
  assert.match(story, /src=\{requested \? "\/tad-taxi-exterior-desktop-v1\.webp" : undefined\}/);
  assert.match(story, /fetchPriority="low"/);
  assert.match(story, /onError=\{\(\) => setReady\(false\)\}/);
  assert.match(story, /<StoryChapterArt chapter=\{index\} \/>/);
  assert.match(storyCss, /\.exteriorPhoto\[data-exterior-ready="true"\] \{ visibility: visible; \}/);
  assert.match(storyCss, /object-fit: contain/);
});

test("reference photography is distinguished from the selected campaign city", () => {
  const hero = read("apps/advertiser/components/landing/CityScene.tsx");
  assert.match(hero, /CIUDAD ELEGIDA · \$\{CITIES\[city\]\.toUpperCase\(\)\}/);
  assert.match(hero, /IMAGEN DE REFERENCIA · NO REPRESENTA UNA CAMPAÑA PUBLICADA/);
  assert.match(story, /<span>IMAGEN DE REFERENCIA<\/span>/);
  assert.match(story, /data-story-selected-city>\s*CIUDAD ELEGIDA · \{CITIES\[city\]\.toUpperCase\(\)\}/);
  assert.match(story, /TAD · IMAGEN DE REFERENCIA/);
});

test("narrative cabin reuses hero V3 assets and measured screen geometry", () => {
  const heroCss = read("apps/advertiser/components/landing/cabin-hero.module.css");
  for (const name of ["tad-cabin-desktop-v3.webp", "tad-cabin-mobile-v3.webp"]) {
    assert.ok(story.includes("/" + name));
    assert.ok(fs.statSync(path.join(root, "apps/advertiser/public", name)).size <= 200 * 1024);
  }
  for (const rendition of ["desktop", "mobile"]) {
    for (const axis of ["x", "y", "w", "h"]) {
      const coordinate = "var(--tad-cabin-" + rendition + "-" + axis + ")";
      assert.ok(heroCss.includes(coordinate) && storyCss.includes(coordinate), coordinate);
    }
  }
  assert.equal((story.match(/<StoryCabinPhoto brand=\{displayBrand\} \/>/g) || []).length, 2);
  assert.match(story, /onError=\{\(\) => setRendition\(null\)\}/);
  assert.match(storyCss, /storyCabin\[data-story-cabin-ready="desktop"\] \{ visibility: visible; \}/);
  assert.match(storyCss, /storyCabin\[data-story-cabin-ready="mobile"\] \{ visibility: visible; \}/);
  assert.match(story, /<div className=\{styles\.headrest\} \/>/);
  assert.match(story, /<StoryChapterArt chapter=\{index\} \/>/);
});

test("all four V3 cabin scenes preserve each calibrated coordinate for both renditions", () => {
  const axes = ["x", "y", "w", "h"];
  const expected = {
    desktop: ["44.53665284%", "17.21991701%", "29.66804979%", "27.07468880%"],
    mobile: ["20.44444444%", "18.44444444%", "47.66666667%", "29%"],
  };
  const scope = css.match(/^\.landing\s*\{([^{}]+)\}/);
  assert.ok(scope, "Calibration must be defined on the landing root");
  for (const rendition of ["desktop", "mobile"]) {
    for (const [index, axis] of axes.entries()) {
      const token = "--tad-cabin-" + rendition + "-" + axis;
      const declarations = [...css.matchAll(new RegExp(token + "\\s*:\\s*([^;{}]+);", "g"))];
      assert.equal(declarations.length, 1, token + " single source");
      assert.equal(declarations[0][1].trim(), expected[rendition][index], token + " approved value");
      assert.ok(scope[1].includes(declarations[0][0]), token + " root scope");
    }
  }
  const desktop = axes.map(axis => "var(--tad-cabin-desktop-" + axis + ")");
  const mobile = axes.map(axis => "var(--tad-cabin-mobile-" + axis + ")");
  const base = "apps/advertiser/components/landing/";
  const cases = [
    ["cabin-hero.module.css", /\.frame\[data-photo-ready="desktop"\]\s*\{([^{}]+)\}/g,
      /\.frame\[data-photo-ready="mobile"\]\s*\{([^{}]+)\}/g, ["--screen-x", "--screen-y", "--screen-w", "--screen-h"]],
    ["creative-preview.module.css", /\.cabin\[data-creative-rendition="desktop"\]:not\(\[data-creative-media="video"\]\)\s*\{([^{}]+)\}/g,
      /\.cabin\[data-creative-rendition="mobile"\]:not\(\[data-creative-media="video"\]\)\s*\{([^{}]+)\}/g, ["--creative-x", "--creative-y", "--creative-w", "--creative-h"]],
    ["taxi-scroll-story.module.css", /\.storyCabinAd\s*\{([^{}]+)\}/g,
      null, ["left", "top", "width", "height"]],
    ["passenger-qr-story.module.css", /\.editorialAd\s*\{([^{}]+)\}/g,
      null, ["left", "top", "width", "height"]],
  ];
  const coordinates = (body, properties) => properties.map(property => {
    const declarations = body.split(";").map(value => value.trim());
    const matches = declarations.filter(value => value.split(":")[0].trim() === property);
    assert.equal(matches.length, 1, "Exactly one declaration for " + property);
    return matches[0].slice(matches[0].indexOf(":") + 1).trim();
  });
  for (const [file, desktopRule, mobileRule, properties] of cases) {
    const source = read(base + file);
    const first = [...source.matchAll(desktopRule)];
    const second = mobileRule ? [...source.matchAll(mobileRule)] : first;
    if (mobileRule) {
      // The creative studio repeats its selector for layout, not coordinates.
      const calibrated = matches => matches.filter(match => match[1].includes(properties[0] + ":"));
      assert.equal(calibrated(first).length, 1, file + " desktop calibration");
      assert.equal(calibrated(second).length, 1, file + " mobile calibration");
      assert.deepEqual(coordinates(calibrated(first)[0][1], properties), desktop, file + " desktop");
      assert.deepEqual(coordinates(calibrated(second)[0][1], properties), mobile, file + " mobile");
    } else {
      const calibrated = first.filter(match => match[1].split(";").some(value => value.trim().startsWith("left:")));
      assert.equal(calibrated.length, 2, file + " desktop and mobile calibration");
      assert.deepEqual(coordinates(calibrated[0][1], properties), desktop, file + " desktop");
      assert.deepEqual(coordinates(calibrated[1][1], properties), mobile, file + " mobile");
    }
  }
});

test("cinematic narrative leads into QR before the optional creative studio and calculator", () => {
  const qr = read("apps/advertiser/components/landing/PassengerQrStory.tsx");
  const studio = read("apps/advertiser/components/landing/CreativePreview.tsx");
  const ordered = ["<TaxiScrollStory", "<PassengerQrStory", "<CreativePreview", "<CampaignJourney", 'id="experiencia"'];
  let previous = -1;
  for (const marker of ordered) {
    const index = landing.indexOf(marker);
    assert.ok(index > previous, marker + " must follow the preceding stage");
    previous = index;
  }
  assert.match(qr, /id="interaccion-qr"/);
  assert.match(qr, /href="#experiencia"[\s\S]*?onClick=\{onSimulatorClick\}/);
  assert.match(landing, /<PassengerQrStory\s+brandName=\{brandName\}\s+onSimulatorClick=\{\(\) => cta\("advertiser_lab", "qr_story"\)\}\s+onCreativeClick=\{\(\) => cta\("creative_preview", "qr_story"\)\}\s*\/>/);
  assert.match(qr, /href="#creative-preview-title"[\s\S]*?onClick=\{onCreativeClick\}/);
  assert.match(studio, /id="creative-preview-title" tabIndex=\{-1\}/);
  assert.match(studio, /href="#experiencia"/);
  assert.match(landing, /href="#experiencia"[\s\S]*?cta\("advertiser_lab", "hero"\)/);
});

test("cinematic captions reserve intrinsic space for the longest chapter without scroll jumps", () => {
  const windowRule = storyCss.match(/\.chapterWindow\s*\{([^}]+)\}/)?.[1];
  const chapterRule = storyCss.match(/\.chapter\s*\{([^}]+)\}/)?.[1];
  assert.ok(windowRule && chapterRule);
  assert.match(windowRule, /display\s*:\s*grid/);
  assert.match(windowRule, /min-height\s*:\s*238px/);
  assert.doesNotMatch(windowRule, /(?:^|;)\s*height\s*:/);
  assert.match(chapterRule, /grid-area\s*:\s*1\s*\/\s*1/);
  assert.doesNotMatch(chapterRule, /position\s*:\s*absolute/);
});

test("cinematic chapter indicator follows captions without extra focus targets", () => {
  assert.match(story, /const chapterLabels = \["La ciudad", "El pasajero", "Los resultados"\] as const/);
  const rail = story.match(/<div className=\{styles\.progressTrack\} aria-hidden="true">([\s\S]*?)\n        <\/div>/)?.[1];
  assert.ok(rail);
  assert.match(rail, /data-story-progress=\{index\}/);
  assert.match(rail, /style=\{\{ opacity: captions\[index\] \}\}/);
  assert.doesNotMatch(rail, /<button|<a |tabIndex/);
  assert.match(storyCss, /\.progressTrack\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
});

test("cinematic story uses the minimal synchronous DOM feature bundle", () => {
  assert.match(story, /import\s*\{\s*LazyMotion,\s*domAnimation,\s*m,\s*useScroll,\s*useTransform,\s*\}\s*from "framer-motion"/);
  assert.match(story, /<LazyMotion features=\{domAnimation\} strict>\s*<TaxiMotionContent \{\.\.\.props\} \/>\s*<\/LazyMotion>/);
  assert.match(story, /<m\.div\b/);
  assert.match(story, /<m\.span\b/);
  assert.doesNotMatch(story, /<\/?motion\./);
  assert.doesNotMatch(story, /\bdomMax\b|\blayoutId=|\bdrag=|\blayout=/);
  assert.match(story, /export default memo\(TaxiScrollStory\);/);
});

test("advertiser-only landing does not ship styles for its retired role selector", () => {
  assert.doesNotMatch(css, /\.landing-roles\b|\.landing-role-number\b/);
  assert.doesNotMatch(landing, /\blanding-roles\b|\blanding-role-number\b/);
  // The active campaign panel and its responsive rules must remain.
  assert.match(css, /\.landing :global\(\.landing-campaign-panel\)/);
  assert.match(landing, /landing-campaign-panel/);
});

test("advertiser-only landing omits retired mixed-portal styles", () => {
  const retired = /\b(?:landing-perspectives|landing-slots|landing-driver-path|landing-profiles|landing-profile-grid|landing-profile-index)\b(?!-)/;
  assert.doesNotMatch(css, retired);
  assert.doesNotMatch(landing, retired);
  assert.match(css, /\.landing :global\(\.landing-campaign-panel\)/);
  assert.match(landing, /landing-campaign-panel/);
  assert.match(css, /\.landing :global\(\.landing-hero-cities\)/);
  assert.match(landing, /landing-hero-cities/);
});

test("advertiser shell uses one existing yellow token without changing translucent shades", () => {
  const declarations = [...css.matchAll(/--yellow\s*:\s*([^;{}]+);/g)];
  assert.equal(declarations.length, 1);
  assert.equal(declarations[0][1].trim(), "#ffd400");
  assert.match(css, /^\.landing\s*\{[^{}]*--yellow:\s*#ffd400;/);
  assert.equal((css.match(/#ffd400(?![0-9a-f])/gi) || []).length, 1);
  assert.match(css, /background:\s*var\(--yellow\)/);
  assert.match(css, /outline:\s*3px solid var\(--yellow\)/);
  assert.match(css, /#ffd40025\b/i);
});
