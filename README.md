# Arma tu outfit · API

Backend de [Arma tu outfit](../arma-tu-outift/README.md): cuentas opcionales, sesiones y, más adelante, las funciones de nube. El clóset y el recomendador siguen en el teléfono. El plan completo está en [`docs/backend-publico.md`](../arma-tu-outift/docs/backend-publico.md) del repositorio de la app y la decisión en su [ADR-011](../arma-tu-outift/docs/adr/0011-backend-publico-con-cuentas-opcionales.md).

NestJS 11, Prisma 7 y Postgres. Monolito modular, pensado para un contenedor en Cloud Run con Postgres y Auth en Supabase.

## Estado

11/11/2026. Nada desplegado ni contratado: todo lo de abajo se ejecutó en local.

| Fase del plan | Estado |
|---|---|
| 0. Medición con proveedores reales | Pendiente. Necesita claves propias. |
| 1. Base | Hecho en local: módulos, CI, Docker, `/api/status`, registros con lista cerrada. Falta staging y OpenTelemetry. |
| 2. Cuentas | Hecho del lado del servidor: verificación del JWT, guarda global, tabla `users` y eliminación de cuenta. Falta el proyecto de Supabase, la revocación de Apple y el acceso en la app. |
| 3. IA con proveedor simulado | Hecho: los dos endpoints del proxy local, permisos, cuotas, tope de gasto e idempotencia. Ninguna llamada a un proveedor real. |
| 4. Proveedor real en staging | Adaptador de OpenRouter escrito y probado con transporte simulado. Falta staging, la clave y la primera llamada real. |

## Arranque local

Requiere Node 24, pnpm 10 y Docker.

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm db:up
```

```bash
pnpm db:migrate
```

```bash
pnpm start:dev
```

`pnpm db:up` levanta Postgres 17 en `127.0.0.1:55432` con dos bases (`outfit_dev` y `outfit_test`) y los dos roles. La API queda en `http://127.0.0.1:8080/api`.

Sin un proyecto de Supabase, `/api/status` y `/api/health` responden y las rutas privadas devuelven 401: no hay quien emita sesiones. Las pruebas firman sus propios tokens.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm lint` | ESLint con tipos, formato y los límites entre módulos. |
| `pnpm migrations:check` | Reglas de idempotencia, RLS y permisos sobre cada migración. |
| `pnpm test:cov` | Pruebas unitarias con umbral: 80 % líneas y sentencias, 70 % funciones y ramas. |
| `pnpm test:integration` | Repositorios y migraciones contra Postgres real, con el rol limitado. |
| `pnpm test:e2e` | La API completa, con sesiones firmadas por una llave de prueba. |
| `pnpm build` | Genera el cliente de Prisma y compila. |
| `pnpm openapi` | Regenera [`openapi.json`](openapi.json), el contrato para la app. |

El CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta todo lo anterior y la construcción de las dos imágenes. El escaneo de secretos ([`secrets.yml`](.github/workflows/secrets.yml)) revisa cada push y PR, y el historial completo cada lunes o al lanzarlo a mano.

## Rutas

| Ruta | Acceso | Respuesta |
|---|---|---|
| `GET /api/status` | Pública | Versión e interruptor de cada función de nube. Una función aparece apagada si su interruptor lo está o si se alcanzó el tope de gasto. |
| `GET /api/health` | Pública | Comprueba la conexión a Postgres con el rol de ejecución. |
| `GET /api/me` | Sesión | La cuenta de quien llama. La crea en su primera petición. |
| `DELETE /api/me` | Sesión reciente | Elimina la cuenta y sus datos. `deleted` o `pending`. |
| `GET /api/consents` | Sesión | Cada función con el proveedor que recibiría los datos y si hay permiso. |
| `PUT /api/consents/:function` | Sesión | Otorga el permiso. El cuerpo nombra al proveedor que la app mostró. |
| `DELETE /api/consents/:function` | Sesión | Retira el permiso. |
| `POST /api/garment-analysis` | Sesión, permiso e `Idempotency-Key` | Propone nombre, categoría y colores de una prenda. |
| `POST /api/outfit-choice` | Sesión, permiso e `Idempotency-Key` | Elige uno de los conjuntos que el teléfono ya consideró válidos. |
| `POST /api/internal/tasks/account-deletions` | Cloud Scheduler | Reintenta eliminaciones y purga las marcas caducadas. |
| `POST /api/internal/tasks/usage-cleanup` | Cloud Scheduler | Purga contadores y claves caducados. |

Los errores son siempre `{ "code": "...", "message": "..." }`. El mensaje es fijo por código: nunca repite lo enviado ni nombra el permiso que faltaba.

## Estructura

```text
src/
  config/           Variables de entorno validadas. El arranque falla si son inseguras.
  modules/
    auth/           Sesiones: verificación del JWT y guardas.
    users/          La cuenta y su eliminación.
    status/         Disponibilidad e interruptores.
    consents/       Permiso explícito y revocable por función y proveedor.
    usage/          Cuotas por persona, tope de gasto e idempotencia.
    ai/             Los dos endpoints, sus contratos y los proveedores.
  shared/           Base de datos, errores, registros y utilidades de prueba.
