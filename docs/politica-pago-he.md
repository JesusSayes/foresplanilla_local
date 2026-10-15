# Distribución de horas extras por jornada

El destino puede variar para el mismo trabajador y dividirse dentro de una jornada.
La política fija `employee.overtime_payment_mode` queda retirada: el backend no la usa
para decidir pagos. Si se creó esa columna, puede conservarse sin borrar datos.
El archivo `2026-10-15-politica-pago-he.sql` se mantiene comentado como histórico: no ejecutarlo.

## Despliegue

1. Ejecutar manualmente `docs/sql/2026-10-15-distribucion-he.sql` antes de desplegar.
   Crea una tabla vacía; no convierte asistencias, compensaciones ni boletas históricas.
2. Desplegar backend y los dos ajustes de frontend juntos. No es necesario modificar Prisma.
3. Registrar explícitamente las distribuciones de las jornadas revisadas por RRHH.

Una jornada SIN distribución conserva el cálculo anterior. No se asigna automáticamente
un destino por departamento, cargo ni trabajador. Para que una jornada sea exclusivamente
compensable, guardar ambos minutos de pago en cero. Las HE manuales activas por período
siguen siendo pagos separados; no deben registrarse también como HE automáticas.

## API

Consultar: `GET /api/attendance/records/:id/overtime-distribution`.
Guardar/reemplazar: `PUT /api/attendance/records/:id/overtime-distribution`.
Se requieren permisos `attendance.approve_incidents` o `attendance.manage` para guardar,
además del alcance al empleado. La consulta utiliza los permisos de lectura de asistencias.

Ejemplo para una jornada con 120 minutos al 25% y 60 al 35%:

```json
{
  "payment_minutes_25": 60,
  "payment_minutes_35": 0,
  "reason": "Una hora autorizada para pago; dos horas para compensación"
}
```

Los minutos son enteros. El backend reserva 60 para pago; el saldo no reservado,
descontando las solicitudes pendientes, puede compensarse. Nunca convierte automáticamente
las horas restantes en una solicitud aprobada ni en tiempo compensado.
La respuesta incluye `compensation_available_minutes` y los minutos destinados a pago.
No se permite reservar para pago el saldo comprometido en solicitudes pendientes,
autorizar durante vacaciones aprobadas ni modificar una distribución utilizada en boleta.
Tampoco se distribuyen retrospectivamente jornadas con una boleta mensual u otra no
quincenal guardada que cubra sus fechas: primero debe revisarse su recálculo.

## Planilla y compensaciones

Las lecturas de asistencias añaden `overtime_payment_configured`,
`overtime_payment_hours_25` y `overtime_payment_hours_35` cuando existe distribución.
El cálculo del frontend usa esos valores pagables, conservando las horas originales para
asistencia y compensaciones. El backend contrasta el período y sus HE al guardar/aprobar
la boleta y vincula las distribuciones pagables a ella para impedir reutilizarlas en otra.
Un reemplazo explícito de la misma planilla puede transferir ese vínculo dentro de la
transacción; si algo falla no se confirma el reemplazo.

En jornadas distribuidas, aprobar una compensación descuenta asistencia y actualiza la
solicitud en una sola transacción. Se respetan los minutos de pago de cada tasa. La respuesta
incluye `attendance_updated: true`: el frontend no debe efectuar otro descuento. La
repetición de la misma aprobación no vuelve a descontar. Las solicitudes rechazadas no
reservan saldo; las aprobadas ya aplicadas no se editan ni eliminan por estas rutas.

Si las métricas cambian y dejan saldo insuficiente, la validación de planilla exige revisar
la distribución. No se alteran automáticamente boletas ni importes fiscales históricos.

## Pendiente de interfaz

La API y el cálculo ya soportan la distribución. Falta agregar el formulario visual de
minutos para pago al 25% y al 35%, motivo y saldo compensable junto a la autorización de HE.
Hasta entonces, las distribuciones se registran mediante la API. No presentar la función
como activada para todo el personal administrativo sin registrar esas jornadas.

## Verificación

Las pruebas de backend cubren jornadas mixtas, saldos, vacaciones, alcance, aprobación
sin doble descuento, boletas con HE excesivas y reutilización de autorizaciones.
Estas pruebas usan dobles de base de datos: no sustituyen una prueba de integración con
PostgreSQL y un caso revisado por RRHH antes de activar jornadas en producción.
