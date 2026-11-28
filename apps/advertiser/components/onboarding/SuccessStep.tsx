"use client";

import { CheckCircle2, ArrowRight } from "lucide-react";

interface SuccessStepProps {
  onContinue: () => void;
  campaignData?: {
    companyName: string;
    screens: number;
    months: number;
    budget: number | null;
    impressions: number;
  };
}

const NEXT_STEPS = [
  "Revisión de la solicitud por el equipo TAD",
  "Validación de creatividades y confirmación de pago",
  "Activación en pantallas en ruta",
  "Primer reporte de impresiones reales",
];

export default function SuccessStep({
  onContinue,
  campaignData,
}: SuccessStepProps) {
  return (
    <section
      aria-labelledby="advertiser-receipt-title"
      className="flex flex-1 flex-col gap-6 py-6"
    >
      <div className="text-center">
        <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full border border-[#FDCB01]/25 bg-[#FDCB01]/10">
          <CheckCircle2 className="h-8 w-8 text-[#FDCB01]" aria-hidden="true" />
        </div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wider text-[#FDCB01]">
          Solicitud recibida
        </p>
        <h1
          id="advertiser-receipt-title"
          className="text-3xl font-black leading-tight text-white"
        >
          Tu solicitud fue registrada
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-zinc-300">
          Registramos tu solicitud. Tu cuenta está pendiente de revisión y tu
          campaña permanecerá inactiva hasta completar las aprobaciones y el
          pago correspondiente.
        </p>
      </div>

      <section
        aria-labelledby="advertiser-receipt-summary"
        className="min-w-0 rounded-2xl border border-white/10 bg-black/60 p-5"
      >
        <h2
          id="advertiser-receipt-summary"
          className="text-sm font-bold text-white"
        >
          Resumen de registro
        </h2>
        <p className="mt-2 text-sm font-semibold text-[#FDCB01]">
          Pendiente de revisión y pago
        </p>
        {campaignData && (
          <dl className="mt-4 space-y-3 text-sm">
            <div>
              <dt className="text-zinc-400">Negocio</dt>
              <dd className="break-words font-bold text-white">
                {campaignData.companyName}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-400">Configuración solicitada</dt>
              <dd className="text-white">
                {campaignData.screens} pantallas · {campaignData.months}{" "}
                {campaignData.months === 1 ? "mes" : "meses"}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-400">Impactos estimados</dt>
              <dd className="text-white tabular-nums">
                {campaignData.impressions.toLocaleString("es-DO")}
              </dd>
            </div>
          </dl>
        )}
        <dl className="mt-4 border-t border-white/10 pt-4">
          <dt className="text-sm text-zinc-300">
            Subtotal registrado (sin ITBIS):
          </dt>
          <dd className="mt-1 break-words text-xl font-black tabular-nums text-white">
            {campaignData?.budget != null
              ? `RD$ ${campaignData.budget.toLocaleString("es-DO")}`
              : "Pendiente de confirmación"}
          </dd>
        </dl>
      </section>

      {campaignData?.budget == null && (
        <p role="status" className="text-sm leading-6 text-zinc-300">
          No pudimos confirmar el importe en la respuesta del registro. Consulta
          el estado de tu solicitud en el portal sin volver a registrarte.
        </p>
      )}

      <section aria-labelledby="advertiser-receipt-next">
        <h2
          id="advertiser-receipt-next"
          className="mb-3 text-lg font-bold text-white"
        >
          Próximos pasos
        </h2>
        <ol className="space-y-3">
          {NEXT_STEPS.map((label, index) => (
            <li
              key={label}
              className="flex items-start gap-3 text-sm leading-6 text-zinc-300"
            >
              <span
                aria-hidden="true"
                className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-white/10 text-xs font-bold text-[#FDCB01]"
              >
                {index + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
      </section>

      <button
        type="button"
        onClick={onContinue}
        className="flex min-h-[52px] w-full items-center justify-center gap-3 rounded-xl bg-[#FDCB01] px-4 py-3 text-sm font-black text-black hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
      >
        Ir a iniciar sesión
        <ArrowRight className="h-5 w-5" aria-hidden="true" />
      </button>
    </section>
  );
}
