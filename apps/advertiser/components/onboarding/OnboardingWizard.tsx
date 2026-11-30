"use client";

import { TADLogo } from "@tad/ui/components/TADLogo";

import { useEffect, useRef } from "react";
import { useReducedMotion } from "framer-motion";
import { ChevronLeft } from "lucide-react";
import clsx from "clsx";

interface OnboardingWizardProps<T extends number> {
  step: T;
  totalSteps: number;
  children: React.ReactNode;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  stepLabels?: string[];
  className?: string;
  navigationLocked?: boolean;
  outcomeUncertain?: boolean;
}

export function OnboardingWizard<T extends number>({
  step,
  totalSteps,
  children,
  onPrev,
  onClose,
  stepLabels,
  className,
  navigationLocked = false,
  outcomeUncertain = false,
}: OnboardingWizardProps<T>) {
  const reduceMotion = useReducedMotion();
  const content = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  const previousOutcome = useRef(outcomeUncertain);
  useEffect(() => {
    if (
      previousStep.current !== step ||
      previousOutcome.current !== outcomeUncertain
    ) {
      content.current?.focus();
    }
    previousOutcome.current = outcomeUncertain;
  }, [step, outcomeUncertain]);
  useEffect(() => {
    const before = previousStep.current;
    previousStep.current = step;
    if (before === step || reduceMotion !== false || !content.current?.animate)
      return;
    const feedback = content.current.animate(
      [
        { transform: `translateX(${step > before ? 12 : -12}px)` },
        { transform: "translateX(0)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
    return () => feedback.cancel();
  }, [step, reduceMotion]);

  return (
    <div
      className={clsx(
        "min-h-screen bg-[#0a0a0a] flex flex-col items-center relative overflow-hidden font-sans",
        className,
      )}
    >
      <div className="fixed inset-0 pointer-events-none" aria-hidden="true">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-[300px] bg-tad-yellow/[0.04] blur-[120px] rounded-full" />
        <div className="absolute bottom-0 right-0 w-[400px] h-[400px] bg-[#22C55E]/[0.03] blur-[100px] rounded-full" />
      </div>
      <div className="relative z-10 flex w-full max-w-lg items-center justify-between gap-3 px-4 pb-4 pt-6">
        <button
          type="button"
          aria-label={step > 1 ? "Volver al paso anterior" : "Volver al acceso"}
          disabled={navigationLocked}
          onClick={() => {
            if (!navigationLocked) (step > 1 ? onPrev : onClose)();
          }}
          className="w-11 h-11 flex items-center justify-center rounded-2xl bg-white/5 border border-white/5 text-gray-400 hover:text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FDCB01] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <ChevronLeft className="w-5 h-5" aria-hidden="true" />
        </button>
        <div className="flex-1 min-w-0">
          <TADLogo variant="dark" className="h-6 mb-1" />
          <p className="text-xs font-bold uppercase tracking-wider text-[#FDCB01]">
            TAD Anunciantes
          </p>
          <p className="mt-1 text-sm text-zinc-300">
            {outcomeUncertain
              ? "Verificación del registro"
              : step === totalSteps
                ? "Solicitud recibida"
                : `Paso ${step} de ${totalSteps - 1}`}
          </p>
        </div>
      </div>
      {!outcomeUncertain && (
        <ol
          aria-label="Progreso de incorporación"
          className="relative z-10 mb-5 grid w-full max-w-lg grid-cols-2 gap-2 px-4 sm:grid-cols-4"
        >
          {Array.from({ length: totalSteps }, (_, index) => index + 1).map(
            (index) => (
              <li
                key={index}
                aria-current={step === index ? "step" : undefined}
                className={clsx(
                  "min-w-0 rounded-lg border px-2 py-2 text-xs leading-4",
                  step === index
                    ? "border-[#FDCB01]/60 bg-[#FDCB01]/10 font-bold text-[#FDCB01]"
                    : "border-white/10 text-zinc-300",
                )}
              >
                <span>
                  {index}. {stepLabels?.[index - 1] || `Paso ${index}`}
                </span>
                <span
                  aria-hidden="true"
                  className={clsx(
                    "mt-2 block h-1 rounded-full",
                    step >= index ? "bg-[#FDCB01]" : "bg-white/10",
                  )}
                />
              </li>
            ),
          )}
        </ol>
      )}
      <div className="relative z-10 flex w-full max-w-lg flex-1 flex-col px-4 pb-8">
        <div
          key={step}
          ref={content}
          tabIndex={-1}
          role="region"
          aria-label={
            outcomeUncertain
              ? "Verificación del registro"
              : stepLabels?.[step - 1] || `Paso ${step}`
          }
          className="flex flex-1 flex-col focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FDCB01]"
        >
          {children}
        </div>
        <div className="pt-6 text-center">
          <p className="text-[8px] text-gray-400 font-bold uppercase tracking-[0.5em]">
            TAD TECHNOLOGIES © 2026
          </p>
        </div>
      </div>
    </div>
  );
}
