"use client";

import { TADLogo } from "@tad/ui/components/TADLogo";

import React, { FormEvent, useEffect, useRef, useState } from "react";
import axios from "axios";
import Link from "next/link";
import { TadButton, TadCard, TadInput, TadProgress } from "@tad/ui";

type RegistrationStep = 1 | 2 | 3;

const STEPS = [
  {
    label: "Tu perfil",
    title: "Empecemos contigo",
    description: "Indícanos tu nombre y el teléfono que usarás para acceder.",
  },
  {
    label: "Tu vehículo",
    title: "Cuéntanos sobre tu vehículo",
    description: "Completa los datos del vehículo que incorporarás a TAD.",
  },
  {
    label: "Seguridad",
    title: "Protege tu cuenta",
    description: "Crea una contraseña para acceder a tu portal de conductor.",
  },
] as const;

type RegistrationForm = {
  name: string;
  phone: string;
  vehicleModel: string;
  licensePlate: string;
  password: string;
  confirmPassword: string;
};

const INITIAL_FORM: RegistrationForm = {
  name: "",
  phone: "",
  vehicleModel: "",
  licensePlate: "",
  password: "",
  confirmPassword: "",
};

function validateStep(
  step: RegistrationStep,
  form: RegistrationForm,
): Partial<Record<keyof RegistrationForm, string>> {
  if (step === 1) {
    return {
      ...(!form.name.trim() && { name: "Escribe tu nombre completo." }),
      ...(!form.phone.trim() && { phone: "Escribe tu teléfono." }),
    };
  }
  if (step === 2) {
    return {
      ...(!form.vehicleModel.trim() && {
        vehicleModel: "Escribe el modelo de tu vehículo.",
      }),
      ...(!form.licensePlate.trim() && { licensePlate: "Escribe tu placa." }),
    };
  }
  return {
    ...(form.password.length < 6 && {
      password: "Usa al menos 6 caracteres.",
    }),
    ...(form.password !== form.confirmPassword && {
      confirmPassword: "Las contraseñas no coinciden.",
    }),
  };
}

function getBackendMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const message = error.response?.data?.message;
    if (Array.isArray(message)) return message.join(", ");
    if (typeof message === "string" && message.trim()) return message;
  }
  return "No se pudo completar el registro. Revisa tu conexión e inténtalo de nuevo.";
}

