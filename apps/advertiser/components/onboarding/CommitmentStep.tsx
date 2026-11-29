"use client";

import { useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  FileText,
  User,
  Building2,
  Mail,
  Phone,
  Lock,
  Shield,
  UserCheck,
  Database,
} from "lucide-react";

export interface CommitmentForm {
  rnc: string;
  repName: string;
  companyName: string;
  email: string;
  phone: string;
  password: string;
}

export interface CommitmentAgreements {
  representative: boolean;
  terms: boolean;
  content_policy: boolean;
  data_processing: boolean;
}

interface CommitmentStepProps {
  form: CommitmentForm;
  onFormChange: (patch: Partial<CommitmentForm>) => void;
  agreements: CommitmentAgreements;
  onAgreementsChange: (patch: Partial<CommitmentAgreements>) => void;
  campaignSummary: {
    screens: number;
    months: number;
    budget: number;
    city?: string;
  };
  onSubmit: () => void;
  onPrev: () => void;
  isLoading: boolean;
  error: string;
  fieldErrors?: Partial<Record<keyof CommitmentForm, string>>;
}

interface LegalDocument {
  id: keyof CommitmentAgreements;
  icon: React.ElementType;
  title: string;
  description: string;
  fullText: string;
  required: boolean;
  color: string;
  bgColor: string;
  borderColor: string;
}

