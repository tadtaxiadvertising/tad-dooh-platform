# ADR propuesta: autorización comercial y sesiones del conductor

Estado: propuesta, no habilitada. Seguimiento: #825. Base revisada: `1cbbc97d02f26f2b13f01a99f588b5d49a859feb`.

## Principios

La identidad autenticada, el estado comercial, la titularidad y el permiso de una operación son controles distintos. Las sesiones tradicionales y OAuth deben llegar al mismo contrato de autorización, sin cambiar las condiciones comerciales por el mero hecho de cambiar el emisor.

## Matriz propuesta

| Operación | Pendiente de pago | Operativo | Bloqueado |
| --- | --- | --- | --- |
| Verificar identidad propia | Sí | Sí | Sí |
| Consultar perfil y estado de incorporación propios | Sí, con sesión válida | Sí, con sesión válida | Regularización según política |
| Aceptar contrato propio | Según flujo vigente | Según flujo vigente | Según flujo vigente |
| Configurar datos bancarios propios | Según validaciones vigentes | Según validaciones vigentes | Pendiente de política |
| Completar incorporación | Solo si cumple requisitos vigentes | Solo si cumple requisitos vigentes | Sin reactivación implícita |
| Consultar saldo e historial propios | Según permisos vigentes | Según permisos vigentes | Pendiente de política |
| Solicitar retiro | No ampliar acceso | Según controles vigentes | Pendiente de política |
| Confirmar/rechazar retiro ajeno o modificar suscripción | ADMIN exclusivamente | ADMIN exclusivamente | ADMIN exclusivamente |
| Activar campañas o vincular hardware | Según contrato de dispositivo y suscripción | Según contrato de dispositivo y suscripción | Según contrato de dispositivo y suscripción |

La tabla no es una autorización ejecutable. Los términos del conductor, secciones 6.2 y 8, no definen de forma suficiente la disposición de saldos acumulados durante un bloqueo. No inferir pérdida de saldo ni imponer un nuevo requisito de retiro. Validar contrato y distinguir bloqueo comercial por impago de una suspensión de seguridad antes de aprobar una política.

## Contratos a preservar

- RolesGuard y TenantGuard siguen siendo obligatorios donde ya aplican.
- Los cambios de suscripción, asignación de dispositivos y decisiones terminales de retiros conservan autorización administrativa.
- Idempotencia y atomicidad del ledger, saldo y pagos permanecen intactas.
- No reutilizar el estado de la tablet como autorización del portal; no cambiar la gracia offline ni destruir colas.
- La disponibilidad de registro en la landing no es una decisión de autorización del servidor.

## Secuencia de implementación

1. Verificar el contrato de rutas y roles existentes con pruebas de regresión.
2. Acordar la política comercial pendiente y revisar los consumidores de estados del onboarding.
3. Integrar ambos emisores mediante verificación del servidor, manteniendo denegación por defecto y sin ampliar permisos implícitos.
4. Probar navegación y sesión expirada, reconexión, aislamiento entre conductores y operación financiera con fixtures.
5. Revisión y despliegue coordinados. No activar registro público como parte de esta tarea.

Impacto 10x: conservar verificaciones acotadas y consultas indexadas; medir costo por petición antes de decidir una optimización. No cachear decisiones financieras o revocaciones sin un contrato explícito.

## Evidencia de esta etapa

Se revisaron los controladores de Driver y Wallet, RolesGuard, TenantGuard, SubscriptionGuard, el contrato de estados de negocio y los términos del conductor. La suite de regresión documenta 14 rutas con sus roles y uso de TenantGuard. No cambia código ejecutable de producción ni concede permisos a sesiones nuevas. La política sigue pendiente de aprobación y CI.
