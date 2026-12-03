# Pruebas del registro mensual de pesos en Ramiro

## A. Preproducción con el esquema actual

Usar el entorno **Ramiro** una vez publicado el restablecimiento. Los guardados del Portal van a `sala_training_records` y `sala_training_record_exercises`. Los pesos por rutina que se hayan generado anteriormente permanecen en `sala_routine_weights`. La ficha del alumno muestra el historial mensual en **Rutina → Ver pesos**. Las rutas existentes de pesos por rutina siguen publicadas para los clientes que ya las usan, independientemente de la carga mensual.

1. Dar de alta seis alumnos sintéticos independientes, identificados como **Pesos Prueba 01** a **Pesos Prueba 06**. Usar DNI de prueba libres, habilitar el PIN del Portal y completar el cambio de PIN y la declaración de salud cuando el Portal los solicite. Se puede usar un alumno online en cualquiera de los casos para verificar esa modalidad.
2. En la ficha de cada alumno, abrir **Rutina → Asignar nueva rutina**. Usar el **01/11/2026** como fecha de inicio y dejar la rutina vigente durante ambos meses. Crear un día **Fuerza** con Sentadilla en los casos 1 a 5. En el caso 6 agregar Press de pecho y Remo al mismo día. Usar rutinas recién creadas, con identificadores propios y sin pesos previos.
3. Ingresar en el Portal con cada cuenta sintética. En **Mi rutina**, seleccionar noviembre de 2026 con las flechas del mes, abrir los ejercicios y cargar las cuatro semanas de la tabla. Dejar los guiones como campos vacíos. Escribir el cero del caso 3 explícitamente. Pulsar **Guardar pesos** y esperar el mensaje de éxito antes de cambiar de mes.
4. Pasar a diciembre. Verificar los cuatro campos vacíos de cada ejercicio antes de cargar, ingresar los valores de diciembre y guardar. En el caso 4, dejar diciembre vacío. Regresar a noviembre y verificar los valores originales.
5. Cerrar sesión, volver a entrar y comprobar ambos meses desde **Mi rutina**. En **Mis entrenamientos**, abrir una semana de noviembre y otra de diciembre. Con una cuenta de profesor que pueda ver al alumno, abrir **Sala → ficha del alumno → Rutina → Ver pesos** y usar las flechas del historial para comprobar ambos meses. Si se prueba una corrección o el retiro de un ejercicio, usar una rutina sintética adicional para conservar los seis casos tal como figuran abajo.

| Caso | Ejercicio | Nov. S1 | Nov. S2 | Nov. S3 | Nov. S4 | Dic. S1 | Dic. S2 | Dic. S3 | Dic. S4 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Sentadilla | 20 | 22 | 24 | — | 26 | — | — | — |
| 2 | Sentadilla | — | 50 | 50 | — | — | — | — | 80 |
| 3 | Sentadilla | 0 | 50 | 50 | 50 | 80 | — | — | — |
| 4 | Sentadilla | 35 | — | — | — | — | — | — | — |
| 5 | Sentadilla | 10 | 20 | 30 | 40 | 50 | 60 | — | — |
| 6 | Sentadilla | 20 | 25 | — | — | 30 | — | — | — |
| 6 | Press de pecho | — | 40 | — | — | 45 | — | — | — |
| 6 | Remo | — | — | 60 | — | — | — | — | — |

## B. PostgreSQL aislado anterior a la migración

Desde la raíz del repositorio, con Docker, Node y pnpm disponibles, crear un worktree separado y una base exclusiva en el puerto local 55432. Si el puerto está ocupado, elegir uno libre y usarlo también en `DATABASE_URL`.

```bash
worktree_dir="$(mktemp -d "${TMPDIR:-/tmp}/athleta-pre-weights.XXXXXX")"
git worktree add --detach "$worktree_dir" bbdbccd30f15e7cb9cbbd3487b2016a142b63671
cd "$worktree_dir"
pnpm install --frozen-lockfile

pg_container="athleta-pre-weights-$(basename "$worktree_dir")"
pg_password="$(openssl rand -hex 24)"
docker run --detach --name "$pg_container" --publish 127.0.0.1:55432:5432 \
  --env POSTGRES_USER=athleta_test --env POSTGRES_PASSWORD="$pg_password" \
  --env POSTGRES_DB=athleta_pre_weights postgres:16-alpine
until docker exec "$pg_container" pg_isready -h 127.0.0.1 -U athleta_test -d athleta_pre_weights; do sleep 1; done

export DATABASE_URL="postgresql://athleta_test:$pg_password@127.0.0.1:55432/athleta_pre_weights?schema=public"
pnpm --filter @athleta/api prisma:generate
pnpm db:migrate
pnpm --filter @athleta/api exec prisma migrate status
docker exec "$pg_container" psql -U athleta_test -d athleta_pre_weights -c "
  SELECT to_regclass('public.sala_training_records') AS historial_mensual,
         to_regclass('public.sala_routine_weights') AS pesos_por_rutina;
  SELECT migration_name FROM _prisma_migrations
  WHERE migration_name = '20261202125559_routine_weights';"
```

El resultado debe mostrar `sala_training_records`, una celda vacía para `pesos_por_rutina` y cero filas para la migración consultada. El worktree llega hasta `20261127140000_routine_warmup_block`. Ramiro puede tener las migraciones posteriores de pesos por rutina y de YouTube ya aplicadas. Por eso cada escenario usa su propio destino de PostgreSQL.

Para cargar los mismos seis casos en B, iniciar la API y web desde **ese worktree**. La terminal de la API debe conservar el `DATABASE_URL` recién creado. Para obtener una cuenta de profesor y un catálogo sintéticos, usar el seed demo local.

```bash
export WEB_ORIGIN=http://localhost:3000
export SESSION_SECRET="$(openssl rand -hex 32)"
ALLOW_DUMMY_SEED=true pnpm db:seed:demo
pnpm --filter @athleta/api dev
```

En otra terminal, desde el mismo worktree con el puerto 3000 libre:

```bash
NEXT_PUBLIC_API_URL=http://localhost:3001 pnpm --filter @athleta/web dev
```

Abrir `http://localhost:3000`, usar la cuenta sintética del seed y seguir los pasos de carga de A. Conservar esta base para la segunda etapa. Ejecutar aquí únicamente las migraciones del worktree de referencia.

## Publicación temporal después de la autorización

1. Confirmar que la rama es `ramiro` y que el servicio `Athleta-001` del ambiente **Ramiro** en Railway apunta a su PostgreSQL de preproducción. Revisar en ese entorno el estado de las migraciones con `pnpm --filter @athleta/api exec prisma migrate status` antes de habilitar el despliegue automático. Este procedimiento de publicación presupone que `20261202125559_routine_weights` y `20261202161140_exercise_youtube_video` ya están aplicadas. Si alguna figura pendiente, informar el estado antes de continuar, ya que Railway ejecuta `prisma migrate deploy` en el predespliegue.
2. Revisar el diff y las pruebas. Con autorización para publicar, crear el commit y hacer `git push origin ramiro`. Verificar que Railway desplegó ese SHA en Ramiro y que el Preview de Vercel del proyecto `athleta-001-web` usa la API de Ramiro en `NEXT_PUBLIC_API_URL`. Verificar que el origen de la API corresponde al alias estable de [Preview de ramiro](./RAMIRO_PREVIEW.md).
3. Abrir el alias estable, verificar la salud de la API y cargar el caso 1 para comprobar el guardado mensual desde el Portal y la lectura desde la ficha. Continuar con los otros cinco casos. Usar únicamente la rama `ramiro` y sus entornos de preproducción.
