const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = relativePath => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Advertiser cinematic scene follows its existing campaign city, with real buttons", () => {
  const landing = read("apps/advertiser/components/landing/LandingPage.tsx");
  const scene = read("apps/advertiser/components/landing/CityScene.tsx");
  const styles = read("apps/advertiser/components/landing/landing.module.css");

  assert.match(landing, /<CityScene\s+city=\{city\}\s+objective=\{objective\}/);
  assert.match(landing, /className="landing-hero-cities"/);
  assert.match(landing, /aria-pressed=\{city === choice\}/);
  assert.match(landing, /setCity\(choice\)/);
  assert.match(scene, /data-city=\{city\}/);
  assert.match(styles, /landing-hero-cities button:focus-visible/);
  assert.match(styles, /min-height: 46px/);
  assert.match(landing, /setIncludeProduction\] = useState\(false\)/);
  assert.doesNotMatch(landing, /estimateCampaign\(config\)/);
});

test("Advertiser product precedes optional personalization in source order", () => {
  const landing = read("apps/advertiser/components/landing/LandingPage.tsx");
  const css = read("apps/advertiser/components/landing/landing.module.css");
  const markers = ['id="hero-title"', 'className="landing-hero-actions"', 'className="landing-hero-proof"',
    '<CityScene', 'className="landing-hero-cities"', 'className="landing-hero-steps"',
    'id="hero-campaign-objective"', 'id="hero-brand-name"'];
  let previous = -1;
  for (const marker of markers) {
    const index = landing.indexOf(marker);
    assert.ok(index > previous, marker + " must follow the preceding hero content");
    assert.equal(landing.split(marker).length, 2, marker + " must remain unique");
    previous = index;
  }
  assert.match(css, /landing-hero-editor\) \{ display: grid; gap: 12px; \}/);
});

