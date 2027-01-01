import React from "react";
import { BarChart3, Eye, Monitor, ShieldCheck, TrendingUp } from "lucide-react";

interface MetricsGridProps {
  data?: {
    totalImpressions?: number;
    totalCompletions?: number;
    playbackEvidence?: {
      legacyMetricBasis: string;
      assetScope: string;
      liveSince: string;
      liveRawImpressions: number;
      liveVerifiedImpressions: number;
      allTimeVerifiedNodes: number;
    };
  };
}

function formatCount(value: unknown): string {
  if (typeof value !== "number") return "—";
  if (!Number.isSafeInteger(value) || value < 0) return "—";
  return value.toLocaleString("es-DO");
}

export function MetricsGrid({ data }: MetricsGridProps) {
  const evidence = data?.playbackEvidence;
  const scopedEvidence =
    evidence?.legacyMetricBasis === "raw_plus_historical" &&
    evidence.assetScope === "videos_and_media_assets" &&
    typeof evidence.liveSince === "string" &&
    Number.isFinite(Date.parse(evidence.liveSince))
      ? evidence
      : undefined;

  const metrics = [
    {
      icon: Eye,
      label: "Impresiones acumuladas",
      value: formatCount(data?.totalImpressions),
      description: "Histórico agregado y registros sin verificar.",
      color: "#FFD400",
    },
    {
      icon: TrendingUp,
      label: "Finalizaciones históricas",
      value: formatCount(data?.totalCompletions),
      description: "Agregado histórico, no certificado.",
      color: "#10b981",
    },
    {
      icon: BarChart3,
      label: "CTR",
      value: "—",
      description: "Sin una tasa de clics validada.",
      color: "#3b82f6",
    },
    {
      icon: Eye,
      label: "Impresiones registradas hoy",
      value: formatCount(scopedEvidence?.liveRawImpressions),
      description: "Incluye eventos sin verificar.",
      color: "#FFD400",
    },
    {
      icon: ShieldCheck,
      label: "Impresiones verificadas hoy",
      value: formatCount(scopedEvidence?.liveVerifiedImpressions),
      description: "Según el registro verificado, sin simulaciones.",
      color: "#10b981",
    },
    {
      icon: Monitor,
      label: "Dispositivos con evidencia verificada",
      value: formatCount(scopedEvidence?.allTimeVerifiedNodes),
      description: "Histórico de dispositivos, no conectividad actual.",
      color: "#10b981",
    },
  ];

  return (
    <div className="mb-8">
      <p className="mb-4 text-sm text-zinc-400">
        — indica datos no disponibles. La evidencia verificada cubre videos y
        archivos de campaña; no certifica todo el histórico.
        {scopedEvidence && (
          <span className="block">
            Corte diario de la API (UTC): {scopedEvidence.liveSince}
          </span>
        )}
      </p>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-6">
        {metrics.map((m) => {
          const Icon = m.icon;
          return (
            <section
              key={m.label}
              aria-label={m.label}
              className="group relative overflow-hidden rounded-3xl border border-white/[0.06] bg-gradient-to-b from-white/[0.05] to-transparent p-6 backdrop-blur-sm transition-all duration-300 hover:-translate-y-1 hover:border-white/[0.12]"
            >
              {/* Watermark */}
              <div
                className="pointer-events-none absolute -bottom-5 -right-5 opacity-[0.04] transition-opacity duration-500 group-hover:opacity-[0.1]"
                aria-hidden="true"
              >
                <Icon className="h-32 w-32" style={{ color: m.color }} />
              </div>

              <div className="flex items-center justify-between">
                <p className="text-[10px] font-black uppercase tracking-widest text-neutral-500">
                  {m.label}
                </p>
                <span
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-black/30"
                  aria-hidden="true"
                >
                  <Icon
                    className="animate-float h-4 w-4"
                    style={{
                      color: m.color,
                      filter: `drop-shadow(0 0 8px ${m.color}55)`,
                    }}
                  />
                </span>
              </div>

              <p
                className="mt-3 font-mono font-black leading-none tracking-tighter text-white"
                style={{
                  fontSize: "clamp(2rem, 4vw, 2.75rem)",
                  textShadow: `0 0 28px ${m.color}26`,
                }}
              >
                {m.value}
              </p>

              <p className="mt-2 text-xs text-zinc-400">{m.description}</p>

              {/* Hairline de acento */}
              <div className="mt-4 flex gap-1" aria-hidden="true">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-1 flex-1 rounded-full transition-colors duration-300"
                    style={{
                      backgroundColor:
                        i === 0 ? m.color : "rgba(255,255,255,0.06)",
                    }}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
