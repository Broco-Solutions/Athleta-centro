# Despliegue de pesos por rutina

La migración `20261203122752_chronological_routine_weights` corrige la carga de `20261202125559_routine_weights`, que permanece publicada con su checksum original. La corrección reutiliza `sala_routine_weights`.

Cada combinación de alumno, rutina, día y ocurrencia del ejercicio tiene su propia secuencia. Los pesos mensuales positivos se ordenan por mes, semana e identificadores históricos. Los primeros cuatro ocupan las semanas operativas 1 a 4. Los nulos y ceros históricos quedan fuera del ordenamiento. Los positivos repetidos conservan cada entrada y los decimales conservan la precisión de PostgreSQL. Las semanas originales 5 y 6 participan con el mismo criterio. Los positivos excedentes y los registros con fecha individual siguen disponibles en el historial.

La migración compara el conjunto completo de casilleros por rutina. Exige que coincidan las claves de casillero, los nombres de los snapshots, los pesos y los timestamps. Si los casilleros ya están alineados, conserva las filas. Si la rutina carece de casilleros, inserta los esperados. Si el conjunto coincide exactamente con el publicado, corrige sus casilleros derivados y conserva los UUID de los casilleros que siguen existiendo. El backfill publicado generó UUID aleatorios, por lo que se compara la identidad de cada casillero mediante su clave única. Las demás diferencias y las referencias históricas incompatibles abortan toda la transacción. Una ocurrencia retirada puede conservar sus pesos si se puede identificar inequívocamente desde el historial y el día pertenece a la rutina.

El selector de mes del Portal determina qué rutinas se muestran. Cada rutina conserva los mismos pesos operativos dondequiera que se consulte. Las ediciones de la rutina vigente usan los cuatro casilleros operativos y admiten cero. **Mis entrenamientos** y el historial de Gestión permiten consultar los registros originales y los casilleros por rutina, incluso para rutinas reemplazadas. El aviso de registro completo conserva el criterio mensual documentado.

## Ensayo aislado antes del commit

Usar una restauración desechable de PostgreSQL de la misma versión mayor, con la migración `20261202125559_routine_weights` aplicada y la correctiva pendiente. Para las pruebas automatizadas, usar el PostgreSQL sintético del runner. Ejecutar desde la raíz del repositorio.

```bash
git branch --show-current
git status --short
git diff --check
pnpm test:integration -- --runTestsByPath test/training-record.integration-spec.ts
pnpm --filter @athleta/web test src/app/portal/sala/rutina/page.test.tsx src/app/portal/sala/entrenamientos/page.test.tsx src/features/sala/training-record-history.test.tsx
pnpm test:e2e -- e2e/training-record.spec.ts
pnpm check
```

En la restauración, configurar `DATABASE_URL` con la conexión exclusiva de la base aislada. El verificador ejecuta todas sus consultas en una transacción de solo lectura y registra en la terminal únicamente las cantidades. El archivo privado incluye identidades, huellas, pesos individuales y los casilleros previstos. Guardarlo fuera del repo con los mismos controles de acceso y retención del respaldo. Cada ejecución de `simulate` o `before` necesita una ruta de salida nueva.

```bash
umask 077
audit_dir=$(mktemp -d)
pnpm --filter @athleta/api exec prisma migrate status
pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts simulate "$audit_dir/pesos-antes.json"
pnpm db:migrate
pnpm --filter @athleta/api exec tsx scripts/verify-routine-weights.ts after "$audit_dir/pesos-antes.json"
```

Ejecutar los comandos en orden y detenerse si la simulación indica conflictos o referencias incompatibles. Antes de migrar, revisar la asignación individual y el recuento de adicionales en el informe privado. Después, comprobar que `conflictos_e_inconsistencias`, las filas históricas nuevas o modificadas y los casilleros con diferencias sean cero. La fase `after` compara las huellas de ambas tablas originales, el valor y timestamp exactos de cada casillero y los UUID de las filas que debían conservarse. Las diferencias se revisan en la restauración con el respaldo y el informe privado.

## Respaldo y corte autorizado

1. Pausar las escrituras de pesos y los cambios de rutinas desde el respaldo hasta que se complete la verificación posterior y se reemplacen las instancias previas de la aplicación.
2. Con la conexión autorizada, tomar un respaldo PostgreSQL completo con `pg_dump --format=custom --file=<archivo-privado>`. Conservarlo cifrado y ensayar la restauración con `pg_restore --exit-on-error --dbname=<base-aislada> <archivo-privado>` sobre una base vacía y desechable. Suministrar las credenciales por el mecanismo aprobado del entorno.
3. Ejecutar `before` (equivalente a `simulate`) con una conexión de lectura y guardar la referencia privada. Un resultado con conflictos exige revisar el respaldo en aislamiento y detener el corte.
4. Ejecutar `pnpm db:migrate` con la conexión autorizada y luego `after` con la misma referencia. La migración toma bloqueos PostgreSQL contra escrituras concurrentes. Ante un error se revierte la corrección completa. Revisar el estado de Prisma y resolver la causa según el flujo de recuperación del ambiente antes de reintentar.
5. Verificar el selector de meses, los cuatro casilleros, el historial del Portal y **Ver pesos** de Gestión. Probar la persistencia al volver a iniciar sesión en el ensayo aislado. Mantener el respaldo y los informes durante la ventana de recuperación.

Ante una reversión de la aplicación, conservar la base y el historial de migraciones. Tomar otro respaldo que incluya los pesos operativos guardados tras el corte y pausar las escrituras hasta volver a servir una versión que use los casilleros operativos.
