# Despliegue de pesos por rutina

La migración `20261203122752_chronological_routine_weights` toma los primeros cuatro pesos mensuales positivos de cada combinación de alumno, rutina, día y ocurrencia de ejercicio. Ordena por mes y semana. Los valores repetidos ocupan casilleros propios. Los ceros, nulos, excedentes, registros por fecha y referencias incompatibles siguen en el historial original.

La carga publicada `20261202125559_routine_weights` creó la clave primaria e insertó sus filas en una misma transacción. La corrección usa esa identidad de transacción de PostgreSQL (`xmin`) y comprueba que preceda al cierre registrado por Prisma y que el peso conserve un timestamp previo al inicio de esa carga. Así puede reconstruir las filas derivadas incluso si el historial mensual cambió después. Cualquier otro casillero conserva su fila y tiene prioridad sobre el candidato para ese mismo casillero. Una restauración lógica puede perder la evidencia de procedencia. Si encontrás casilleros de prueba mal alineados cuya procedencia ya no se puede probar, revisalos contra un respaldo y acordá el ajuste puntual en Ramiro antes de ejecutar cualquier escritura.

## Diagnóstico en Ramiro

El log PostgreSQL del 3 de diciembre de 2026 mostró primero `Routine weight correction aborted: 1 routines with operational conflicts, 0 routines with incompatible historical references`. Después mostró `current transaction is aborted`. La excepción se produjo antes del primer cambio persistente de la correctiva, dentro del bloque explícito `BEGIN`/`COMMIT`. PostgreSQL revirtió la transacción. Prisma conservó el intento con `finished_at` y `rolled_back_at` nulos y `applied_steps_count = 0`.

La consulta de solo lectura encontró 46 filas derivadas, 0 filas operativas posteriores, 75 casilleros previstos y 2 pesos excedentes en Ramiro. Producción todavía carecía de ambas migraciones de pesos al momento de la consulta. La primera migración publicada conserva su checksum.

## Reintento autorizado en Ramiro

1. Pausá las escrituras de pesos y rutinas durante el corte. Tomá un respaldo PostgreSQL privado. Desde la raíz del repositorio, verificá que el intento fallido siga pendiente de resolver y que la correctiva carezca de una ejecución exitosa.

   ```bash
   railway ssh -p 43171e06-502a-4843-8df2-430691d38816 -e Ramiro -s Postgres -- \
     psql -X -U postgres -d railway -v ON_ERROR_STOP=1 -c "
       BEGIN READ ONLY;
       SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count
       FROM _prisma_migrations
       WHERE migration_name LIKE '20261202125559_%' OR migration_name LIKE '20261203122752_%'
       ORDER BY started_at;
       ROLLBACK;"
   ```

2. Tras verificar el estado y autorizar la recuperación, registrá el rollback en la API activa de Ramiro. La sesión SSH usa la conexión privada configurada del servicio.

   ```bash
   railway ssh -p 43171e06-502a-4843-8df2-430691d38816 -e Ramiro -s Athleta-001 -- \
     sh -ec 'test "$RAILWAY_ENVIRONMENT_NAME" = Ramiro
       cd /app
       pnpm --filter @athleta/api exec prisma migrate resolve --rolled-back 20261203122752_chronological_routine_weights'
   ```

3. Publicá en `ramiro` el commit que contiene la correctiva revisada. El servicio `Athleta-001` sigue esa rama y ejecuta su predeploy `pnpm --filter @athleta/api prisma:migrate:deploy`. Desde el checkout del commit corregido, ejecutá:

   ```bash
   git push origin HEAD:ramiro
   railway logs --latest -p 43171e06-502a-4843-8df2-430691d38816 -e Ramiro -s Athleta-001 -n 100 \
     --filter '"chronological_routine_weights"'
   ```

4. Repetí la consulta de solo lectura del paso 1. Debe mostrar el intento anterior con `rolled_back_at` y un intento nuevo con `finished_at` y `applied_steps_count = 1`. Confirmá el estado exitoso del despliegue, el endpoint `/health`, los casilleros de una rutina de prueba y su historial mensual antes de reanudar escrituras.

   ```bash
   railway status -p 43171e06-502a-4843-8df2-430691d38816 -e Ramiro
   curl --fail --silent --show-error https://athleta-001-ramiro.up.railway.app/health
   ```

Si vuelve a fallar, buscá el primer error del servidor PostgreSQL para la hora del intento. Prisma puede mostrar el error posterior de transacción abortada y dejar `logs` vacío.

## Ensayo en PostgreSQL aislado

```bash
pnpm test:integration -- --runTestsByPath test/training-record.integration-spec.ts
pnpm check
```

La suite prueba `prisma migrate deploy` con ambas migraciones pendientes y con la primera ya aplicada. Simula correcciones mensuales posteriores, pesos operativos nuevos y editados, y un fallo de inserción que debe revertir también la eliminación de filas derivadas.

Sobre una base aislada con la primera migración aplicada, configurá explícitamente `DATABASE_URL` y ejecutá:

```bash
umask 077
audit_dir=$(mktemp -d)
pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts before "$audit_dir/pesos.json"
pnpm --filter @athleta/api exec prisma migrate deploy
pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts after "$audit_dir/pesos.json"
```

El verificador consulta en modo de solo lectura. Guarda huellas de comparación en el archivo privado y muestra cantidades y códigos de error filtrados. El resultado esperado de `after` es `historial_modificado: false` y `casilleros_operativos_con_diferencias: 0`.