const LEGAL_DOCUMENTS: LegalDocument[] = [
  {
    id: "representative",
    icon: UserCheck,
    title: "Representante Autorizado",
    description:
      "Confirmo ser el representante legal autorizado del negocio para contratar servicios publicitarios.",
    fullText: `DECLARACIÓN DE REPRESENTANTE AUTORIZADO

Al marcar esta casilla, declaro bajo juramento que:

1. Soy el representante legal debidamente autorizado de la empresa registrada (RNC proporcionado).
2. Tengo facultades suficientes para obligar contractualmente a la empresa en materia de publicidad y marketing.
3. La información corporativa proporcionada (RNC, nombre comercial, datos de contacto) es veraz y actualizada.
4. Me comprometo a notificar a TAD cualquier cambio en la representación legal o estructura societaria.
5. Entiendo que la falsedad en esta declaración faculta a TAD para resolver el contrato inmediatamente y reclamar daños y perjuicios.

Esta declaración tiene carácter de declaración jurada con efectos legales ante las autoridades competentes de la República Dominicana.`,
    required: true,
    color: "text-[#FDCB01]",
    bgColor: "bg-[#FDCB01]/10",
    borderColor: "border-[#FDCB01]/30",
  },
  {
    id: "terms",
    icon: FileText,
    title: "Términos de Servicio",
    description:
      "Acepto los términos y condiciones del servicio de publicidad DOOH de TAD.",
    fullText: `TÉRMINOS DE SERVICIO TAD - PUBLICIDAD DOOH

ENTRE: TAD TECHNOLOGIES S.R.L. (en adelante "TAD") y EL ANUNCIANTE.

1. OBJETO: Contratación de espacios publicitarios en la red de pantallas digitales vehiculares TAD (Digital Out-of-Home).

2. ENTREGA DE CONTENIDOS:
   - El Anunciante provee creativos en formatos aprobados (MP4, WebM, JPG, PNG).
   - TAD realiza control de calidad técnico (resolución, duración, codecs).
   - Plazo de activación: 48h hábiles tras aprobación de creativos.

3. PROGRAMACIÓN Y FRECUENCIA:
   - Rotación cada 30 segundos (configurable por campaña).
   - Exposición garantizada en rutas y horarios contratados.
   - Reportes de impresiones disponibles en panel del anunciante.

4. FACTURACIÓN Y PAGO:
   - Facturación mensual anticipada o según acuerdo comercial.
   - Vencimiento: 15 días hábiles desde emisión de factura.
   - Mora: Interés 1.5% mensual + gastos de cobranza.

5. PROPIEDAD INTELECTUAL:
   - El Anunciante garantiza derechos sobre creativos.
   - Licencia no exclusiva a TAD para exhibición en red DOOH.
   - TAD no adquiere propiedad de marcas ni creativos.

6. RESPONSABILIDAD:
   - TAD garantiza uptime 95% de la red de pantallas.
   - Fuerza mayor exime responsabilidad (desastres, huelgas, regulaciones).
   - Límite de responsabilidad: monto facturado del período afectado.

7. CONFIDENCIALIDAD: Datos de campaña y métricas son confidenciales.

8. JURISDICCIÓN: Tribunales de Santo Domingo, República Dominicana.`,
    required: true,
    color: "text-[#22C55E]",
    bgColor: "bg-[#22C55E]/10",
    borderColor: "border-[#22C55E]/30",
  },
  {
    id: "content_policy",
    icon: Shield,
    title: "Política de Contenido Publicitario",
    description:
      "Acepto la política de contenido: no político, no adulto, no engañoso, cumplimiento legal.",
    fullText: `POLÍTICA DE CONTENIDO PUBLICITARIO TAD

PRINCIPIOS FUNDAMENTALES:
TAD opera una red de pantallas en espacios públicos de acceso general. Todo contenido debe ser apto para todo público y cumplir la legislación dominicana.

CONTENIDO PROHIBIDO (Bloqueo automático + penalización):
❌ Contenido político-partidario, electoral o de propaganda gubernamental
❌ Contenido para adultos, sexualmente sugerente o pornográfico
❌ Publicidad engañosa, falsa o que induzca a error (Ley 358-05)
❌ Promoción de sustancias controladas, tabaco, alcohol a menores
❌ Contenido que incite a violencia, discriminación u odio
❌ Juegos de azar sin licencia oficial (Ley 494-06)
❌ Servicios financieros no regulados por Superintendencia de Bancos
❌ Contenido que viole propiedad intelectual o marcas registradas

CONTENIDO RESTRINGIDO (Requiere aprobación previa):
⚠️ Medicamentos y productos de salud (requiere aval MISPAS)
⚠️ Servicios financieros regulados (requiere aval Superintendencia)
⚠️ Alimentos y bebidas (cumplir NORDOM 53)
⚠️ Concursos y promociones (bases legales registradas)

ESTÁNDARES TÉCNICOS Y ÉTICOS:
✅ Verdad comprobable en claims y beneficios
✅ Respeto a dignidad humana y diversidad
✅ Identificación clara del anunciante (marca visible)
✅ Cumplimiento normas técnicas TAD (safe area, duration, codecs)

PROCESO DE REVISIÓN:
1. Envío de creativos → 2. Revisión automática (IA) → 3. Revisión humana (equipo TAD) → 4. Aprobación/Rechazo con feedback

SANCIONES POR INCUMPLIMIENTO:
- Retiro inmediato de pantalla sin reembolso
- Multa contractual: 50% del valor campaña restante
- Inclusión en lista de anunciantes restringidos (12 meses)
- Reporte a PROCONSUMIDOR si aplica

El Anunciante indemniza a TAD por reclamaciones terceros por contenido ilegal.`,
    required: true,
    color: "text-[#FF8C00]",
    bgColor: "bg-[#FF8C00]/10",
    borderColor: "border-[#FF8C00]/30",
  },
  {
    id: "data_processing",
    icon: Database,
    title: "Tratamiento de Datos",
    description:
      "Autorizo el tratamiento de mis datos personales y corporativos según Ley 172-13 y RGPD.",
    fullText: `AUTORIZACIÓN DE TRATAMIENTO DE DATOS PERSONALES Y CORPORATIVOS

BASE LEGAL: Ley 172-13 (Protección de Datos Personales RD) y Reglamento General de Protección de Datos (RGPD UE 2016/679) por aplicación extraterritorial.

RESPONSABLE DEL TRATAMIENTO:
TAD TECHNOLOGIES S.R.L., RNC: 1-31-XXXXX-X, Av. Winston Churchill, Santo Domingo.
DPO: dpo@tad.do | Tel: +1-809-XXX-XXXX

DATOS RECOPILADOS:
• Datos identificación: RNC, razón social, nombre comercial
• Datos representante: Nombre, cédula, correo, teléfono
• Datos facturación: Dirección fiscal, régimen tributario
• Datos campaña: Métricas, impresiones, ubicaciones, creativos
• Datos navegación: IP, dispositivo, logs de acceso al panel

FINALIDADES:
1. Ejecución contractual: Gestión de campaña, facturación, reportes
2. Obligación legal: Cumplimiento DGII, PROCONSUMIDOR, INDOTEL
3. Interés legítimo: Mejora de servicio, prevención fraude, analíticas agregadas
4. Consentimiento: Comunicaciones comerciales (opcional, revocable)

DESTINATARIOS:
- Procesadores de pago (Stripe, bancos locales) - solo datos facturación
- Proveedores cloud (AWS, Supabase) - bajo cláusulas contractuales tipo
- Autoridades competentes - solo por mandato legal

DERECHOS DEL TITULAR (ARCO+P):
✅ Acceso - Rectificación - Cancelación - Oposición
✅ Portabilidad - Limitación - Olvido - No decisiones automatizadas
Ejercicio: dpo@tad.do | Plazo: 15 días hábiles

CONSERVACIÓN:
- Datos contractuales: 10 años (Código de Comercio Art. 32)
- Datos fiscales: 10 años (Código Tributario Art. 68)
- Datos navegación: 24 meses (interés legítimo)
- Datos marketing: Hasta revocación consentimiento

MEDIDAS DE SEGURIDAD:
🔒 Cifrado AES-256 en reposo, TLS 1.3 en tránsito
🔒 Acceso por roles (RBAC) + MFA obligatorio staff
🔒 Auditorías seguridad anuales (ISO 27001 aligned)
🔒 Plan respuesta incidentes 72h (RGPD Art. 33)

TRANSFERENCIAS INTERNACIONALES:
Servidores en EE.UU. (AWS us-east-1) - Cláusulas Contractuales Tipo UE vigentes.

REVOCACIÓN: En cualquier momento sin efectos retroactivos sobre legalidad previa.

Al aceptar, confirmas haber leído, comprendido y autorizado libremente este tratamiento.`,
    required: true,
    color: "text-[#E51636]",
    bgColor: "bg-[#E51636]/10",
    borderColor: "border-[#E51636]/30",
  },
];