test("Advertiser hero illustrates a mounted passenger display without external assets", () => {
  const scene = read("apps/advertiser/components/landing/CityScene.tsx");
  const css = read("apps/advertiser/components/landing/cabin-hero.module.css");
  assert.match(scene, /data-cabin-illustration/);
  assert.match(scene, /tablet detrás del reposacabezas del copiloto/);
  assert.match(scene, /className=\{styles\.seat\}/);
  assert.match(scene, /className=\{styles\.passenger\}/);
  assert.match(css, /animation: none;/);
  assert.match(css, /overflow-wrap: anywhere;/);
  assert.doesNotMatch(css, /url\(/i);
  assert.doesNotMatch(scene, /fetch\(|localStorage|dangerouslySetInnerHTML/);
  const middleware = read("apps/advertiser/middleware.ts");
  for (const asset of ["tad-cabin-desktop-v3.webp", "tad-cabin-mobile-v3.webp"]) {
    const bytes = fs.readFileSync(path.join(root, "apps/advertiser/public", asset));
    assert.ok(bytes.length <= 200 * 1024);
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    assert.ok(scene.includes("/" + asset));
    assert.ok(middleware.includes(`"/${asset}"`));
  }
  assert.match(scene, /onError=\{\(\) => setPhotoReady\(null\)\}/);
  assert.match(css, /visibility: hidden;/);
});

test("Driver chapters are reversible and do not change the earnings helper", () => {
  const landing = read("apps/driver/components/landing/DriverLandingPage.tsx");
  const lab = read("apps/driver/components/landing/DriverEarningsLab.tsx");
  const styles = read("apps/driver/components/landing/driver-landing.module.css");

  assert.match(landing, /const \[channel, setChannel\] = useState<DriverChannel>\("screen"\)/);
  assert.match(landing, /aria-pressed=\{channel === item\.id\}/);
  assert.match(landing, /onClick=\{\(\) => selectChannel\(item\.id\)\}/);
  assert.match(landing, /function selectChannel\(next: DriverChannel\) \{\s*if \(next === channel\) return;\s*setChannel\(next\);\s*trackAnalyticsEvent\("story_step_viewed", \{ role: "driver", step: next \}\);/);
  assert.match(landing, /<DriverChannelJourney channel=\{channel\}/);
  assert.match(landing, /<DriverHeroVisual \/>/);
  assert.match(landing, /id="driver-channel-summary"/);
  assert.match(landing, /aria-live="polite"/);
  for (const label of ["Pantalla", "Ventas", "Referidos"]) {
    assert.ok(landing.includes(label), "Missing income chapter " + label);
  }
  assert.match(styles, /heroChannels button:focus-visible/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
  assert.match(lab, /previewDriverEarnings\(ads, sales, referrals\)/);
  assert.match(landing, /signupEnabled \? "\/register" : "#como-participar"/);
});


test("public landing skip links target a focusable main landmark", () => {
  const advertiser = read("apps/advertiser/components/landing/LandingPage.tsx");
  const driver = read("apps/driver/components/landing/DriverLandingPage.tsx");
  assert.match(advertiser, /href="#main-content"/);
  assert.match(advertiser, /<main id="main-content" tabIndex=\{-1\}>/);
  assert.match(driver, /href="#contenido"/);
  assert.match(driver, /<main id="contenido" tabIndex=\{-1\}>/);
});

test("public landing SEO and driver earnings test hook preserve the branch intent", () => {
  const layout = read("apps/advertiser/app/layout.tsx");
  const driver = read("apps/driver/components/landing/DriverLandingPage.tsx");
  const lab = read("apps/driver/components/landing/DriverEarningsLab.tsx");
  assert.match(layout, /robots: \{ index: true, follow: true \}/);
  assert.match(driver, /name="robots" content="index, follow"/);
  assert.match(driver, /rel="canonical" href="https:\/\/tad\.driver\.ibusiness\.com\.do\/"/);
  assert.match(lab, /data-slot="driver-earnings-lab"/);
  assert.match(lab, /previewDriverEarnings\(ads, sales, referrals\)/);
});

test("driver standalone build, start script and CI server location stay consistent", () => {
  const config = read("apps/driver/next.config.ts");
  const pkg = JSON.parse(read("apps/driver/package.json"));
  const workflow = read(".github/workflows/landing-v5-checks.yml");
  assert.match(config, /output: "standalone"/);
  assert.match(config, /outputFileTracingRoot: path\.join\(__dirname, "\.\.\/\.\."\)/);
  assert.equal(pkg.scripts.start, "node .next/standalone/server.js");
  assert.match(workflow, /apps\/driver\/server\.js/);
});


test("hero previews illustrate meaningful selections without changing commercial contracts", () => {
  const advertiser = read("apps/advertiser/components/landing/LandingPage.tsx");
  const scene = read("apps/advertiser/components/landing/CityScene.tsx");
  const content = read("apps/advertiser/lib/landing/content.ts");
  const advertiserCss = read("apps/advertiser/components/landing/landing.module.css");
  const driver = read("apps/driver/components/landing/DriverLandingPage.tsx");
  const driverCss = read("apps/driver/components/landing/driver-landing.module.css");

  assert.match(advertiser, /id="hero-campaign-objective"/);
  assert.match(advertiser, /setObjective\(nextObjective\)/);
  assert.match(advertiser, /recordPreview\(\{ objective: nextObjective \}\)/);
  assert.match(scene, /data-objective=\{role === "advertiser" \? objective : undefined\}/);
  assert.match(scene, /OBJECTIVES\[objective\]/);
  for (const objective of ["awareness", "launch", "local"]) {
    assert.match(scene, new RegExp(objective + ":"));
  }
  assert.match(content, /headline: \["Anuncia tu negocio", "en pantallas dentro de taxis\."\]/);
  assert.match(content, /lead: "Si tu anuncio incluye un código QR, los pasajeros pueden escanearlo y explorar tu promoción en su celular\."/);
  assert.equal(content.includes('lead: "Anuncia tu negocio en pantallas dentro de taxis.'), false);
  assert.match(advertiserCss, /landing-stage-objective select:focus-visible/);
  assert.match(driver, /selected\.journey\.map/);
  for (const phrase of ["Campañas elegibles", "Venta aprobada", "Conductor activado"]) {
    assert.ok(driver.includes(phrase), "Missing visual milestone: " + phrase);
  }
  assert.match(driverCss, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(driverCss, /@media \(max-width: 580px\)/);
  assert.match(advertiser, /setIncludeProduction\] = useState\(false\)/);
  assert.match(driver, /<DriverEarningsLab signupEnabled=\{signupEnabled\} \/>/);
});


test("in-car brand preview stays local, bounded and understandable without changing payment rules", () => {
  const landing = read("apps/advertiser/components/landing/LandingPage.tsx");
  const scene = read("apps/advertiser/components/landing/CityScene.tsx");
  const css = read("apps/advertiser/components/landing/landing.module.css");
  assert.match(landing, /const \[brandName, setBrandName\] = useState\(""\)/);
  assert.match(landing, /<CityScene\s+city=\{city\}\s+objective=\{objective\}\s+brandName=\{brandName\}/);
  assert.match(landing, /id="hero-brand-name"/);
  assert.match(landing, /autoComplete="off"/);
  assert.match(landing, /maxLength=\{24\}/);
  assert.match(landing, /onChange=\{\(event\) => setBrandName\(event.target.value\)\}/);
  assert.match(scene, /displayBrand = brandName\.trim\(\)\.replace/);
  assert.match(scene, /displayBrand \|\| preview.first/);
  assert.match(css, /landing-stage-controls input:focus-visible/);
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/);
  assert.doesNotMatch(landing, /recordPreview\(\{[^}]*brandName/);
  assert.match(landing, /setIncludeProduction\] = useState\(false\)/);
});


test("Advertiser QR story uses a local image and reversible example previews without API writes", () => {
  const landing = read("apps/advertiser/components/landing/LandingPage.tsx");
  const story = read("apps/advertiser/components/landing/PassengerQrStory.tsx");
  const css = read("apps/advertiser/components/landing/passenger-qr-story.module.css");
  const image = read("apps/advertiser/public/qr-passenger-journey.svg");
  const copy = read("apps/advertiser/lib/landing/content.ts");

  assert.match(landing, /<PassengerQrStory\s+brandName=\{brandName\}\s+onSimulatorClick=\{\(\) => cta\("advertiser_lab", "qr_story"\)\}\s+onCreativeClick=\{\(\) => cta\("creative_preview", "qr_story"\)\}\s*\/>/);
  assert.match(landing, /href="#interaccion-qr"/);
  assert.match(story, /id="interaccion-qr"\s+aria-labelledby="qr-story-title"\s+tabIndex=\{-1\}/);
  const landingCss = read("apps/advertiser/components/landing/landing.module.css");
  assert.match(landingCss, /#interaccion-qr:focus-visible\)[\s\S]*?outline: 3px solid #171717;/);
  assert.match(story, /useState<Example>\("restaurante"\)/);
  assert.match(story, /aria-pressed=\{selected === key\}/);
  assert.match(story, /setSelected\(key\);\s*setScanned\(false\);/);
  assert.match(story, /useState\(false\)/);
  assert.match(story, /setScanned\(\(current\) => !current\)/);
  assert.match(story, /aria-controls="qr-demo-destination"/);
  assert.match(story, /data-qr-scan-state=\{scanned \? "complete" : "ready"\}/);
  assert.match(story, /\{scanned \? \([\s\S]*?<CheckCircle2 size=\{72\}[\s\S]*?<QrCode size=\{72\}/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.scanCorner\[data-qr-scan-state="complete"\] svg\s*\{\s*animation: qrScanConfirmed 180ms ease-out both;/);
  assert.doesNotMatch(story, /getUserMedia|mediaDevices/);
  assert.match(story, /Simular escaneo del QR/);
  assert.match(story, /Reiniciar demostración/);
  assert.match(css, /\.scanButton:focus-visible/);
  assert.match(story, /id="qr-demo-destination"\s+tabIndex=\{-1\}/);
  assert.match(css, /\.visual \.destination:focus-visible \{ outline: 3px solid #171717; outline-offset: -4px; \}/);
  assert.match(css, /\.visual\[data-scanned="true"\] \.destination \{ box-shadow: inset 0 0 0 2px #15803d; \}/);
  assert.match(story, /aria-live="polite"/);
  assert.match(story, /loading="lazy"/);
  assert.match(story, /src="\/qr-passenger-journey\.svg"/);
  assert.match(story, /brandName\.trim\(\)\.replace/);
  for (const example of ["restaurante", "comercio", "evento", "inmobiliaria", "hotel", "servicios"]) {
    assert.ok(story.includes(example + ":"), "QR storyboard missing " + example);
  }
  assert.match(story, /no son escaneables/);
  assert.doesNotMatch(story, /fetch\(|trackAnalyticsEvent|localStorage|createObjectURL|href=\{example\./);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(css, /\.choices button:focus-visible/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(image, /^<svg[\s\S]+<\/svg>\s*$/);
  assert.doesNotMatch(image, /<script\b|<(?:image|use)\b[^>]*https?:\/\//i);
  assert.match(copy, /¿Cómo interactúan los pasajeros con una promoción mediante QR\?/);
});


test("mobile narrative has three original decorative vector scenes without external assets", () => {
  const story = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  const art = read("apps/advertiser/components/landing/StoryChapterArt.tsx");
  const css = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
  assert.match(story, /<StoryChapterArt chapter=\{index\} \/>/);
  assert.match(story, /data-static-art=\{index\}/);
  assert.match(art, /viewBox="0 0 480 240"/);
  assert.match(art, /aria-hidden="true"/);
  assert.match(art, /chapter === 0/);
  assert.match(art, /chapter === 1/);
  assert.doesNotMatch(art, /https?:|<image\b|fetch\(|dangerouslySetInnerHTML/);
  assert.match(css, /staticPicture\[data-static-art\] svg/);
});

test("advertiser static narrative has a numbered editorial route without hiding content", () => {
  const story = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  const css = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
  assert.match(story, /<span className=\{styles\.staticChapterLabel\}>\s*<strong>\{chapter\.number\}<\/strong>\s*<span>\{chapter\.eyebrow\}<\/span>/);
  const connector = css.match(/\.staticCard:not\(:last-of-type\)::after \{[\s\S]*?\n\}/);
  assert.ok(connector);
  assert.match(connector[0], /content: ""/);
  assert.match(connector[0], /pointer-events: none/);
  assert.doesNotMatch(connector[0], /animation|visibility|opacity/);
  assert.match(css, /\.staticChapterLabel > strong \{[\s\S]*?color: #171717;\s*background: #ffd400;/);
});

test("cinematic wipe edge follows the complementary reveal and remains decorative", () => {
  const story = read("apps/advertiser/components/landing/TaxiMotionStage.tsx");
  const css = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
  assert.match(story, /const revealEdgeLeft = useTransform\(\(\) => \{\s*const reveal = sceneBlend\(scrollYProgress.get\(\), \.\.\.TAXI_TO_TABLET\);/);
  assert.match(story, /return 4 \* reveal \* \(1 - reveal\);/);
  assert.match(story, /data-story-reveal-edge\s*style=\{\{ left: revealEdgeLeft, opacity: revealEdgeOpacity \}\}/);
  assert.match(css, /\.revealEdge \{[\s\S]*?pointer-events: none;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.revealEdge \{ display: none; \}/);
});

test("report handoff illustrates the screen to report connection without metric claims", () => {
  const story = read("apps/advertiser/components/landing/TaxiMotionStage.tsx");
  const css = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
  const art = story.match(/<svg\s+className=\{styles\.handoffArt\}[\s\S]*?<\/svg>/);
  assert.ok(art);
  assert.match(art[0], /data-report-handoff-art/);
  assert.match(art[0], /viewBox="0 0 144 56"/);
  assert.match(art[0], /aria-hidden="true"/);
  assert.match(art[0], /focusable="false"/);
  assert.doesNotMatch(art[0], /<text\b|<image\b|https?:|<script\b|<animate\b/);
  assert.match(css, /\.handoffArt \{[\s\S]*?pointer-events: none;/);
});

test("Motion Play branding uses identical vector geometry on every web surface", () => {
  const component = read("packages/ui/components/TADLogo.tsx");
  const geometry = [...component.matchAll(/\bd="([^"]+)"/g)].map(match => match[1]);
  assert.equal(geometry.length, 3, "Symbol, play mark, and wordmark must be vector paths");
  for (const file of [
    "apps/driver/public/tad-logo-light-mode.svg",
    "apps/driver/public/tad-logo-dark-mode.svg",
    "apps/player/src/assets/tad-logo-dark.svg",
  ]) {
    const svg = read(file);
    assert.deepEqual([...svg.matchAll(/\bd="([^"]+)"/g)].map(match => match[1]), geometry, file);
    assert.match(svg, /viewBox="0 0 450 100"/);
    assert.match(svg, /fill="#FFC400"/);
    assert.match(svg, /fill="#101010"/);
    assert.doesNotMatch(svg, /<(?:image|text|mask|linearGradient|script)\b/);
  }
  for (const file of [
    "apps/driver/public/favicon.svg",
    "apps/driver/public/icons/icon.svg",
    "apps/admin/public/favicon.svg",
    "apps/advertiser/public/favicon.svg",
    "apps/player/src/assets/tad-favicon.svg",
  ]) {
    assert.deepEqual([...read(file).matchAll(/\bd="([^"]+)"/g)].map(match => match[1]), geometry.slice(0, 2), file);
  }
  assert.match(read("apps/driver/public/tad-logo-light-mode.svg"), /fill="#101010" fill-rule="evenodd"/);
  assert.match(read("apps/driver/public/tad-logo-dark-mode.svg"), /fill="#FFFFFF" fill-rule="evenodd"/);
  assert.match(read("apps/driver/components/ui/TADLogo.tsx"), /export \{ TADLogo \} from ["']@tad\/ui\/components\/TADLogo["']/);
  const advertiser = read("apps/advertiser/components/landing/LandingPage.tsx");
  assert.match(advertiser, /^"use client";/);
  assert.equal((advertiser.match(/<TADLogo\s+variant="light"/g) || []).length, 2);
  assert.doesNotMatch(advertiser, /<TADLogo\s+variant="dark"/);
  assert.match(component, /variant === 'light' \? '#101010'/);
  assert.match(read("apps/driver/components/register/DriverRegistrationWizard.tsx"), /^"use client";/);
});

test("QR editorial photo reuses the V3 geometry and has a two-layer fallback", () => {
  const story = read("apps/advertiser/components/landing/PassengerQrStory.tsx");
  const css = read("apps/advertiser/components/landing/passenger-qr-story.module.css");
  const heroCss = read("apps/advertiser/components/landing/cabin-hero.module.css");
  const middleware = read("apps/advertiser/middleware.ts");
  const bytes = fs.readFileSync(path.join(root, "apps/advertiser/public/tad-phone-hand-v1.webp"));
  assert.ok(bytes.length <= 150 * 1024);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  assert.ok(middleware.includes('"/tad-phone-hand-v1.webp"'));
  for (const name of ["tad-cabin-desktop-v3.webp", "tad-cabin-mobile-v3.webp", "tad-phone-hand-v1.webp"]) {
    assert.ok(story.includes("/" + name));
  }
  for (const rendition of ["desktop", "mobile"]) {
    for (const axis of ["x", "y", "w", "h"]) {
      const coordinate = "var(--tad-cabin-" + rendition + "-" + axis + ")";
      assert.ok(css.includes(coordinate) && heroCss.includes(coordinate));
    }
  }
  assert.match(story, /<QrEditorialPhoto brand=\{displayBrand\} action=\{example.action\} \/>/);
  assert.match(story, /onError=\{\(\) => setRendition\(null\)\}/);
  assert.match(story, /onError=\{\(\) => setHandReady\(false\)\}/);
  assert.match(css, /data-qr-photo-ready="desktop"\]\[data-qr-hand-ready="true"\]/);
  assert.match(css, /data-qr-photo-ready="mobile"\]\[data-qr-hand-ready="true"\]/);
  assert.match(story, /src="\/qr-passenger-journey\.svg"/);
  assert.doesNotMatch(story, /getUserMedia|mediaDevices|navigator\.sendBeacon/);
});

test("QR narrative uses neutral TAD chrome instead of ochre and brown", () => {
  const css = read("apps/advertiser/components/landing/passenger-qr-story.module.css");
  assert.doesNotMatch(css, /#765c00|#494019|#291a0a|#44311c/i);
  assert.match(css, /\.visual\s*\{[^}]*background:\s*#171717;/);
  assert.match(css, /\.intro h2 span\s*\{[^}]*color:\s*#171717;[^}]*text-decoration-color:\s*#ffd400;/);
  const palettes = [...css.matchAll(/\.visual\[data-promotion="[^"]+"\] \.ad \{ background: (#[a-f0-9]{6});/g)];
  assert.equal(palettes.length, 6);
  assert.equal(new Set(palettes.map(match => match[1])).size, 6);
});

test("QR editorial plate has a network-independent underlay before any image", () => {
  const story = read("apps/advertiser/components/landing/PassengerQrStory.tsx");
  const css = read("apps/advertiser/components/landing/passenger-qr-story.module.css");
  assert.match(story, /data-qr-photo-plate>[\s\S]*?data-qr-photo-placeholder[\s\S]*?aria-hidden="true"[\s\S]*?De la pantalla al celular[\s\S]*?<img\s+src="\/qr-passenger-journey\.svg"/);
  assert.match(css, /\.editorialPlaceholder\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*background:\s*#171717;[^}]*color:\s*#ffffff;/);
  assert.match(css, /\.editorialPlate > img\s*\{\s*background:\s*transparent;\s*color:\s*transparent;/);
  assert.match(story, /src="\/qr-passenger-journey\.svg"[\s\S]*?loading="lazy"[\s\S]*?alt="Ilustración del interior de un taxi/);
});

test("cinematic engine is imported only by eligible clients and editorial SSR remains available", () => {
  const shell = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  const stage = read("apps/advertiser/components/landing/TaxiMotionStage.tsx");
  const editorial = read("apps/advertiser/components/landing/TaxiStoryEditorial.tsx");
  assert.doesNotMatch(shell, /from "framer-motion"|useScroll\(|useTransform\(/);
  assert.doesNotMatch(editorial, /framer-motion/);
  assert.match(shell, /\(min-width: 901px\) and \(min-height: 691px\) and \(prefers-reduced-motion: no-preference\)/);
  assert.match(shell, /if \(!media.matches\) \{[\s\S]*?return;\s*\}\s*void import\("\.\/TaxiMotionStage"\)/);
  assert.match(shell, /if \(active && media.matches && !editorialLocked.current\)/);
  assert.match(shell, /media.removeEventListener\("change", update\)/);
  assert.match(shell, /data-motion-ready=\{Stage \? "true" : undefined\}/);
  assert.match(shell, /data-motion-unavailable=\{failed \? "true" : undefined\}/);
  assert.match(shell, /className=\{styles.staticSequence\}/);
  assert.match(stage, /from "framer-motion"/);
  assert.match(stage, /target: sectionRef/);
  assert.match(stage, /<LazyMotion features=\{domAnimation\} strict>/);
});

test("native narrative entry focuses its named region without treating it as the animated CTA", () => {
  const shell = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  const css = read("apps/advertiser/components/landing/landing.module.css");
  assert.match(shell, /id="motion-story"\s+tabIndex=\{-1\}/);
  assert.match(shell, /event.target !== sectionRef.current &&\s*event.target !== editorialCta.current/);
  assert.match(css, /#motion-story:focus-visible\)[\s\S]*?#experiencia:focus-visible\)\s*\{\s*outline: 3px solid #171717;/);
});

test("static fallback does not override the common editorial reading scale", () => {
  const css = read("apps/advertiser/components/landing/taxi-scroll-story.module.css");
  const fallback = css.match(/\.section:not\(\[data-motion-ready="true"\]\) \.staticCard p \{([^}]+)\}/);
  assert.ok(fallback);
  assert.doesNotMatch(fallback[1], /font-size|line-height/);
  assert.match(css, /\.section \.staticCard > p \{\s*font-size: 15px;\s*line-height: 1\.75;/);
});

test("advertiser public CSS scans only landing sources and shared public UI", () => {
  const layout = read("apps/advertiser/app/layout.tsx");
  const privateShell = read("apps/advertiser/pages/_app.tsx");
  const publicCss = read("apps/advertiser/styles/landing-globals.css");
  const privateCss = read("apps/advertiser/styles/globals.css");
  assert.match(layout, /import "\.\.\/styles\/landing-globals\.css"/);
  assert.match(privateShell, /import "\.\.\/styles\/globals\.css"/);
  assert.match(publicCss, /@import "tailwindcss" source\(none\);/);
  assert.deepEqual([...publicCss.matchAll(/@source "([^"]+)";/g)].map(match => match[1]), [
    "../app", "../components/landing",
    "../../../packages/ui/components/CookieBanner.tsx",
    "../../../packages/ui/components/TADLogo.tsx",
  ]);
  assert.match(privateCss, /@import "tailwindcss";/);
  assert.match(privateCss, /\.tad-slider\s*\{/);
  assert.doesNotMatch(publicCss, /\.tad-slider\s*\{|\.stitched-card\s*\{|\.prose-legal\s*\{/);
  for (const token of ["--font-sans", "--font-display", "--color-tad-yellow"]) {
    const pattern = new RegExp(token + ":\\s*([^;]+);");
    assert.equal(publicCss.match(pattern)?.[1], privateCss.match(pattern)?.[1], token);
  }
});

test("late cinematic delivery never replaces editorial content already reached by the visitor", () => {
  const shell = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  assert.match(shell, /const editorialLocked = useRef\(false\)/);
  assert.match(shell, /if \(editorialLocked.current\) return;/);
  assert.match(shell, /section.contains\(document.activeElement\)/);
  assert.match(shell, /window.scrollY > 0 &&\s*section.getBoundingClientRect\(\).top < window.innerHeight/);
  assert.match(shell, /editorialLocked.current = true;\s*setDeferred\(true\);\s*setFailed\(false\);\s*return;\s*\}\s*setStage\(\(\) => MotionStage\)/);
  assert.match(shell, /data-motion-deferred=\{deferred \? "true" : undefined\}/);
});

test("cinematic exit diagnostic observes focus before any explicit refocus", () => {
  const smoke = read("scripts/landing-v3-smoke.cjs");
  const start = smoke.indexOf("await check('Focused animated CTA remains measurable");
  const end = smoke.indexOf("await check('Without JavaScript, advertiser heading", start);
  assert.ok(start >= 0 && end > start);
  const diagnostic = smoke.slice(start, end);
  assert.match(diagnostic, /\['reduced-motion', 'compact-viewport', 'short-desktop'\]/);
  assert.match(diagnostic, /setViewportSize\(\{ width: 1440, height: 690 \}\)/);
  assert.match(diagnostic, /if \(trigger === 'short-desktop'\) \{[\s\S]*?await transitionPage.setViewportSize\(\{ width: 1440, height: 1000 \}\)/);
  assert.match(diagnostic, /data-motion-deferred="true"/);
  assert.match(diagnostic, /restored = await snapshot\(\);/);
  assert.match(diagnostic, /assert.equal\(restored.ctaFocused, true,/);
  assert.match(diagnostic, /assert.equal\(restored.ctaInViewport, true,/);
  const afterSnapshot = diagnostic.indexOf("const after = await snapshot();");
  const restoredSnapshot = diagnostic.indexOf("restored = await snapshot();");
  const enter = diagnostic.indexOf("await transitionPage.keyboard.press('Enter');");
  assert.ok(afterSnapshot < restoredSnapshot && restoredSnapshot < enter);
  assert.doesNotMatch(diagnostic.slice(afterSnapshot, enter), /\.focus\(|\.scrollIntoViewIfNeeded\(/);
  assert.match(diagnostic, /assert.equal\(before.ctaFocused, true\)/);
  assert.match(diagnostic, /emulateMedia\(\{ reducedMotion: 'reduce' \}\)/);
  assert.match(diagnostic, /setViewportSize\(\{ width: 390, height: 844 \}\)/);
  assert.match(diagnostic, /state: 'detached'/);
  assert.match(diagnostic, /const after = await snapshot\(\);/);
  assert.ok(diagnostic.indexOf("const after = await snapshot();") <
    diagnostic.indexOf("await assertCinematicNext("));
  assert.match(diagnostic, /focusPreserved: after.ctaFocused/);
  assert.match(diagnostic, /assert.equal\(after.ctaFocused, true,/);
  assert.match(diagnostic, /assert.equal\(after.ctaInViewport, true,/);
  assert.ok(diagnostic.indexOf("await transitionPage.keyboard.press('Enter');") <
    diagnostic.indexOf("await assertCinematicNext("));
  assert.match(diagnostic, /finally \{ await transition.close\(\); \}/);
});

test("cinematic exit transfers focus only when the animated link owned it", () => {
  const shell = read("apps/advertiser/components/landing/TaxiScrollStory.tsx");
  assert.match(shell, /if \(media.matches \|\| event.relatedTarget\)/);
  assert.match(shell, /if \(animatedFocused.current\) \{\s*restoreEditorialFocus.current = true/);
  assert.match(shell, /if \(Stage \|\| !restoreEditorialFocus.current\) return;/);
  assert.match(shell, /focused === document.body \|\|\s*focused === document.documentElement \|\|\s*focused === link/);
  assert.match(shell, /link.focus\(\{ preventScroll: true \}\)/);
  assert.match(shell, /link.scrollIntoView\(\{ block: "center", behavior: "instant" \}\)/);
  assert.match(shell, /ref=\{editorialCta\}/);
  for (const event of ["focusin", "focusout"]) {
    assert.ok(shell.includes('document.addEventListener("' + event + '"'));
    assert.ok(shell.includes('document.removeEventListener("' + event + '"'));
  }
});

test("driver mobile disclosure supports Escape without replacing its native semantics", () => {
  const driver = read("apps/driver/components/landing/DriverLandingPage.tsx");
  assert.match(driver, /<details\s+className=\{styles.mobileMenu\}\s+onKeyDown=/);
  assert.match(driver, /event.key !== "Escape" \|\| !event.currentTarget.open/);
  assert.match(driver, /event.preventDefault\(\);\s*event.currentTarget.open = false;\s*event.currentTarget.querySelector\("summary"\)\?\.focus\(\);/);
  assert.match(driver, /<summary>Secciones<\/summary>/);
});

test("advertiser mobile disclosure supports Escape without replacing its native semantics", () => {
  const advertiser = read("apps/advertiser/components/landing/LandingPage.tsx");
  const menu = advertiser.match(/<details\s+className="landing-mobile-menu"[\s\S]*?<\/details>/)?.[0];
  assert.ok(menu);
  assert.match(menu, /onKeyDown=/);
  assert.match(menu, /event.key !== "Escape" \|\| !event.currentTarget.open/);
  assert.match(menu, /event.preventDefault\(\);\s*event.currentTarget.open = false;\s*event.currentTarget.querySelector\("summary"\)\?\.focus\(\);/);
  assert.match(menu, /<summary>Secciones<\/summary>/);
});