prisma/             Esquema y migraciones SQL.
test/               Integración y e2e.
```

Cada módulo: el controlador enruta, el servicio decide y el repositorio es el único que consulta. Las reglas completas están en [AGENTS.md](AGENTS.md).

## Sesiones

Supabase Auth emite el JWT. La API lo verifica contra el JWKS del proyecto: firma, algoritmo (`ES256` o `RS256`), emisor, audiencia, caducidad y `sub`. El token solo dice quién llama; ningún claim concede permisos. `users.id` es el UUID de Auth.

Eliminar la cuenta exige haber iniciado sesión en los últimos diez minutos (claim `amr`). El orden es:

1. Se marca la solicitud. Desde ese instante la API rechaza cualquier petición de esa cuenta, aunque su token siga vigente.
2. Se borra la identidad en Supabase, lo que revoca sus sesiones. Si falla, queda pendiente y la tarea programada lo reintenta.
3. La fila se conserva 24 horas como marca, para que un token anterior no pueda volver a crear la cuenta, y después se borra de verdad.

## IA

La IA solo propone: la app aplica la sugerencia cuando la persona la confirma, y esta API nunca guarda una prenda. Una foto de una persona nunca llega aquí.

Una llamada pasa por estos pasos, en orden, y el proveedor solo se alcanza si todos se cumplen:

1. La función está encendida. Si no, 503 `FEATURE_DISABLED`.
2. El cuerpo es válido. La foto se comprueba por sus bytes, hasta 1.5 MiB.
3. Hay permiso para esa función y para el proveedor actual. Si no, 403 `CONSENT_REQUIRED`. Cambiar de proveedor obliga a pedirlo de nuevo.
4. La `Idempotency-Key` es nueva. Un reintento con la misma clave nunca vuelve a cobrar: devuelve el índice elegido antes, o 409 `ALREADY_PROCESSED` para una foto, cuyo resultado no se guarda.
5. Se reservan la cuota y el presupuesto. Si no caben, 429 con `Retry-After` o 503 `AI_BUDGET_EXHAUSTED`.

Después de la llamada se ajusta la reserva con el consumo real. Una respuesta del proveedor fuera del contrato se rechaza con 502 y devuelve la cuota a la persona.

| Límite | Valor inicial |
|---|---|
| Análisis de prendas por persona | 30 al día, 150 al mes |
| Elección de outfit por persona | 10 al día, 100 al mes |
| Ritmo por persona, entre ambas funciones | 6 por minuto |
| Tope de gasto | 2 USD al día, 20 USD al mes |

Los periodos son UTC. Cada contador se comprueba e incrementa en una sola sentencia, así que dos llamadas simultáneas no pueden tomar el mismo último lugar. La reserva por llamada sale del plan y es un estimado hasta la fase 0; el gasto real es el que informa OpenRouter en cada respuesta.

Los modelos pasan por [OpenRouter](https://openrouter.ai), así que se cambian por configuración, sin tocar código ni depender de un proveedor:

| Variable | Valor por defecto | Para qué |
|---|---|---|
| `AI_GARMENT_PROVIDER`, `AI_OUTFIT_PROVIDER` | `simulated` | `openrouter` para llamadas reales. `simulated` responde sin llamar a nadie y no puede encenderse en producción. |
| `AI_GARMENT_MODEL` | `anthropic/claude-opus-5.5` | Cualquier modelo de OpenRouter con entrada de imagen y salida estructurada. |
| `AI_OUTFIT_MODEL` | `anthropic/claude-opus-5.5` | Cualquier modelo de OpenRouter con salida estructurada. |
| `AI_*_REASONING_EFFORT` | `low` | `default` no lo envía: hace falta con un modelo sin razonamiento. Opus 5.5 no acepta `none`. |
| `AI_*_RESERVE_MICROUSD` | `40000` y `34000` | Lo que se aparta del presupuesto antes de cada llamada. Debe cubrir la llamada más cara del modelo elegido: bájala al pasar a un modelo más barato. |
| `OPENROUTER_API_KEY` | | Obligatoria con `openrouter`. |

Cada petición lleva `provider.require_parameters: true`, para fallar en lugar de ignorar el esquema de respuesta, y `data_collection: "deny"`, para excluir a los proveedores que guardan o entrenan con los datos. La respuesta se valida igual con cualquier modelo.

El permiso de la persona nombra a OpenRouter y al autor del modelo, por ejemplo `openrouter:anthropic`. Cambiar a otro modelo del mismo autor no vuelve a pedirlo; cambiar de autor sí.

El adaptador ([`openrouter.provider.ts`](src/modules/ai/providers/openrouter.provider.ts)) no reintenta, porque un reintento gastaría fuera de la reserva, y convierte cualquier error en un `ProviderError` que solo conserva el código HTTP: el cuerpo del error puede citar la petición. Se cobra el costo que informa OpenRouter. Sin ese dato, o ante un tiempo agotado o una conexión cortada, se cobra la reserva.

El vocabulario de categorías, colores, ocasiones y estilos de [`wardrobe-vocabulary.ts`](src/modules/ai/contracts/wardrobe-vocabulary.ts) es una copia del de la app (`src/domain/types.ts`). Un valor nuevo allá debe añadirse aquí.

## Base de datos

Dos roles. `outfit_app` ejecuta la API: lee, inserta y actualiza, sin `DELETE` ni cambios de esquema. El dueño de las tablas solo se usa en `DIRECT_URL` para migrar. El borrado real ocurre solo dentro de tres funciones de la base: `erase_user_data` al eliminar una cuenta, `purge_deleted_users` para las marcas caducadas y `purge_expired_operational_rows` para contadores y claves vencidos.

En un proyecto de Supabase, el rol se crea una vez desde el editor SQL, con una contraseña generada que se guarda en Secret Manager:

```sql
CREATE ROLE outfit_app LOGIN PASSWORD '<generada>';
```

Todas las tablas llevan RLS activado y sin políticas para `anon` ni `authenticated`.

## Variables

Descritas en [`.env.example`](.env.example). `DATABASE_URL` nunca puede usar el usuario `postgres`. En producción son obligatorias `SUPABASE_SECRET_KEY`, `TASKS_OIDC_AUDIENCE` y `TASKS_SERVICE_ACCOUNT_EMAIL`, y `SUPABASE_URL` debe ser `https`.

## Despliegue

Sin hacer. El [Dockerfile](Dockerfile) produce dos imágenes: `runner`, la API, y `migrator`, que ejecuta `prisma migrate deploy` como paso previo. La API nunca migra al arrancar.

## Pendiente

Lo que necesita una cuenta o una decisión del titular:

- Proyecto de Supabase de staging, con Apple y Google configurados.
- Proyecto de Google Cloud: Cloud Run, Secret Manager, Cloud Scheduler y el flujo de despliegue a staging que cancela si falla la migración.
- Repositorio en GitHub. El CI no se ha ejecutado allí.
- Revocación de tokens de Sign in with Apple al eliminar la cuenta. Requiere la llave de Apple Developer.
- Enlace web para solicitar la eliminación, que pide Google Play.
- Clave de OpenRouter en Secret Manager, con un límite de gasto en la cuenta, y la primera llamada real de cada función (fase 0): confirmar que los modelos elegidos existen con esos nombres, que `usage.cost` viene en dólares y cuánto cuesta cada llamada.
- Cambios en la app: sesión e `Idempotency-Key` en las llamadas, pantalla de permiso, consulta de `/api/status` y reducción de la foto.
- Comprobar en el servidor que la foto llega sin metadatos. Hoy se confía en que la app la re-codifica.
- OpenTelemetry hacia Grafana Cloud. Hoy los registros van a la salida estándar en JSON.
- Acceso en la app: pantalla de sesión, SecureStore y **Eliminar cuenta**.

Límite conocido: si el proceso muere entre la reserva y el ajuste, esa reserva queda tomada hasta que caduca su periodo. Falla hacia el lado seguro, pero no hay una tarea que la libere antes.

Sin verificar: los precios y tokens de cada modelo, cualquier llamada a OpenRouter (las pruebas del adaptador comprueban lo que se enviaría y cómo se lee la respuesta, con respuestas fabricadas según su documentación), el claim `amr` de un token real de Supabase, la migración sobre un Postgres de Supabase y el arranque en frío en Cloud Run. Las dos imágenes se construyeron y arrancaron en local con `--build-arg NODE_IMAGE=node:22-alpine`, porque Docker Hub no respondió al pedir la de Node 24; falta repetirlo con la imagen por defecto. La imagen de la API pesa 533 MB sin optimizar.