const inputClass =
  "min-h-12 w-full rounded-xl border bg-black/60 px-4 py-3 text-base text-white placeholder:text-zinc-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FDCB01] disabled:opacity-60";

const FIELDS = [
  {
    key: "rnc",
    label: "RNC / Cédula del negocio",
    icon: FileText,
    placeholder: "1-31-00000-1",
    autoComplete: "off",
    type: "text",
  },
  {
    key: "repName",
    label: "Representante autorizado",
    icon: User,
    placeholder: "Nombre completo",
    autoComplete: "name",
    type: "text",
  },
  {
    key: "companyName",
    label: "Nombre del negocio / Marca",
    icon: Building2,
    placeholder: "Tu marca",
    autoComplete: "organization",
    type: "text",
  },
  {
    key: "email",
    label: "Correo corporativo",
    icon: Mail,
    placeholder: "contacto@tuempresa.com",
    autoComplete: "email",
    type: "email",
  },
  {
    key: "phone",
    label: "Teléfono de contacto",
    icon: Phone,
    placeholder: "809-555-0000",
    autoComplete: "tel",
    type: "tel",
  },
  {
    key: "password",
    label: "Contraseña",
    icon: Lock,
    placeholder: "Mínimo 8 caracteres",
    autoComplete: "new-password",
    type: "password",
  },
] as const;

const FIELD_IDS: Record<keyof CommitmentForm, string> = {
  rnc: "ob-rnc",
  repName: "ob-rep",
  companyName: "ob-company",
  email: "ob-email",
  phone: "ob-phone",
  password: "ob-pass",
};

