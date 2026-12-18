# Staging

Primer entorno público de la API, para probar desde un iPhone las cuentas con Apple y el probador con fotos propias. Sigue el [plan del backend](../../arma-tu-outift/docs/backend-publico.md) y su [ADR-011](../../arma-tu-outift/docs/adr/0011-backend-publico-con-cuentas-opcionales.md).

| Pieza | Dónde | Nombre |
|---|---|---|
| Auth y Postgres | Supabase, plan gratuito, East US | `tenue-staging` |
| API | Cloud Run, `us-east4` | `tenue-api-staging` |
| Migraciones | Cloud Run Job, antes de cada despliegue | `tenue-migrate-staging` |
| Imágenes | Artifact Registry | `tenue` |
| Secretos | Secret Manager | `tenue-staging-*` |
| Tareas | Cloud Scheduler | `tenue-account-deletions`, `tenue-usage-cleanup` |
| Despliegue | GitHub Actions | [`deploy-staging.yml`](../.github/workflows/deploy-staging.yml) |

Staging corre con `NODE_ENV=production`: la misma imagen y las mismas comprobaciones que tendrá producción. En ese modo ninguna función se enciende con el proveedor simulado: el [probador](#probador) usa la ruta real de [`staging.env.yaml`](../deploy/staging.env.yaml) y la IA de prendas y conjuntos sigue apagada.

## 1. Supabase

Lo crea el titular con su cuenta.

1. Proyecto nuevo `tenue-staging`, región East US (North Virginia). Guarda la contraseña de la base en tu gestor de contraseñas: es la del usuario `postgres`, el dueño de las tablas.
2. **Llaves de JWT.** En *Project Settings → JWT Keys*, el proyecto debe firmar con una llave asimétrica (ECC P-256 o RSA). La API verifica contra el JWKS y no acepta el secreto compartido de las llaves heredadas. Si dice *Legacy JWT secret*, crea una llave ECC y rótala.
3. **Apple.** En *Authentication → Sign In / Providers → Apple*, actívalo y pon en *Client IDs* los tres identificadores de la app, separados por coma: `mx.rafaleon.outfit,mx.rafaleon.outfit.dev,mx.rafaleon.outfit.preview`. Para iniciar sesión desde la app nativa no hace falta *Secret Key*.
4. **Rol de ejecución.** En el editor SQL, con una contraseña generada (por ejemplo `openssl rand -hex 24`):

   ```sql
   CREATE ROLE outfit_app LOGIN PASSWORD '<generada>';
   GRANT USAGE ON SCHEMA public TO outfit_app;
   ```

   Las migraciones le dan los permisos de cada tabla, sin `DELETE`.
5. **Cadenas de conexión**, en *Connect*. Las dos van por el pooler, que tiene IPv4; la conexión directa solo tiene IPv6 y Cloud Run no sale por IPv6.

   | Secreto | Modo | Usuario | Puerto |
   |---|---|---|---|
   | `DATABASE_URL` | Transaction pooler | `outfit_app.<ref>` | 6543 |
   | `DIRECT_URL` | Session pooler | `postgres.<ref>` | 5432 |

   Las dos cadenas deben pedir cifrado: añade `?uselibpqcompat=true&sslmode=require` a `DATABASE_URL` y `?sslmode=require` a `DIRECT_URL`. Sin eso, la API se conecta sin TLS. Así se cifra, pero no se comprueba el certificado, que firma la CA propia de Supabase.

   `<ref>` es el identificador del proyecto. La API rechaza arrancar si `DATABASE_URL` usa `postgres`.
6. **Llave secreta**, en *Project Settings → API Keys*: la *secret key*. Solo sirve para borrar la identidad al eliminar una cuenta.

## 2. OpenRouter

Una clave solo para staging, con límite de gasto en la propia clave (por ejemplo, 10 USD). En los ajustes de privacidad de la cuenta, *Safety Retention* de Google debe estar permitido: con *ZDR only*, la ruta de Vertex deja de estar disponible.

## 3. Google Cloud

Una vez, con `gcloud` instalado y la sesión iniciada (`gcloud auth login`). El proyecto necesita facturación; el costo esperado de staging se explica [al final](#costo).

```bash
PROJECT=<id-del-proyecto>
REGION=us-east4
REPO=rafaelleonal/arma-tu-closet-backend
gcloud config set project "$PROJECT"
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
```

Servicios y registro de imágenes:

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudscheduler.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com
gcloud artifacts repositories create tenue --repository-format=docker --location="$REGION"
```

Tres cuentas de servicio, cada una con lo justo:

```bash
gcloud iam service-accounts create tenue-api-runtime --display-name="API de Tenue (ejecución)"
gcloud iam service-accounts create tenue-deployer --display-name="Despliegue desde GitHub"
gcloud iam service-accounts create tenue-scheduler --display-name="Tareas programadas"
RUNTIME_SA=tenue-api-runtime@$PROJECT.iam.gserviceaccount.com
DEPLOY_SA=tenue-deployer@$PROJECT.iam.gserviceaccount.com
SCHEDULER_SA=tenue-scheduler@$PROJECT.iam.gserviceaccount.com
```

Secretos. Cada valor se escribe en la terminal y no queda en el historial ni en archivos:

```bash
for name in database-url direct-url supabase-secret-key openrouter-api-key; do
  read -rs "value?tenue-staging-$name: " && echo
  printf %s "$value" | gcloud secrets create "tenue-staging-$name" --data-file=-
  gcloud secrets add-iam-policy-binding "tenue-staging-$name" \
    --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor
done
unset value
```

(`read -rs "value?…"` es la forma de zsh; en bash es `read -rsp "…" value`.)

Permisos del despliegue: publicar imágenes, desplegar en Cloud Run y actuar como la cuenta de ejecución.

```bash
gcloud artifacts repositories add-iam-policy-binding tenue --location="$REGION" \
  --member="serviceAccount:$DEPLOY_SA" --role=roles/artifactregistry.writer
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:$DEPLOY_SA" --role=roles/run.admin
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser
```

GitHub entra sin llaves, por Workload Identity Federation, y solo desde `main` de este repositorio:

```bash
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub"
gcloud iam workload-identity-pools providers create-oidc backend \
  --location=global --workload-identity-pool=github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository == '$REPO' && assertion.ref == 'refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"
```

## 4. Variables del repositorio

En GitHub, *Settings → Secrets and variables → Actions → Variables*. Ninguna es secreta: los secretos viven en Secret Manager.

| Variable | Valor |
|---|---|
| `GCP_PROJECT_ID` | `$PROJECT` |
| `GCP_REGION` | `us-east4` |
| `GCP_WIF_PROVIDER` | `projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/backend` |
| `GCP_DEPLOY_SA` | `$DEPLOY_SA` |
| `GCP_RUNTIME_SA` | `$RUNTIME_SA` |
| `GCP_SCHEDULER_SA` | `$SCHEDULER_SA` |
| `STAGING_SUPABASE_URL` | `https://<ref>.supabase.co` |

Con `gh`: `gh variable set GCP_REGION --body us-east4 -R "$REPO"`, y así cada una.

## 5. Despliegue

[`deploy-staging.yml`](../.github/workflows/deploy-staging.yml) corre cuando el CI de un push a `main` termina bien, o a mano (`gh workflow run deploy-staging.yml -R "$REPO"`):

1. Comprueba que las variables existan.
2. Construye las dos imágenes del [Dockerfile](../Dockerfile), que repiten lint y pruebas unitarias, y las publica con el commit como etiqueta.
3. Ejecuta las migraciones como Cloud Run Job, con `DIRECT_URL`. Si fallan, se detiene: la API sigue en la versión anterior.
4. Despliega la API con [`staging.env.yaml`](../deploy/staging.env.yaml), las variables del repositorio y los secretos. Escala a cero, hasta dos instancias, y cada petición tiene 180 s: el probador puede esperar 120 s a la imagen.
5. Consulta `/api/health` y `/api/status`.

El servicio es público en la red: las rutas privadas exigen la sesión de Supabase y las tareas, el token de Cloud Scheduler.

## 6. Tareas programadas

Después del primer despliegue, con la URL del servicio:

```bash
URL=$(gcloud run services describe tenue-api-staging --region "$REGION" --format='value(status.url)')
gcloud scheduler jobs create http tenue-account-deletions --location="$REGION" \
  --schedule="0 * * * *" --http-method=POST \
  --uri="$URL/api/internal/tasks/account-deletions" \
  --oidc-service-account-email="$SCHEDULER_SA" --oidc-token-audience=tenue-api-staging-tasks
gcloud scheduler jobs create http tenue-usage-cleanup --location="$REGION" \
  --schedule="17 4 * * *" --http-method=POST \
  --uri="$URL/api/internal/tasks/usage-cleanup" \
  --oidc-service-account-email="$SCHEDULER_SA" --oidc-token-audience=tenue-api-staging-tasks
```

La audiencia es un nombre fijo, el mismo de `TASKS_OIDC_AUDIENCE`. La API solo acepta el token si lo firmó Google para esa audiencia y a nombre de `tenue-scheduler`. Para probar una: `gcloud scheduler jobs run tenue-usage-cleanup --location="$REGION"`.

## 7. La app

La app lee tres variables al construir el bundle. Con una build de desarrollo y Metro, van en el `.env` de la app (ignorado por git):

```bash
EXPO_PUBLIC_API_URL=<URL del servicio>
EXPO_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable key>
```

Una build sin Metro (`preview`, `testflight`) las toma de su perfil en `eas.json` o de las variables de EAS, y necesita una build nueva. La clave publicable identifica el proyecto y no concede nada: no es un secreto.

## 8. Cómo saber que funciona

En un iPhone con la build de desarrollo:

- [ ] `/api/health` y `/api/status` responden; `status` muestra el probador encendido, sin simulación, con `OpenRouter` y `Google Vertex AI` y 90 días; las otras dos funciones, apagadas.
- [ ] `scripts/check-testflight.mjs`, en el repositorio de la app, termina sin errores con la URL del servicio.
- [ ] Iniciar sesión con Apple crea la persona en Supabase y `GET /api/me` responde.
- [ ] Una petición sin sesión a `/api/me` responde 401.
- [ ] Con una foto propia y una chamarra, la confirmación nombra a los dos destinatarios y los 90 días, y la imagen llega.
- [ ] Cancelar un envío deja la app lista para otro, y el gasto registrado cuadra con el panel de OpenRouter.
- [ ] Eliminar la cuenta responde `deleted`; la identidad desaparece de Supabase y la sesión anterior ya no sirve.
- [ ] `gcloud scheduler jobs run` en ambas tareas responde 200, y una llamada sin token, 403.
- [ ] Los registros de Cloud Run solo traen los campos de `SafeLogger`: ni tokens, ni correos, ni cuerpos.

## Probador

La ruta está fijada en [`staging.env.yaml`](../deploy/staging.env.yaml): `google/gemini-nano-banana-3` por `google-vertex/global`, sin alternativas, a 1K, con `data_collection: deny` y `zdr: true`.

- **Retención.** Se declaran 90 días. Desde el 18/10/2026 Google exige *Safety Retention* en sus modelos servidos por Vertex: por defecto no conserva las peticiones, pero puede guardar hasta 90 días las que marquen sus filtros de seguridad. `zdr: true` no quita esa excepción ([OpenRouter](https://openrouter.ai/docs/guides/features/zdr), [Google](https://docs.cloud.google.com/gemini/platform/models/safety/abuse-monitoring), consultados el 17/12/2026). Ninguna de las dos páginas menciona las imágenes de forma expresa; aquí se tratan como parte de la petición. OpenRouter describe además una excepción legal por material de abuso infantil, sin plazo.
- **Límites.** Los valores por defecto del [README](../README.md): 10 imágenes al día y 40 al mes por persona, y un tope común de 1.5 USD al día y 6 USD al mes.
- **Si cambia la ruta**, cambian también los destinatarios y los días que se declaran, y la comprobación de la app. Revisa las dos fuentes antes de tocarla.
- **Apagarlo.** `FEATURE_TRY_ON: 'false'` y un despliegue.

## Costo

Casi cero mientras se usa poco: Cloud Run escala a cero y tiene un nivel gratuito, Supabase es gratis, y Secret Manager, Scheduler y Artifact Registry cuestan centavos al mes. El proyecto gratuito de Supabase se pausa tras una semana sin uso; se reactiva desde su panel. El probador se paga aparte, en OpenRouter: la única imagen medida costó 0.046 USD (16/12/2026). Conviene una alerta de presupuesto en Google Cloud (por ejemplo, 5 USD al mes).

## Pendiente y sin verificar

- Una imagen del probador con esta API desplegada. La única llamada real se hizo desde una herramienta local, con una persona sintética.
- La memoria de 512 MiB con varios envíos del probador a la vez.
- Revocar el token de Sign in with Apple al eliminar la cuenta. Requisito antes de dar cuentas a otras personas; necesita una llave `.p8` de Apple Developer.
- Todo lo de esta guía está sin ejecutar: el flujo de despliegue no ha corrido, y ninguna migración se ha aplicado en un Postgres de Supabase.
- Comprobar el certificado del pooler con la CA de Supabase incluida en la imagen. Antes de producción.
- Que el pooler de transacciones acepte al rol `outfit_app` y que Prisma funcione sobre él, incluido el certificado TLS del pooler.
- Que la API de administración de Supabase acepte la *secret key* nueva (`sb_secret_…`) tal como la envía [`supabase-identity-admin.ts`](../src/modules/users/supabase-identity-admin.ts).
- El claim `amr` de un token real, que decide si la sesión es reciente para eliminar la cuenta.
- La imagen en x64, que es lo que usa Cloud Run, y el arranque en frío.

## Cuota personal del probador en la beta

La cuota predeterminada sigue en diez. La operación manual `enable_beta_fittings` en
`Deploy staging` desde `main` ejecuta `prisma/enable-beta-fittings.sql` con el rol
de migraciones. Exige una sola cuenta con actividad de probador en los contadores
conservados, uso vigente, cuenta previa al corte de la beta y sin baja. Ante
ambigüedad falla sin cambios. No lee ni imprime fotos o identificadores en el flujo.
No se ejecuta en despliegues automáticos. Para revocarla, el administrador devuelve
`users.try_on_daily_limit` a NULL para esa cuenta. Solo cambia el máximo diario
UTC del probador, sin reiniciar contadores, topes mensuales ni presupuestos.

Por separado, `extend_beta_month` ejecuta [la ampliación temporal](../prisma/extend-beta-month.sql)
solo desde `main` y con activación manual. Repite la comprobación de unicidad y
exige que la misma cuenta ya tenga el máximo de 20 al día. Permite 620 imágenes
en el mes UTC en curso, incluidas las ya usadas. El día 1 a las 00:00 UTC
vuelve a aplicar la cuota mensual configurada (40) sin otra publicación. Repetir
la operación en el mismo mes no acumula tiempo. Para revocarla antes, el
administrador puede poner ambos campos mensuales a NULL. La API no puede
concederla. Se mantienen el ritmo por minuto y los presupuestos compartidos
del probador (1.50 USD al día y 6 USD al mes) y de la IA en general.
