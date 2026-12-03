# Despliegue de pesos por rutina

La preparación temporal de casos mensuales y la reproducción del esquema previo están en [Pruebas del registro mensual de pesos en Ramiro](./RAMIRO_PESOS_MENSUALES.md).

La migración `20261202125559_routine_weights` crea `sala_routine_weights` y carga los pesos en la misma transacción. Las tablas de entrenamientos históricos conservan sus filas y sus identificadores.

Por rutina, la carga agrupa las semanas originales por mes y número de semana. Una semana con al menos un peso cargado en cualquier día o ejercicio cuenta como utilizada, incluido un cero explícito. Se omiten las semanas completamente vacías. Se toman las últimas cuatro semanas utilizadas y se numeran de 1 a 4 en orden cronológico, con una sola correspondencia para toda la rutina. Las semanas anteriores siguen en el historial con su mes y número originales. El verificador informa su cantidad en `semanas_anteriores_solo_en_historial`. Una rutina con pesos operativos conserva su alineación si se repite la carga.

Los registros con fecha de entrenamiento siguen disponibles en el historial y se excluyen de la carga inicial. Las semanas mensuales 5 y 6 participan en el orden si contienen datos. Las filas con referencias incompatibles se conservan en el historial y se informan como ambiguas. Una ocurrencia retirada conserva su ID y nombre en los snapshots. Si su día y rutina coinciden y su semana está entre las recuperadas, sus pesos aparecen bajo **Ejercicios retirados**.

## Ensayo y corte

1. Con autorización de despliegue, ensayar el procedimiento en una restauración aislada, usando PostgreSQL de la misma versión mayor. Aplicar las mismas reglas de acceso y retención que a la base de origen.
2. Durante la ventana productiva, detener las escrituras del API anterior antes del respaldo y mantenerlas suspendidas hasta que todas sus instancias se hayan reemplazado. Esto cubre el guardado mensual, las correcciones y los cambios de rutina mientras se toma la referencia.
3. Generar un respaldo completo en formato custom con `pg_dump`, almacenarlo cifrado y verificar que puede restaurarse con `pg_restore --exit-on-error` en una base aislada. Usar credenciales aprobadas fuera del historial de la terminal. Conservar el respaldo durante la ventana de recuperación.
4. Ejecutar el verificador con `DATABASE_URL` explícita, preferentemente con credenciales de solo lectura. Guardar la referencia en un archivo privado fuera del repo. El verificador informa solo totales en la terminal. El archivo contiene huellas de las filas y debe tener el mismo tratamiento que el respaldo. Si el informe detecta inconsistencias, revisar en la restauración antes de autorizar el corte.

   ```bash
   pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts before /ruta/privada/pesos-antes.json
   ```

5. Con la conexión de migraciones del ambiente autorizado, ejecutar `pnpm db:migrate`. Este paso aplica la estructura y la inicialización. Si falla, PostgreSQL revierte ambas dentro de la transacción. Usar el flujo de recuperación de Prisma Migrate para resolver el intento fallido antes de reintentar.
6. Antes de habilitar escrituras en la nueva versión del Portal, ejecutar la comparación con la misma referencia.

   ```bash
   pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts after /ruta/privada/pesos-antes.json
   ```

   Verificar que `conflictos_e_inconsistencias` sea cero, que todos los registros, ejercicios y pesos históricos figuren intactos, y que `pesos_recuperados_exactos` coincida con `pesos_esperados`. Esta comparación exacta se realiza antes de que el Portal reciba guardados nuevos.
7. Habilitar la nueva API y ejecutar la prueba funcional en el entorno verificado. Abrir en diciembre una rutina con las semanas 1 a 3 cargadas en noviembre y una carga en diciembre. Verificar que la carga de diciembre figure en la semana 4 de la rutina y que ambos meses se conserven en **Mis entrenamientos**. Una rutina con una sola carga de noviembre debe mostrarla en la semana 1 y permitir agregar la siguiente en la semana 2. Confirmar desde una nueva sesión que persiste una edición en una cuenta sintética. Verificar también **Ver pesos** desde la ficha del alumno y comprobar que otra rutina muestra sus propios pesos antes de habilitar el frontend público.

## Vuelta temporal

- Conservar ambas estructuras y hacer otro respaldo que incluya los valores operativos registrados tras el corte.
- Para volver temporalmente a la interfaz anterior, mantener la API nueva y servir el frontend previo en modo de consulta para pesos. El endpoint de guardado mensual conserva la ruta y devuelve `409 TRAINING_RELOAD_REQUIRED`. Los listados y el detalle histórico siguen disponibles. Mantener disponible la consulta operativa desde una instancia de la interfaz nueva o el endpoint autorizado.
- Para revertir también la API, suspender las escrituras de pesos durante toda la reversión. La API previa solo conoce los registros mensuales y no puede mostrar ni editar valores operativos. Volver a publicar la API y el frontend nuevos para reanudar guardados. Conservar la base actual y el registro de la migración para recuperar inmediatamente los pesos nuevos.