export default function CommitmentStep({
  form,
  onFormChange,
  agreements,
  onAgreementsChange,
  campaignSummary,
  onSubmit,
  onPrev,
  isLoading,
  error,
  fieldErrors = {},
}: CommitmentStepProps) {
  const [showPassword, setShowPassword] = useState(false);
  const accepted = LEGAL_DOCUMENTS.filter((doc) => agreements[doc.id]).length;
  const allAgreed = Object.values(agreements).every((value) => value);

  return (
    <section className="flex flex-1 flex-col">
      <header className="pb-6 pt-4">
        <p className="text-xs font-bold uppercase tracking-wider text-[#FDCB01]">
          Datos y acuerdos
        </p>
        <h1 className="mt-2 text-3xl font-black leading-tight text-white">
          Registra tu negocio
        </h1>
        <p className="mt-2 text-sm leading-6 text-zinc-300">
          Revisa tu plan, completa tus datos y acepta los documentos para
          solicitar una revisión comercial.
        </p>
        <div className="mt-4 rounded-xl border border-white/10 bg-black/50 p-4">
          <p className="text-sm text-zinc-300">Plan simulado · Sin ITBIS</p>
          <p className="mt-1 text-sm font-medium text-white">
            {campaignSummary.city && `${campaignSummary.city} · `}
            {campaignSummary.screens} pantallas · {campaignSummary.months}{" "}
            {campaignSummary.months === 1 ? "mes" : "meses"}
          </p>
          <p className="mt-2 text-2xl font-black tabular-nums text-white">
            RD$ {campaignSummary.budget.toLocaleString("es-DO")}
          </p>
          <p className="mt-2 text-sm text-zinc-400">
            No reserva pantallas ni confirma un cobro.
          </p>
        </div>
      </header>

      <form
        aria-label="Registro del anunciante"
        aria-busy={isLoading}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isLoading && allAgreed) onSubmit();
        }}
        noValidate
        className="min-w-0 space-y-6 rounded-2xl border border-white/10 bg-[#121212]/80 p-4 sm:p-6"
      >
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-sm text-red-300"
          >
            <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <p>{error}</p>
          </div>
        )}

        <fieldset disabled={isLoading} className="min-w-0 space-y-4">
          <legend className="mb-2 text-lg font-bold text-white">
            Información del negocio
          </legend>
          <p className="text-sm text-zinc-400">
            Todos los campos son obligatorios.
          </p>
          {FIELDS.map((field) => {
            const id = FIELD_IDS[field.key];
            const message = fieldErrors[field.key];
            const isPassword = field.key === "password";
            const Icon = field.icon;
            return (
              <div key={field.key} className="min-w-0">
                <label
                  htmlFor={id}
                  className="mb-2 block text-sm font-semibold text-zinc-200"
                >
                  {field.label}
                </label>
                <div className="relative flex min-w-0 items-center gap-2">
                  <Icon
                    className="pointer-events-none absolute left-3 h-4 w-4 text-zinc-400"
                    aria-hidden="true"
                  />
                  <input
                    id={id}
                    name={field.key}
                    type={isPassword && showPassword ? "text" : field.type}
                    value={form[field.key]}
                    onChange={(event) =>
                      onFormChange({ [field.key]: event.target.value })
                    }
                    placeholder={field.placeholder}
                    autoComplete={field.autoComplete}
                    required
                    minLength={isPassword ? 8 : undefined}
                    aria-invalid={message ? true : undefined}
                    aria-describedby={
                      message
                        ? `${id}-error`
                        : isPassword
                          ? `${id}-hint`
                          : undefined
                    }
                    className={`${inputClass} min-w-0 pl-10 ${message ? "border-red-400" : "border-white/10"}`}
                  />
                  {isPassword && (
                    <button
                      type="button"
                      aria-label={
                        showPassword
                          ? "Ocultar contraseña"
                          : "Mostrar contraseña"
                      }
                      aria-pressed={showPassword}
                      aria-controls={id}
                      onClick={() => setShowPassword((value) => !value)}
                      className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-white/10 text-zinc-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FDCB01]"
                    >
                      {showPassword ? (
                        <EyeOff className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-5 w-5" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
                {message ? (
                  <p id={`${id}-error`} className="mt-2 text-sm text-red-300">
                    {message}
                  </p>
                ) : isPassword ? (
                  <p id={`${id}-hint`} className="mt-2 text-sm text-zinc-400">
                    Usa al menos 8 caracteres.
                  </p>
                ) : null}
              </div>
            );
          })}
        </fieldset>

        <fieldset disabled={isLoading} className="min-w-0 space-y-3">
          <legend className="mb-2 text-lg font-bold text-white">
            Documentos legales obligatorios
          </legend>
          <p className="text-sm leading-6 text-zinc-300">
            Lee cada documento y marca su casilla si estás de acuerdo. Abrir un
            documento no significa aceptarlo.
          </p>
          <p role="status" className="text-sm font-semibold text-[#FDCB01]">
            {accepted} de {LEGAL_DOCUMENTS.length} aceptados
          </p>
          {LEGAL_DOCUMENTS.map((doc) => (
            <LegalDocumentCard
              key={doc.id}
              doc={doc}
              checked={agreements[doc.id]}
              onChange={onAgreementsChange}
            />
          ))}
        </fieldset>

        <p className="text-sm leading-6 text-zinc-400">
          La solicitud queda pendiente de revisión. El envío no activa una
          campaña ni confirma un pago.
        </p>
        <div className="flex flex-col gap-3">
          <button
            type="submit"
            disabled={isLoading || !allAgreed}
            className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#FDCB01] px-4 py-3 text-sm font-black text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? (
              <Loader2
                className="h-5 w-5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <BadgeCheck className="h-5 w-5" aria-hidden="true" />
            )}
            {isLoading ? "Enviando solicitud..." : "Enviar solicitud"}
          </button>
          {!allAgreed && (
            <p className="text-center text-sm text-zinc-400">
              Acepta los cuatro documentos para habilitar el envío.
            </p>
          )}
          <button
            type="button"
            onClick={onPrev}
            disabled={isLoading}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm font-semibold text-zinc-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FDCB01] disabled:opacity-50"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Ajustar simulación
          </button>
        </div>
      </form>
    </section>
  );
}

