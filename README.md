# Arma tu outfit · API

Backend de [Arma tu outfit](../arma-tu-outift/README.md): cuentas opcionales, sesiones y, más adelante, las funciones de nube. El clóset y el recomendador siguen en el teléfono. El plan completo está en [`docs/backend-publico.md`](../arma-tu-outift/docs/backend-publico.md) del repositorio de la app y la decisión en su [ADR-011](../arma-tu-outift/docs/adr/0011-backend-publico-con-cuentas-opcionales.md).

NestJS 11, Prisma 7 y Postgres. Monolito modular, pensado para un contenedor en Cloud Run con Postgres y Auth en Supabase.

## Estado

6/12/2026. Nada desplegado ni contratado: todo lo de abajo se ejecutó en local.

| Fase del plan | Estado |
|---|---|
| 0. Medición con proveedores reales | Pendiente. Necesita claves propias. |
| 1. Base | Hecho en local: módulos, CI, Docker, `/api/status`, registros con lista cerrada. Falta staging y OpenTelemetry. |
| 2. Cuentas | Hecho del lado del servidor: verificación del JWT, guarda global, tabla `users` y eliminación de cuenta. Falta el proyecto de Supabase, la revocación de Apple y el acceso en la app. |
| 3. IA con proveedor simulado | Hecho: los dos endpoints del proxy local, permisos, cuotas, tope de gasto e idempotencia. Ninguna llamada a un proveedor real. |
| 4. Proveedor real en staging | Adaptador de OpenRouter escrito y probado con transporte simulado. Falta staging, la clave y la primera llamada real. |
| Probador ([entrega 3 de su plan](../arma-tu-outift/docs/plan-probador.md)) | 6/12/2026. Hecho en local, con proveedor simulado: `POST /api/try-ons`, interruptor propio, saneado de fotos, cuota, tope e idempotencia. Ninguna llamada real; falta elegir modelo y verificar la ruta. Ver [Probador](#probador). |

El 17/12/2026 se amplió la instrucción del probador para cambiar la prenda visible de cualquier categoría, conservando el resto de la ropa. La foto base puede ser un resultado anterior elegido explícitamente en la app. No cambian el cuerpo del endpoint, los destinatarios, los límites ni la retención. Esto requiere reiniciar o desplegar esta versión del API junto con la app; la calidad por categoría sigue pendiente de pruebas reales.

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

El CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta todo lo anterior y la construcción de las dos imágenes. El escaneo de secretos ([`secrets.yml`](.github/workflows/secrets.yml)) revisa cada push y PR, y el historial completo cada lunes o al lanzarlo a mano. Usa las reglas por defecto de gitleaks; [`.gitleaks.toml`](.gitleaks.toml) solo exceptúa valores falsos de las pruebas: `Idempotency-Key` fijas y claves «canary».

## Rutas

| Ruta | Acceso | Respuesta |
|---|---|---|
| `GET /api/status` | Pública | Versión e interruptor de cada función de nube. Una función aparece apagada si su interruptor lo está o si se alcanzó el tope de gasto. El probador incluye la ruta que la app debe mostrar antes de enviar. |
| `GET /api/health` | Pública | Comprueba la conexión a Postgres con el rol de ejecución. |
| `GET /api/me` | Sesión | La cuenta de quien llama. La crea en su primera petición. |
| `DELETE /api/me` | Sesión reciente | Elimina la cuenta y sus datos. `deleted` o `pending`. |
| `GET /api/consents` | Sesión | Cada función con el proveedor que recibiría los datos y si hay permiso. |
| `PUT /api/consents/:function` | Sesión | Otorga el permiso. El cuerpo nombra al proveedor que la app mostró. |
| `DELETE /api/consents/:function` | Sesión | Retira el permiso. |
| `POST /api/garment-analysis` | Sesión, permiso e `Idempotency-Key` | Propone nombre, categoría y colores de una prenda. |
| `POST /api/outfit-choice` | Sesión, permiso e `Idempotency-Key` | Elige uno de los conjuntos que el teléfono ya consideró válidos. |
| `POST /api/try-ons` | Sesión e `Idempotency-Key` | Probador: una foto de la persona y la de una prenda, o un look de hasta cuatro (`garmentImageDataUrls`); devuelve una imagen generada. Sin permiso guardado: la app confirma cada envío. |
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
    ai/             Los dos endpoints, el probador, sus contratos y los proveedores.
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

La IA solo propone: la app aplica la sugerencia cuando la persona la confirma, y esta API nunca guarda una prenda. Una foto de una persona solo llega aquí por el [probador](#probador), y no se guarda.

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
| `AI_*_ZDR` | `false` | `true` pide solo endpoints que no conservan nada después de responder. |
| `OPENROUTER_API_KEY` | | Obligatoria con `openrouter`. |

Cada petición lleva `provider.require_parameters: true`, para fallar en lugar de ignorar el esquema de respuesta, y `data_collection: "deny"`, para excluir a los proveedores que guardan o entrenan con los datos. La respuesta se valida igual con cualquier modelo.

El permiso de la persona nombra a OpenRouter y al autor del modelo, por ejemplo `openrouter:anthropic`. Cambiar a otro modelo del mismo autor no vuelve a pedirlo; cambiar de autor sí.

El adaptador ([`openrouter.provider.ts`](src/modules/ai/providers/openrouter.provider.ts)) no reintenta, porque un reintento gastaría fuera de la reserva, y convierte cualquier error en un `ProviderError` que solo conserva el código HTTP: el cuerpo del error puede citar la petición. Se cobra el costo que informa OpenRouter. Sin ese dato, o ante un tiempo agotado o una conexión cortada, se cobra la reserva.

El vocabulario de categorías, colores, ocasiones y estilos de [`wardrobe-vocabulary.ts`](src/modules/ai/contracts/wardrobe-vocabulary.ts) es una copia del de la app (`src/domain/types.ts`). Un valor nuevo allá debe añadirse aquí.

## Probador

Excepción acotada de [ADR-014](../arma-tu-outift/docs/adr/0014-probador-con-foto-de-la-persona.md): es la única ruta que recibe una foto de una persona, solo para generar la imagen. Las dos fotos y el resultado pasan por memoria; no se guardan, no se registran y no se cachean. Todo lo de esta sección se probó con proveedor simulado: no hay clave de OpenRouter ni modelo elegido.

### Contrato

`POST /api/try-ons`, con sesión y cabecera `Idempotency-Key` (16 a 128 caracteres de `A-Za-z0-9_-`; la app usa `tryon-` más 16). Una petición por imagen: una prenda (`garmentImageDataUrl`) o un look completo de hasta cuatro prendas, una por parte (`garmentImageDataUrls`), que se visten juntas. El cuerpo admite hasta 20 MiB.

```json
{ "personImageDataUrl": "data:image/jpeg;base64,…", "garmentImageDataUrl": "data:image/jpeg;base64,…" }
```

Responde 200 con `{ "imageDataUrl": "data:image/jpeg;base64,…", "simulated": false }`. `simulated` es `true` cuando el proveedor es el simulado y la imagen es la propia foto de la persona. La imagen que devuelve el editor se decodifica y se recodifica como JPEG de 2048 px como mucho: la app nunca recibe los bytes del proveedor.

| HTTP | `code` | Código de la app (`tryOn.ts`) | Cuándo |
|---|---|---|---|
| 503 | `FEATURE_DISABLED` | `not-configured` | Interruptor apagado. No se revisó ni se envió nada. |
| 400 | `IMAGE_INVALID` | `image` | Una foto no es JPEG, PNG o WebP, o no se pudo decodificar. No se envió nada. |
| 413 | `IMAGE_TOO_LARGE`, `PAYLOAD_TOO_LARGE` | `image` | Una foto pasa de 3 MiB, o el cuerpo de 8 MiB. No se envió nada. |
| 429 | `QUOTA_EXCEEDED`, `RATE_LIMITED` | `quota` | Cupo de la persona o ritmo. Lleva `Retry-After`. |
| 503 | `AI_BUDGET_EXHAUSTED` | `quota` | Tope del probador o tope general de IA. Lleva `Retry-After`. |
| 422 | `TRY_ON_REJECTED` | `rejected` | El editor se negó a editar estas fotos. |
| 504 | `AI_TIMEOUT` | `timeout` | El editor no respondió en `TRY_ON_TIMEOUT_MS`. |
| 502 | `TRY_ON_RESPONSE_INVALID` | `response` | La respuesta no traía una imagen utilizable. |
| 502 | `AI_UNAVAILABLE` | `server` | El proveedor falló. |
| 409 | `REQUEST_IN_PROGRESS` | — | La misma clave sigue generando. No se inicia otra. |
| 409 | `ALREADY_PROCESSED` | — | Esa clave ya terminó y su imagen no se guarda: hace falta una clave nueva. |
| 409 | `IDEMPOTENCY_KEY_CONFLICT` | `server` | La clave se usó con otras fotos. |
| 400 | `IDEMPOTENCY_KEY_REQUIRED`, `VALIDATION_FAILED` | `server` | Falta la clave o el cuerpo no cumple el contrato. Es un defecto del cliente. |
| 401 | `AUTH_REQUIRED` | `server` | Sin sesión válida. |

`GET /api/status` añade `features.tryOn`: `{ "enabled": true, "route": { "simulated": false, "processors": ["OpenRouter", "…"], "retentionDays": 30 } }`. `route` tiene la forma de `TryOnRoute` en la app, que compone con ella su confirmación, y es `null` siempre que `enabled` es `false` (interruptor apagado o tope alcanzado).

### Orden de una petición

1. Interruptor. Apagado responde 503 sin leer las fotos.
2. Forma de las dos fotos: data URL, tamaño y firma del formato.
3. `Idempotency-Key`. La clave se toma por el tiempo de espera más un minuto, no por un día: si el proceso muere a media generación, la clave no queda «en curso» para siempre.
4. Reserva: ritmo, cupo de la persona, tope general de IA y tope propio del probador, cada uno en una sola sentencia.
5. Saneado con [sharp](https://sharp.pixelplumbing.com): el formato lo decide el decodificador, se aplica la orientación, se reduce a 1536 px por el lado mayor y se recodifica como JPEG. Solo se escriben píxeles, así que EXIF (ubicación incluida), XMP, IPTC y perfil de color desaparecen. Una foto que no se decodifica devuelve la reserva y responde `IMAGE_INVALID`.
6. Una sola llamada al editor, sin reintento, con la espera configurada.
7. Ajuste de la reserva y cierre de la clave.

### Qué se cobra y qué pasa con la clave

| Resultado | Cupo de la persona | Gasto | Misma clave después |
|---|---|---|---|
| Imagen | Cuenta | Costo que informa OpenRouter, o la reserva si no lo informa | `ALREADY_PROCESSED` |
| Negativa del editor | Cuenta | Lo informado; 0 si la negativa llegó como error HTTP | `ALREADY_PROCESSED` |
| Respuesta sin imagen válida | No cuenta | Lo informado, o la reserva | `ALREADY_PROCESSED` si costó algo |
| Espera agotada, conexión cortada, 408, 504 o 524 | No cuenta | La reserva: pudo haberse cobrado | `ALREADY_PROCESSED` |
| Otro error HTTP del proveedor, o foto que no se decodifica | No cuenta | 0 | Se puede reintentar con la misma clave |

La regla: una clave nunca paga una segunda generación. Queda gastada en cuanto se cobró algo o pudo haberse cobrado, y solo queda libre cuando el intento no costó nada. Como la imagen no se guarda, una respuesta perdida no se reentrega: pedirla otra vez exige una clave nueva, y esa sí se cobra.

### Límites

| Límite | Valor inicial | Variable |
|---|---|---|
| Tamaño por foto | 3 MiB | Fijo en [`try-on.contract.ts`](src/modules/ai/contracts/try-on.contract.ts) |
| Cuerpo de la petición | 8 MiB (dos fotos en base64) | Fijo, solo para esta ruta |
| Píxeles por foto | 25 millones | Fijo en [`image-sanitizer.ts`](src/modules/ai/image-sanitizer.ts) |
| Imágenes por persona | 10 al día, 40 al mes | `TRY_ON_DAILY_LIMIT`, `TRY_ON_MONTHLY_LIMIT` |
| Ritmo por persona | 6 por minuto, compartido con las otras funciones | `AI_RATE_PER_MINUTE` |
| Tope propio | 1.5 USD al día, 6 USD al mes | `TRY_ON_BUDGET_*_MICROUSD` |
| Reserva por imagen | 0.30 USD | `TRY_ON_RESERVE_MICROUSD` |
| Espera al editor | 120 s (entre 5 y 280) | `TRY_ON_TIMEOUT_MS` |

En pruebas hay una [ampliación temporal por cuenta](docs/staging.md#cuota-personal-del-probador-en-la-beta) para el probador. El límite de imágenes no aumenta el presupuesto.

Los 3 MiB salen de medir fotos sintéticas de 1536 px: un JPEG de calidad 90 ocupa entre 0.4 y 1.2 MiB aun con mucho ruido, y el peor caso posible (ruido puro, calidad 95) 2.3 MiB. Los 1.5 MiB del análisis de prendas alcanzan para una foto normal a calidad 90, pero sin margen. Un PNG de una foto de ese tamaño ocupa de 4 a 6 MiB y no cabe: la app debe enviar JPEG o WebP ya reducidos. Hoy no reduce, así que una foto de 12 MP recién tomada (2 a 4 MiB) puede responder `IMAGE_TOO_LARGE`.

El probador gasta del tope general de IA y además de uno propio, más pequeño: una imagen cuesta decenas de veces lo que una respuesta de texto y no debe agotar lo que necesitan las otras funciones. La reserva de 0.30 USD es un supuesto conservador, sin medir: cubre unas 10 000 fichas de imagen de salida a 30 USD por millón, el precio de lista de los dos candidatos.

### Ruta e interruptor

`FEATURE_TRY_ON` es independiente de `FEATURE_GARMENT_ANALYSIS` y `FEATURE_OUTFIT_CHOICE`. Con `TRY_ON_PROVIDER=openrouter` la ruta completa es obligatoria, esté o no encendido el interruptor: si falta `OPENROUTER_API_KEY`, `TRY_ON_MODEL`, `TRY_ON_UPSTREAM_PROVIDER`, `TRY_ON_PROCESSORS` o `TRY_ON_RETENTION_DAYS`, la API no arranca. `TRY_ON_PROCESSORS` debe empezar por `OpenRouter` y nombrar al proveedor final, y una retención de 0 días exige `TRY_ON_ZDR=true`. Ninguno tiene valor por defecto: son lo que el titular comprueba en la documentación antes de encender.

La edición usa `POST https://openrouter.ai/api/v1/images` con las dos fotos en `input_references` (primero la persona, después la prenda), no `chat/completions`. Cada petición lleva `provider.only` con el proveedor fijado, `allow_fallbacks: false`, `data_collection: "deny"` y, si se configura, `zdr: true`. Pide la imagen en línea (`response_format: "b64_json"`): un enlace firmado obligaría a OpenRouter a conservar una copia un día, y un enlace que llegue de todos modos no se descarga. Una negativa se reconoce por `error.metadata.error_type` (`content_policy_violation` o `refusal`) o por `error.metadata.reasons` de la moderación; el cuerpo del error se lee en memoria y se descarta.

El 6/12/2026 los dos candidatos del plan estaban en `GET /api/v1/images/models`: `google/gemini-nano-banana-2.1` (proveedores `google-vertex/global` y `google-ai-studio`, hasta 14 referencias) y `openai/gpt-5.4-image-2` (proveedor `openai`, hasta 16). También aparece `openai/gpt-image-2.6-sunburst`, que la auditoría del plan dio por inexistente: está en el catálogo de imágenes, no en el de chat.

### Dependencia

`sharp` 0.35.6, fijada. Es la única forma razonable de decodificar, orientar, reducir y recodificar sin escribir a disco; trae binarios precompilados de libvips para macOS y para Alpine (musl), así que no compila nada ni necesita scripts de instalación. Comprobado el 6/12/2026 con el [Dockerfile](Dockerfile): la imagen `runner` se construyó con la imagen por defecto (Node 24.22.1 Alpine, arm64), las pruebas unitarias del saneado pasaron dentro de la etapa `test` y el saneado funciona en la imagen final, que pesa 566 MB. Sin probar en x64, que es lo que usa Cloud Run.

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

El [Dockerfile](Dockerfile) produce dos imágenes: `runner`, la API, y `migrator`, que ejecuta `prisma migrate deploy` como paso previo. La API nunca migra al arrancar.

Staging (Supabase y Cloud Run, cuentas y probador) está preparado y sin ejecutar: los pasos de una sola vez y el flujo [`deploy-staging.yml`](.github/workflows/deploy-staging.yml) están en [docs/staging.md](docs/staging.md). Producción, sin hacer.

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
- Probador, antes de encender una ruta real: elegir modelo con la comparación del plan; comprobar en la documentación de OpenRouter y del proveedor final la retención y escribirla en `TRY_ON_RETENTION_DAYS` y `TRY_ON_PROCESSORS`; primera llamada real para confirmar la forma de la respuesta, cómo llega una negativa, que `usage.cost` viene en dólares y cuánto cuesta y tarda una imagen; ajustar `TRY_ON_RESERVE_MICROUSD` y `TRY_ON_TIMEOUT_MS` con esas medidas. En la app: reducir las fotos, el cliente real, y qué hace con cada 409.
- Decidir cómo se autentican las testers del probador. La ruta usa la guarda de siempre: sesión de Supabase no anónima.
- OpenTelemetry hacia Grafana Cloud. Hoy los registros van a la salida estándar en JSON.
- Acceso en la app: pantalla de sesión, SecureStore y **Eliminar cuenta**.

Límite conocido: si el proceso muere entre la reserva y el ajuste, esa reserva queda tomada hasta que caduca su periodo. Falla hacia el lado seguro, pero no hay una tarea que la libere antes.

Sin verificar del probador: cualquier llamada a `POST /api/v1/images`. El adaptador se escribió contra la documentación de OpenRouter consultada el 6/12/2026 y sus pruebas usan respuestas fabricadas con esa forma; no se ha visto una respuesta real, una negativa real ni un costo real. Tampoco el tiempo de espera de Cloud Run frente a los 120 s, ni la memoria de una instancia con varias fotos a la vez.

Sin verificar: los precios y tokens de cada modelo, cualquier llamada a OpenRouter (las pruebas del adaptador comprueban lo que se enviaría y cómo se lee la respuesta, con respuestas fabricadas según su documentación), el claim `amr` de un token real de Supabase, la migración sobre un Postgres de Supabase y el arranque en frío en Cloud Run. Las dos imágenes se construyeron y arrancaron en local con `--build-arg NODE_IMAGE=node:22-alpine`, porque Docker Hub no respondió al pedir la de Node 24; falta repetirlo con la imagen por defecto. La imagen de la API pesa 533 MB sin optimizar.
