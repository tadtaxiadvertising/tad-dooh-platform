# Simulation Module (TAD Simulator Engine)

Este módulo contiene un motor de simulación de alta fidelidad.

**Contención #994:** iniciar/reemplazar escenarios y purgar datos devuelve HTTP 409 incluso para ADMIN. No se permite borrar historial ni crear fixtures mediante estas rutas hasta disponer de aislamiento y una recuperación revisada. Consultar estado y detener siguen disponibles.

## Arquitectura

El motor utiliza una estrategia de estado híbrida:

1. **Memoria (RAM)**: El estado dinámico de cada vehículo (latitud, longitud, dirección, velocidad) se mantiene en un `Map` dentro del `SimulationService` (clase `VirtualVehicle`). Esto evita lecturas constantes a la base de datos.
2. **Persistencia (Batch)**: Cada 30 segundos, el servicio proyecta el estado de todos los vehículos activos y realiza una inserción masiva (`createMany`) en la tabla `DriverLocation`.

## Componentes Principales

### `VirtualVehicle`

Clase interna que simula la física del movimiento:

* **Movimiento Haversine**: Calcula el desplazamiento basado en velocidad y tiempo.
* **Lógica de Contención**: Si un vehículo se sale del radio definido para el escenario, ajusta automáticamente su dirección hacia el centro del área (por defecto Santiago).
* **Simulación de Anomalías**: Basado en el `anomalyRate`, los vehículos pueden reportar errores o detenerse aleatoriamente.

### `SimulationService`

* **`loadScenario(config)`**: Valida la capacidad y rechaza el inicio antes de cualquier escritura mientras la limpieza no sea segura.
* **`handleSimulationTick()`**: Ejecutado automáticamente mediante `@Interval`. Procesa el movimiento de toda la flota y persiste los resultados.
* **`clearTestData()`**: Rechaza la operación con conflicto; no elimina registros.

## API Endpoints

### 1. Iniciar/Cambiar Escenario

`POST /api/simulation/scenario`

`activeNodes` must be an integer from 1 to 50 (default: 50 when omitted).
Invalid explicit values return HTTP 400 before any simulated data is cleared.
The conservative ceiling matches the existing default; it is not a measured capacity guarantee.

**Payload:**
```json
{
  "name": "Hora Pico Santiago",
  "activeNodes": 50,
  "centerLat": 19.4517,
  "centerLng": -70.6970,
  "radiusKm": 8,
  "minSpeed": 15,
  "maxSpeed": 60,
  "anomalyRate": 0.02
}
```

### 2. Limpiar Datos de Prueba

`DELETE /api/simulation/purge`

Devuelve HTTP 409. No elimina datos: un padre simulado puede tener dependencias históricas no simuladas.

## Consideraciones de SRE

* **Flag `isSimulated`**: Todos los datos generados están marcados con `isSimulated: true` para evitar contaminar las analíticas de producción reales.
* **Aislamiento**: No se autoriza la generación ni limpieza de escenarios en el runtime compartido hasta acreditar una frontera aislada.
* **Rendimiento**: El uso de inserciones en lote protege el rendimiento del VPS durante pruebas de carga masivas.
