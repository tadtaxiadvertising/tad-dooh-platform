import Head from "next/head";

/**
 * The legacy wizard had no persistence contract and collected bank details.
 * Keep this route inert until referral attribution and onboarding are verified.
 */
export default function DriverOnboarding() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0a0a0a] px-4 py-12 text-white">
      <Head>
        <title>Incorporación | TAD DRIVER</title>
      </Head>
      <section
        aria-labelledby="legacy-onboarding-title"
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121519] p-6 sm:p-8"
      >
        <p className="text-sm font-semibold text-[#FFC400]">TAD DRIVER</p>
        <h1 id="legacy-onboarding-title" className="mt-3 text-3xl font-bold">
          Esta vía de incorporación no está disponible.
        </h1>
        <p className="mt-4 leading-relaxed text-zinc-300">
          No introduzcas datos bancarios aquí. Si llegaste mediante una
          invitación, esta página no registra ni valida el referido.
        </p>
        <p className="mt-3 leading-relaxed text-zinc-300">
          Puedes consultar las condiciones del programa o acceder a tu cuenta
          existente. Ninguna de estas acciones confirma la atribución del
          referido.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <a
            className="rounded-lg bg-[#FFC400] px-5 py-3 font-semibold text-[#101010]"
            href="/"
          >
            Conocer el programa
          </a>
          <a
            className="rounded-lg border border-white/30 px-5 py-3 font-semibold"
            href="/driver/login"
          >
            Acceder a mi cuenta
          </a>
        </div>
      </section>
    </main>
  );
}