export function DriverRegistrationWizard() {
  const [step, setStep] = useState<RegistrationStep>(1);
  const [form, setForm] = useState<RegistrationForm>(INITIAL_FORM);
  const [loading, setLoading] = useState(false);
  const submissionLocked = useRef(false);
  const [error, setError] = useState("");
  const [showFieldErrors, setShowFieldErrors] = useState(false);
  const [success, setSuccess] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(step);
  const currentStep = STEPS[step - 1];
  const fieldErrors = showFieldErrors ? validateStep(step, form) : {};

  useEffect(() => {
    if (previousStep.current !== step || success) {
      headingRef.current?.focus();
    }
    previousStep.current = step;
  }, [step, success]);

  const updateField = (field: keyof RegistrationForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  const handleBack = () => {
    if (submissionLocked.current) return;
    setError("");
    setShowPassword(false);
    setShowFieldErrors(false);
    setStep((current) => Math.max(1, current - 1) as RegistrationStep);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submissionLocked.current) return;
    setError("");
    const errors = validateStep(step, form);
    const firstInvalid = Object.keys(errors)[0];
    if (firstInvalid) {
      setShowFieldErrors(true);
      const input = event.currentTarget.elements.namedItem(firstInvalid);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }

    setShowFieldErrors(false);
    if (step < 3) {
      setStep(step === 1 ? 2 : 3);
      return;
    }

    setSuccess("");

    // Guard consecutive submit events before React renders the loading state.
    submissionLocked.current = true;
    setLoading(true);
    try {
      await axios.post("/api/proxy/auth/driver/register", {
        name: form.name.trim(),
        phone: form.phone.trim(),
        password: form.password,
        vehicleModel: form.vehicleModel.trim(),
        licensePlate: form.licensePlate.trim(),
      });
      setForm(INITIAL_FORM);
      setShowPassword(false);
      setSuccess(
        "Solicitud registrada. Tu perfil quedó pendiente de aprobación y pago.",
      );
    } catch (requestError) {
      submissionLocked.current = false;
      setError(getBackendMessage(requestError));
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <TadCard
        variant="elevated"
        padding="lg"
        className="w-full max-w-lg text-center"
      >
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-400/10 text-2xl text-emerald-300">
          ✓
        </div>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-2xl font-black text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD400]"
        >
          Solicitud recibida
        </h1>
        <p role="status" className="mt-3 text-sm leading-6 text-zinc-300">
          {success}
        </p>
        <Link
          href="/driver/login"
          className="mt-7 inline-flex min-h-11 items-center justify-center rounded-xl bg-[#FFD400] px-5 py-3 text-sm font-bold text-black transition hover:bg-[#ffe45c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFD400] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0a]"
        >
          Ir a iniciar sesión
        </Link>
      </TadCard>
    );
  }

  return (
    <TadCard variant="elevated" padding="lg" className="w-full max-w-lg">
      <div className="mb-6">
        <TADLogo variant="dark" className="h-9 mb-4" />
        <p className="text-xs font-black uppercase tracking-[0.2em] text-[#FFD400]">
          Registro de conductor
        </p>
        <h1 className="mt-2 text-2xl font-black text-white">
          Únete a la red TAD
        </h1>
        <p className="mt-2 text-sm leading-6 text-zinc-400">
          Completa tu solicitud en tres pasos. La incorporación está sujeta a
          aprobación administrativa y a las condiciones del programa.
        </p>
      </div>

      <TadProgress
        value={step - 1}
        max={3}
        label={`Paso ${step} de 3`}
        aria-valuetext={`${step - 1} de 3 pasos completados`}
        className="mb-3"
      />
      <ol
        aria-label="Pasos del registro"
        className="mb-7 grid grid-cols-3 gap-2 text-xs font-bold"
      >
        {STEPS.map((item, index) => (
          <li
            key={item.label}
            aria-current={index + 1 === step ? "step" : undefined}
            className={index + 1 === step ? "text-[#FFD400]" : "text-zinc-400"}
          >
            {item.label}
          </li>
        ))}
      </ol>

      <h2
        id="registration-step-title"
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-bold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD400]"
      >
        {currentStep.title}
      </h2>
      <p className="mb-5 mt-2 text-sm leading-6 text-zinc-400">
        {currentStep.description}
      </p>

      <form
        onSubmit={handleSubmit}
        noValidate
        aria-labelledby="registration-step-title"
        aria-busy={loading}
      >
        {step === 1 && (
          <div className="space-y-4">
            <TadInput
              label="Nombre completo"
              name="name"
              error={fieldErrors.name}
              autoComplete="name"
              placeholder="Ej. María Pérez"
              value={form.name}
              onChange={(event) => updateField("name", event.target.value)}
              required
            />
            <TadInput
              label="Teléfono"
              name="phone"
              error={fieldErrors.phone}
              type="tel"
              autoComplete="tel"
              placeholder="Ej. 809 555 0101"
              value={form.phone}
              onChange={(event) => updateField("phone", event.target.value)}
              required
            />
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <TadInput
              label="Modelo del vehículo"
              name="vehicleModel"
              error={fieldErrors.vehicleModel}
              placeholder="Ej. Toyota Prius"
              value={form.vehicleModel}
              onChange={(event) =>
                updateField("vehicleModel", event.target.value)
              }
              required
            />
            <TadInput
              label="Placa"
              name="licensePlate"
              error={fieldErrors.licensePlate}
              placeholder="Ej. A123456"
              value={form.licensePlate}
              onChange={(event) =>
                updateField("licensePlate", event.target.value)
              }
              required
            />
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <TadInput
              label="Contraseña"
              name="password"
              error={fieldErrors.password}
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              disabled={loading}
              value={form.password}
              onChange={(event) => updateField("password", event.target.value)}
              hint="Usa al menos 6 caracteres."
              required
              minLength={6}
            />
            <TadInput
              label="Confirmar contraseña"
              name="confirmPassword"
              error={fieldErrors.confirmPassword}
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              disabled={loading}
              value={form.confirmPassword}
              onChange={(event) =>
                updateField("confirmPassword", event.target.value)
              }
              required
              minLength={6}
            />
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-zinc-200">
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(event) => setShowPassword(event.target.checked)}
                disabled={loading}
                className="h-5 w-5 shrink-0 accent-[#FFD400] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD400]"
              />
              Mostrar contraseñas
            </label>
            <p className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-xs leading-5 text-zinc-400">
              Al enviar, tu solicitud queda pendiente de aprobación y pago. Esta
              pantalla es informativa y no activa una cuenta automáticamente.
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm font-medium text-rose-400">
            {error}
          </p>
        )}

        <div aria-live="polite" className="mt-7 flex gap-3">
          {step > 1 && (
            <TadButton
              type="button"
              variant="ghost"
              onClick={handleBack}
              disabled={loading}
            >
              Atrás
            </TadButton>
          )}
          {step < 3 ? (
            <TadButton type="submit" fullWidth>
              Continuar
            </TadButton>
          ) : (
            <TadButton
              type="submit"
              fullWidth
              isLoading={loading}
              loadingText="Registrando..."
            >
              Crear cuenta
            </TadButton>
          )}
        </div>
      </form>

      <p className="mt-6 text-center text-sm text-zinc-400">
        ¿Ya tienes cuenta?{" "}
        <Link
          href="/driver/login"
          className="font-bold text-[#FFD400] underline-offset-4 hover:underline"
        >
          Inicia sesión
        </Link>
      </p>
    </TadCard>
  );
}
