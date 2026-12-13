import { useState } from "react";
import Head from "next/head";
import Image from "next/image";
import { trackAnalyticsEvent } from "@tad/services/cookie-consent";
import driverTaxi from "../../public/tad-driver-taxi-headrest.png";
import passengerCabin from "../../public/tad-driver-passenger-cabin-v1.webp";
import {
  ArrowDown,
  ArrowRight,
  BadgeCheck,
  CarFront,
  Check,
  ChevronDown,
  CircleHelp,
  ClipboardCheck,
  FileText,
  MonitorPlay,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import styles from "./driver-landing.module.css";
import DriverEarningsLab from "./DriverEarningsLab";

const signupEnabled = process.env.NEXT_PUBLIC_LANDING_SIGNUP_ENABLED === "true";

const benefits = [
  {
    icon: CarFront,
    chapter: "01 · TU TAXI",
    title: "La publicidad viaja contigo",
    text: "Una pantalla TAD detrás del reposacabezas del copiloto muestra publicidad a tus pasajeros durante los viajes, según disponibilidad y condiciones del programa.",
  },
  {
    icon: MonitorPlay,
    chapter: "02 · TRES OPORTUNIDADES",
    title: "Tres formas de generar ingresos",
    text: "Explora compensaciones por campañas elegibles, comisiones por ventas aprobadas y bonos por referidos activados. Cada vía tiene sus propias condiciones.",
  },
  {
    icon: ShieldCheck,
    chapter: "03 · TU DECISIÓN",
    title: "Simula antes de participar",
    text: "Estima tus ingresos potenciales, revisa los requisitos y decide si TAD encaja contigo. La simulación no garantiza ganancias ni aprobación.",
  },
];

const steps = [
  {
    number: "01",
    title: "Conoce y prepara",
    text: "Lee las condiciones y ten a mano tu nombre, teléfono y los datos de tu vehículo: modelo y placa.",
  },
  {
    number: "02",
    title: "Solicita tu incorporación",
    text: "Cuando el registro esté disponible, completa la solicitud por el canal habilitado. Enviarla no activa tu cuenta.",
  },
  {
    number: "03",
    title: "Espera la revisión",
    text: "La incorporación requiere aprobación y las condiciones de pago que correspondan. Confirma los siguientes pasos antes de comenzar.",
  },
];

const questions = [
  {
    question: "¿Qué es TAD para un taxista?",
    answer:
      "TAD conecta la publicidad digital con pantallas a bordo de vehículos. Esta página explica cómo conocer la propuesta y el proceso para solicitar tu incorporación como conductor.",
  },
  {
    question: "¿Registrarme significa que ya estoy aprobado?",
    answer:
      "No. La solicitud queda pendiente de revisión y de las condiciones de aprobación y pago aplicables. Crear una cuenta no confirma incorporación, instalación ni activación del servicio.",
  },
  {
    question: "¿Cuáles son las tres formas de generar ingresos?",
    answer:
      "Puedes obtener compensaciones por campañas elegibles en tu pantalla (hasta 15 simultáneas), comisiones por ventas publicitarias aprobadas y bonos de RD$500 por conductores referidos que cumplan la activación. El simulador separa los importes de ejemplo; no son saldo ni pagos prometidos.",
  },
  {
    question: "¿Qué datos necesito para solicitar el registro?",
    answer:
      "El registro actual solicita nombre completo, teléfono, modelo del vehículo, placa y una contraseña. La solicitud está sujeta a revisión. No compartas contraseñas ni información bancaria fuera de los canales correspondientes.",
  },
  {
    question: "¿TAD está disponible para cualquier vehículo o zona?",
    answer:
      "La disponibilidad y la elegibilidad deben confirmarse durante la revisión. Esta página no garantiza cobertura de una ciudad, aceptación de un vehículo ni campañas disponibles para una ruta.",
  },
  {
    question: "Ya soy conductor de TAD. ¿Dónde entro?",
    answer:
      "Usa el enlace Ingresar del menú para abrir el acceso de conductores con tu cuenta existente. Las herramientas disponibles dependen del estado de tu cuenta y de tus permisos.",
  },
];

const CHANNELS = [
  {
    id: "screen",
    label: "Pantalla",
    icon: MonitorPlay,
    statement:
      "Pantalla: campañas elegibles en el vehículo, sujetas a validación y condiciones de operación.",
    cardEyebrow: "PUBLICIDAD A BORDO",
    cardTitle: "Tu taxi, conectado.",
    cardNote: "Una pantalla para mensajes aprobados.",
    journey: [
      { label: "Pantalla en el taxi", icon: CarFront },
      { label: "Campañas elegibles", icon: MonitorPlay },
      { label: "Actividad validada", icon: BadgeCheck },
    ],
  },
  {
    id: "sales",
    label: "Ventas",
    icon: FileText,
    statement:
      "Ventas: las comisiones corresponden a publicidad efectivamente aprobada, no a simples solicitudes.",
    cardEyebrow: "CONEXIONES COMERCIALES",
    cardTitle: "Conecta marcas con rutas.",
    cardNote: "Las ventas requieren revisión y aprobación.",
    journey: [
      { label: "Contactas una marca", icon: UserRound },
      { label: "Venta aprobada", icon: FileText },
      { label: "Comisión validada", icon: BadgeCheck },
    ],
  },
  {
    id: "referrals",
    label: "Referidos",
    icon: UserRound,
    statement:
      "Referidos: el bono es único y depende de la activación y aprobación del conductor referido.",
    cardEyebrow: "RED DE CONDUCTORES",
    cardTitle: "Comparte el recorrido.",
    cardNote: "El registro por sí solo no genera un bono.",
    journey: [
      { label: "Invitas a un taxista", icon: UserRound },
      { label: "Conductor activado", icon: CarFront },
      { label: "Bono validado", icon: BadgeCheck },
    ],
  },
] as const;

type DriverChannel = (typeof CHANNELS)[number]["id"];

function DriverChannelJourney({ channel }: { channel: DriverChannel }) {
  const selected = CHANNELS.find((item) => item.id === channel) ?? CHANNELS[0];
  return (
    <ol
      className={styles.heroVisualSteps}
      data-channel={channel}
      aria-label={`Recorrido ilustrativo: ${selected.label.toLowerCase()}`}
    >
      {selected.journey.map(({ label, icon: StepIcon }, index) => (
        <li key={label}>
          <span className={styles.journeyStepTop} aria-hidden="true">
            <StepIcon size={20} />
            <span>{String(index + 1).padStart(2, "0")}</span>
          </span>
          <span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

function DriverHeroVisual() {
  return (
    <figure className={styles.heroVisual}>
      <div className={styles.heroVisualFrame}>
        <Image
          src={driverTaxi}
          alt="Taxi gris TAD con ampliación de la pantalla publicitaria detrás del reposacabezas del copiloto, orientada hacia los pasajeros"
          width={1536}
          height={1024}
          priority
          // Keep an integer vw term after whitespace for Next 15's srcset pruning.
          sizes="(max-width: 580px) calc(100vw - 36px), (max-width: 664px) calc(100vw - 64px), (max-width: 800px) 600px, (max-width: 1100px) calc(-29px + 44vw), (max-width: 1280px) calc(-36px + 44vw), 530px"
        />
      </div>
      <figcaption>
        Pantalla detrás del reposacabezas del copiloto, frente al pasajero.
      </figcaption>
    </figure>
  );
}

function trackLoginClick(placement: "header" | "final" | "footer") {
  trackAnalyticsEvent("cta_clicked", {
    role: "driver",
    destination: "driver_login",
    placement,
  });
}

function trackCalculatorClick(placement: "header" | "hero" | "benefits") {
  trackAnalyticsEvent("cta_clicked", {
    role: "driver",
    destination: "driver_lab",
    placement,
  });
}

function trackParticipationClick(
  destination: "driver_conditions" | "driver_participation" | "driver_signup",
  placement: "header" | "hero" | "process" | "final",
) {
  trackAnalyticsEvent("cta_clicked", {
    role: "driver",
    destination,
    placement,
  });
}

export default function DriverLandingPage() {
  const [channel, setChannel] = useState<DriverChannel>("screen");
  const selectedChannel =
    CHANNELS.find((item) => item.id === channel) ?? CHANNELS[0];

  function selectChannel(next: DriverChannel) {
    if (next === channel) return;
    setChannel(next);
    trackAnalyticsEvent("story_step_viewed", { role: "driver", step: next });
  }

  return (
    <>
      <Head>
        <title>TAD Driver | Tus viajes, nuevas oportunidades de ingresos</title>
        <meta
          name="description"
          content="Conoce TAD Driver: publicidad en una pantalla detrás del reposacabezas del copiloto y oportunidades por campañas elegibles, ventas aprobadas y referidos activados. Participación sujeta a aprobación y condiciones."
        />
        <meta name="robots" content="index, follow" />
        <link rel="canonical" href="https://tad.driver.ibusiness.com.do/" />
      </Head>
      <div className={styles.landing} lang="es-DO">
        <a className={styles.skipLink} href="#contenido">
          Saltar al contenido
        </a>
        <header className={styles.header}>
          <div className={styles.headerInner}>
            <a
              href="/"
              aria-label="TAD para taxistas, inicio"
              className={styles.brand}
            >
              <Image
                src="/tad-logo-dark-mode.svg"
                alt="TAD"
                width={144}
                height={48}
                priority
              />
              <span>PARA TAXISTAS</span>
            </a>
            <nav aria-label="Navegación principal" className={styles.nav}>
              <a
                href="#calculadora"
                className={styles.navSection}
                onClick={() => trackCalculatorClick("header")}
              >
                Calcula tus oportunidades
              </a>
              <a
                href="#como-participar"
                className={styles.navSection}
                onClick={() =>
                  trackParticipationClick("driver_participation", "header")
                }
              >
                Cómo participar
              </a>
              <a href="#preguntas" className={styles.navSection}>
                Preguntas
              </a>
              <details
                className={styles.mobileMenu}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || !event.currentTarget.open)
                    return;
                  event.preventDefault();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector("summary")?.focus();
                }}
              >
                <summary>Secciones</summary>
                <div>
                  <a
                    href="#calculadora"
                    onClick={(e) => {
                      trackCalculatorClick("header");
                      e.currentTarget
                        .closest("details")
                        ?.removeAttribute("open");
                    }}
                  >
                    Calcular oportunidades
                  </a>
                  <a
                    href="#como-participar"
                    onClick={(e) => {
                      trackParticipationClick("driver_participation", "header");
                      e.currentTarget
                        .closest("details")
                        ?.removeAttribute("open");
                    }}
                  >
                    Cómo participar
                  </a>
                  <a
                    href="#preguntas"
                    onClick={(e) =>
                      e.currentTarget
                        .closest("details")
                        ?.removeAttribute("open")
                    }
                  >
                    Preguntas frecuentes
                  </a>
                </div>
              </details>
              <a
                href="/driver/login"
                className={styles.login}
                onClick={() => trackLoginClick("header")}
              >
                Ingresar <ArrowRight size={16} aria-hidden="true" />
              </a>
            </nav>
          </div>
        </header>

        <main id="contenido" tabIndex={-1}>
          <section
            className={`${styles.container} ${styles.hero}`}
            aria-labelledby="hero-title"
          >
            <div className={styles.heroCopy}>
              <p className={styles.eyebrow}>
                <span aria-hidden="true" /> TAD · PUBLICIDAD EN MOVIMIENTO
              </p>
              <h1 id="hero-title">
                Tus viajes pueden generar
                <br />
                <span>ingresos adicionales.</span>
              </h1>
              <p className={styles.heroDescription}>
                Incorpora publicidad digital a tus recorridos habituales con
                TAD. Explora las compensaciones por campañas elegibles, ventas
                publicitarias aprobadas y conductores referidos activados.
              </p>
              <div className={styles.actions}>
                <a
                  className={styles.primaryButton}
                  href="#calculadora"
                  onClick={() => trackCalculatorClick("hero")}
                >
                  Calcula tus ingresos potenciales
                  <ArrowRight size={18} aria-hidden="true" />
                </a>
                <a
                  className={styles.textLink}
                  href={signupEnabled ? "/register" : "#condiciones"}
                  aria-describedby="driver-hero-participation-note"
                  onClick={() =>
                    trackParticipationClick(
                      signupEnabled ? "driver_signup" : "driver_conditions",
                      "hero",
                    )
                  }
                >
                  {signupEnabled ? "Solicitar registro" : "Ver las condiciones"}{" "}
                  {signupEnabled ? (
                    <ArrowRight size={15} aria-hidden="true" />
                  ) : (
                    <ArrowDown size={15} aria-hidden="true" />
                  )}
                </a>
              </div>
              <p
                id="driver-hero-participation-note"
                className={styles.heroNote}
              >
                <ShieldCheck size={15} aria-hidden="true" />
                {signupEnabled
                  ? "Incorporación e instalación sujetas a revisión, disponibilidad y condiciones del programa."
                  : "Registro público no disponible. Incorporación e instalación sujetas a revisión, disponibilidad y condiciones."}
              </p>
            </div>
            <DriverHeroVisual />
            <div className={styles.heroExperience}>
              <h2 className={styles.channelHeading}>
                Tres formas de participar
              </h2>
              <p className={styles.channelIntro}>
                Elige una oportunidad y conoce cómo funciona.
              </p>
              <ul
                className={styles.heroChannels}
                aria-label="Explora las tres oportunidades para conductores"
              >
                {CHANNELS.map(({ icon: ChannelIcon, ...item }) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={channel === item.id}
                      aria-controls="driver-channel-summary"
                      onClick={() => selectChannel(item.id)}
                    >
                      <ChannelIcon size={19} aria-hidden="true" />
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
              <p
                id="driver-channel-summary"
                className={styles.channelDescription}
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                {selectedChannel.statement}
              </p>
              <DriverChannelJourney channel={channel} />
            </div>
          </section>

          <div className={styles.promiseBar}>
            <div className={styles.container}>
              <span>
                <MonitorPlay size={18} aria-hidden="true" /> Publicidad digital
                a bordo
              </span>
              <span>
                <CarFront size={18} aria-hidden="true" /> Una experiencia para
                taxistas
              </span>
              <span>
                <BadgeCheck size={18} aria-hidden="true" /> Condiciones claras
                desde el inicio
              </span>
            </div>
          </div>

          <section
            className={`${styles.container} ${styles.section}`}
            aria-labelledby="benefits-title"
          >
            <div className={styles.sectionHeading}>
              <p className={styles.eyebrow}>DE TU TAXI A TU PRÓXIMO PASO</p>
              <h2 id="benefits-title">
                Tu taxi ya se mueve.
                <br />
                <span>Haz que cada ruta cuente.</span>
              </h2>
              <p>
                Conoce la propuesta, revisa los requisitos y decide si TAD
                encaja con la forma en que trabajas.
              </p>
            </div>
            <div className={styles.benefitGrid}>
              {benefits.map(({ icon: Icon, chapter, title, text }) => (
                <article
                  className={styles.benefitCard}
                  key={title}
                  data-driver-benefit-chapter
                >
                  <div className={styles.cardTop}>
                    <span className={styles.iconTile}>
                      <Icon size={24} aria-hidden="true" />
                    </span>
                    <span className={styles.benefitChapter}>{chapter}</span>
                  </div>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </article>
              ))}
            </div>
            <figure
              className={styles.passengerScene}
              data-driver-passenger-scene
            >
              <Image
                src={passengerCabin}
                alt="Vista desde el asiento trasero hacia la pantalla del reposacabezas del copiloto"
                unoptimized
                loading="lazy"
              />
              <figcaption className={styles.passengerCaption}>
                <span>DESDE EL ASIENTO TRASERO</span>
                <strong>Así viaja la publicidad.</strong>
                <p>
                  El pasajero ve los mensajes en una pantalla orientada hacia
                  los asientos traseros, durante los viajes.
                </p>
                <small>
                  Imagen ilustrativa. La instalación y las campañas dependen de
                  la disponibilidad y las condiciones del programa.
                </small>
              </figcaption>
            </figure>
            <div className={styles.benefitNext}>
              <p>Explora un escenario de ingresos antes de decidir.</p>
              <a
                className={styles.primaryButton}
                href="#calculadora"
                onClick={() => trackCalculatorClick("benefits")}
              >
                Simula tus ingresos <ArrowRight size={18} aria-hidden="true" />
              </a>
            </div>
          </section>

          <DriverEarningsLab signupEnabled={signupEnabled} />

          <section
            id="como-participar"
            tabIndex={-1}
            className={`${styles.processSection} ${styles.anchor}`}
            aria-labelledby="process-title"
          >
            <div className={`${styles.container} ${styles.processLayout}`}>
              <div className={styles.sectionHeading}>
                <p className={styles.eyebrow}>EL SIGUIENTE PASO, CLARO</p>
                <h2 id="process-title">
                  Así empieza
                  <br />
                  tu recorrido con TAD.
                </h2>
                <p>
                  Primero conoce la propuesta. Después, decide si quieres
                  solicitar tu incorporación.
                </p>
                <a
                  className={styles.textLink}
                  href="#condiciones"
                  onClick={() =>
                    trackParticipationClick("driver_conditions", "process")
                  }
                >
                  Qué necesitas preparar{" "}
                  <ArrowRight size={16} aria-hidden="true" />
                </a>
              </div>
              <ol className={styles.steps}>
                {steps.map((step) => (
                  <li key={step.number}>
                    <span className={styles.stepNumber} aria-hidden="true">
                      {step.number}
                    </span>
                    <div>
                      <h3>{step.title}</h3>
                      <p>{step.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          <section
            id="condiciones"
            tabIndex={-1}
            className={`${styles.container} ${styles.section} ${styles.anchor}`}
            aria-labelledby="requirements-title"
          >
            <div className={styles.sectionHeading}>
              <p className={styles.eyebrow}>ANTES DE EMPEZAR</p>
              <h2 id="requirements-title">
                Lo que necesitas saber.
                <br />
                <span>Desde el principio.</span>
              </h2>
            </div>
            <div className={styles.requirementsGrid}>
              <div className={styles.requirementsCard}>
                <h3>
                  <ClipboardCheck size={22} aria-hidden="true" /> Prepara tu
                  información
                </h3>
                <ul className={styles.requirementsList}>
                  <li>
                    <UserRound size={19} aria-hidden="true" />
                    <div>
                      <strong>Identidad y contacto</strong>
                      <p>
                        Tu nombre completo y un teléfono donde puedan
                        contactarte.
                      </p>
                    </div>
                  </li>
                  <li>
                    <CarFront size={19} aria-hidden="true" />
                    <div>
                      <strong>Datos del vehículo</strong>
                      <p>Modelo y placa del taxi que deseas incorporar.</p>
                    </div>
                  </li>
                  <li>
                    <FileText size={19} aria-hidden="true" />
                    <div>
                      <strong>Revisión de condiciones</strong>
                      <p>
                        Lee los términos y confirma las responsabilidades y
                        condiciones aplicables antes de aceptar.
                      </p>
                    </div>
                  </li>
                </ul>
              </div>
              <aside
                className={styles.conditionsCard}
                aria-labelledby="conditions-title"
              >
                <span className={styles.smallLabel}>
                  <CircleHelp size={17} aria-hidden="true" /> PARA DECIDIR CON
                  CLARIDAD
                </span>
                <h3 id="conditions-title">
                  La solicitud es el inicio,
                  <br />
                  la aprobación es otro paso.
                </h3>
                <p>
                  El registro no activa tu cuenta ni confirma la instalación de
                  una pantalla. La incorporación está sujeta a aprobación y a
                  las condiciones de pago aplicables.
                </p>
                <ul className={styles.conditionsList}>
                  <li>
                    <Check size={17} aria-hidden="true" /> Confirma costos,
                    pagos y responsabilidades.
                  </li>
                  <li>
                    <Check size={17} aria-hidden="true" /> Consulta
                    disponibilidad para tu vehículo y zona.
                  </li>
                  <li>
                    <Check size={17} aria-hidden="true" /> No hay ingresos ni
                    campañas garantizados.
                  </li>
                </ul>
                <a href="/aviso-legal" className={styles.textLink}>
                  Consultar aviso legal{" "}
                  <ArrowRight size={16} aria-hidden="true" />
                </a>
              </aside>
            </div>
          </section>

          <section
            id="preguntas"
            tabIndex={-1}
            className={`${styles.container} ${styles.faqSection} ${styles.anchor}`}
            aria-labelledby="faq-title"
          >
            <div className={styles.sectionHeading}>
              <p className={styles.eyebrow}>HABLEMOS CLARO</p>
              <h2 id="faq-title">
                Preguntas
                <br />
                del camino.
              </h2>
              <p>
                Las respuestas para entender la propuesta y lo que viene
                después.
              </p>
            </div>
            <div className={styles.faqList}>
              {questions.map(({ question, answer }) => (
                <details key={question} className={styles.faqItem}>
                  <summary>
                    {question}
                    <ChevronDown size={20} aria-hidden="true" />
                  </summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
          </section>

          <section
            className={`${styles.container} ${styles.closingSection}`}
            aria-labelledby="closing-title"
          >
            <div className={styles.closingCard}>
              <p className={styles.eyebrow}>TU PRÓXIMO RECORRIDO</p>
              <h2 id="closing-title">
                Conoce la propuesta.
                <br />
                <span>Decide tu próximo paso.</span>
              </h2>
              <p>
                {signupEnabled
                  ? "Solicita tu registro y espera la revisión de tu perfil. La participación requiere aprobación y las condiciones aplicables."
                  : "El registro público no está disponible en este momento. Conoce el proceso y las condiciones. Si ya tienes cuenta, accede a tu portal de conductor."}
              </p>
              <div className={styles.actions}>
                <a
                  className={styles.primaryButton}
                  href={signupEnabled ? "/register" : "#como-participar"}
                  onClick={() =>
                    trackParticipationClick(
                      signupEnabled ? "driver_signup" : "driver_participation",
                      "final",
                    )
                  }
                >
                  {signupEnabled
                    ? "Solicitar registro"
                    : "Conoce cómo participar"}
                  <ArrowRight size={18} aria-hidden="true" />
                </a>
                <a
                  href="/driver/login"
                  className={styles.secondaryButton}
                  onClick={() => trackLoginClick("final")}
                >
                  Ya tengo cuenta
                </a>
              </div>
            </div>
          </section>
        </main>

        <footer className={styles.footer}>
          <div className={`${styles.container} ${styles.footerInner}`}>
            <div>
              <a
                href="/"
                aria-label="TAD para taxistas, inicio"
                className={styles.brand}
              >
                <Image
                  src="/tad-logo-dark-mode.svg"
                  alt="TAD"
                  width={126}
                  height={28}
                />
                <span>PARA TAXISTAS</span>
              </a>
              <p>Publicidad digital. Conexiones en movimiento.</p>
            </div>
            <nav aria-label="Enlaces legales">
              <a href="/aviso-legal">Aviso legal</a>
              <a href="/politica-de-cookies">Política de cookies</a>
              <a href="/politica-de-privacidad">Privacidad</a>
              <a href="/terminos-de-servicio">Términos</a>
              <a href="/driver/login" onClick={() => trackLoginClick("footer")}>
                Portal de conductor
              </a>
              <a href="https://tad.anunciante.ibusiness.com.do/">
                Soy anunciante
              </a>
            </nav>
          </div>
        </footer>
      </div>
    </>
  );
}
