---
type: plan
status: maintained
reviewed: 2026-10-31
area: frontend
tags: [tad/reference, tad/area/frontend]
---

# Storyboard TAD — dos historias, una experiencia

**Principio:** una landing de producto para comprender, probar y
continuar con el onboarding real; no reemplaza contratos ni operaciones.

| Escena | Interacción y resultado |
| --- | --- |
| 1. Ciudad en movimiento | Hero con dos perspectivas (Anunciante y Conductor). Cambia titular, escena, beneficio, FAQ y CTA sin navegación forzada. |
| 2. Vida de la campaña | Cuatro hitos accesibles: preparar → pantalla → reproducción → reporte. Sin autoplay, controles por teclado. |
| 3. Laboratorio del anunciante | Ciudad, objetivo, presupuesto RD$5,000–150,000 y creatividad ficticia. Sin alcance o disponibilidad prometidos. |
| 4. Laboratorio del conductor | Quince slots ilustrativos, CPA de ejemplo, desglose R6 y advertencias sobre elegibilidad y liquidación. |
| 5. Métricas con contexto | Diferenciar reproducción, impresión estimada, reporte y venta aprobada. No equivalencias falsas. |
| 6. Dos historias y FAQ | Tarjetas editoriales SSR de Anunciante y Conductor; preguntas reactivas al perfil; contenido sin JavaScript. |
| 7. Próximo paso | Acceso al anunciante / portal de taxista; registro solo con gate validado; enlaces seguros y evidentes. |

Flujo de exploración: **Selecciona → Prueba → Comprende → Continúa**.
En móvil el Hero prioriza CTA y lectura, sin vídeos obligatorios. Sin
JavaScript permanecen los textos de ambos públicos, explicación de
métricas y enlaces legales/portal.

Eventos con consentimiento: `landing_view`, `perspective_selected`,
`story_step_viewed`, `budget_demo_used`, `earnings_demo_used`,
`cta_clicked`. No guardar query completa, token o información personal.

Criterios: exactamente 2 botones por selector, 2 tarjetas editoriales,
2 conjuntos de FAQ, cero destinos comerciales de administración;
rutas privadas operan sin cambios. Tests, screenshot y QA se registran
en `05-qa-handoff.md`.

## Contrato CRO vigente (2026-12-11)

Los eventos de las landing pages son analítica comercial opcional; no son
telemetría contractual, liquidaciones, impresiones verificadas ni registros
de incorporación. Se envían únicamente con consentimiento vigente, sin query,
fragmento, título ni referrer. El proveedor puede añadir metadatos propios:
la configuración y entrega reales deben verificarse por separado.

| Evento | Campos de aplicación | Semántica |
| --- | --- | --- |
| `landing_view` | `role` | Una visita consentida por montaje, tras cargar el script. |
| `story_step_viewed` | `role`, `step` | Cambio deliberado de capítulo, no selección inicial. |
| `simulator_engaged` | `role` | Primer cambio efectivo consentido en la calculadora, una vez por montaje. KPI común. |
| `earnings_demo_used` | `role` | Indicador histórico Driver de primer cambio consentido. |
| `budget_demo_used` | `role`, `city`, `objective`, `screens`, `months`, `includeProduction` | Indicador histórico Anunciante de cambios confirmados de configuración ilustrativa. No comparar su recuento con Driver. |
| `cta_clicked` | `role`, `destination`, `placement` | Activación deliberada del enlace; no conversión real. |

El evento histórico `perspective_selected` del storyboard no corresponde a
un selector vigente y no debe reintroducirse por compatibilidad documental.

La lista de campos del presupuesto es explícita: ciudad `sd/stgo`, objetivo
`awareness/launch/local`, pantallas enteras 1–15, meses enteros 1–12 y
producción booleana. Un snapshot fuera de contrato no se envía. No incorporar
marca, creatividad, archivos, importes, códigos de referido, identificadores
ni información de formularios. La ciudad es el escenario elegido, no la
ubicación real del visitante.

La revisión de código no identificó consumidores del detalle de presupuesto
fuera de la landing, pruebas y documentación. No equivale a verificar informes
externos. Mantener el contrato histórico hasta comprobar su uso en Umami y
acordar la retirada de campos innecesarios; para nuevos KPI usar
`simulator_engaged`. No sumar ambos eventos como usuarios únicos.
No se confirma entrega por emitir un intento; no se almacenan ni reenvían
eventos denegados. No modificar datos históricos ni activar el registro.