function LegalDocumentCard({
  doc,
  checked,
  onChange,
}: {
  doc: LegalDocument;
  checked: boolean;
  onChange: (patch: Partial<CommitmentAgreements>) => void;
}) {
  const Icon = doc.icon;
  const titleId = `agreement-${doc.id}-title`;
  const descriptionId = `agreement-${doc.id}-description`;

  return (
    <section className="min-w-0 rounded-xl border border-white/10 bg-black/30 p-3">
      <div className="flex items-start gap-3">
        <Icon
          className="mt-1 h-5 w-5 shrink-0 text-[#FDCB01]"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <h3 id={titleId} className="text-sm font-bold text-white">
            {doc.title}
          </h3>
          <p
            id={descriptionId}
            className="mt-1 text-sm leading-6 text-zinc-300"
          >
            {doc.description}
          </p>
        </div>
      </div>
      <details className="mt-3">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold text-[#FDCB01] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FDCB01]">
          Leer documento: {doc.title}
        </summary>
        <p className="whitespace-pre-wrap break-words rounded-lg bg-black/40 p-3 text-sm leading-6 text-zinc-200">
          {doc.fullText}
        </p>
      </details>
      <label className="mt-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-white/10 px-3 py-2 text-sm text-zinc-200">
        <input
          type="checkbox"
          name={doc.id}
          checked={checked}
          required={doc.required}
          aria-describedby={descriptionId}
          onChange={(event) => onChange({ [doc.id]: event.target.checked })}
          className="h-5 w-5 shrink-0 accent-[#FDCB01] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FDCB01]"
        />
        Acepto: {doc.title}
      </label>
    </section>
  );
}
