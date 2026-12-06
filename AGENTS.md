# Instrucciones para agentes

Aplican a todo el repositorio. Antes de cambiar código, lee [README.md](README.md) y el [plan del backend](../arma-tu-outift/docs/backend-publico.md), que vive en el repositorio de la app. Las etapas del plan son propuestas: la petición del usuario decide qué se construye.

Comunica en español. El código, los identificadores, los comentarios y las pruebas van en inglés. Los mensajes que recibe la app (`ERROR_MESSAGES`) van en español, claros y sin género.

## Reglas que no se negocian

### 1. Qué nunca entra

Ni a la base ni a los registros: bytes de imagen, resultados de analizar una foto, selfies, tono de colorimetría, IP, tokens, URLs firmadas ni contraseñas. Una foto de una persona nunca llega a esta API ni a un proveedor.

Única excepción, por [ADR-014](../arma-tu-outift/docs/adr/0014-probador-con-foto-de-la-persona.md): el probador (`POST /api/try-ons`) recibe una foto de la persona y la de una prenda, solo para generar esa imagen. Las dos fotos y la imagen generada pasan por memoria: no se guardan, no se registran y no se cachean, y los metadatos se quitan antes de reenviarlas. La app confirma cada envío, así que no hay permiso guardado. Ninguna otra ruta acepta una foto de una persona y la colorimetría sigue en el teléfono.

### 2. Registros con lista cerrada

`SafeLogger` es el único que escribe; `console` está prohibido por lint. Sus campos son ruta, estado, código de error, duración, versión de la app y, para una llamada de IA, proveedor, modelo, resultado y tokens. Para registrar algo nuevo se añade un campo con tipo, nunca un objeto libre. Un error se registra por su clase y sus líneas de código, sin mensaje: el error de un SDK de proveedor puede guardar la petición, foto incluida. Por eso un adaptador lo convierte en `ProviderError`, que solo conserva el código HTTP. La prueba e2e de la cadena canaria debe seguir pasando.

### 3. El propietario sale del token

`@CurrentUser()` da el identificador verificado. Nunca se lee un propietario del cuerpo, la ruta o la consulta. Los claims del JWT no conceden permisos: la autorización se consulta en la base. Toda tabla con datos de una persona lleva `user_id` y sus llaves foráneas lo incluyen.

### 4. El rol de ejecución no borra

`outfit_app` no tiene `DELETE`. `prisma.<modelo>.delete` y `deleteMany` están prohibidos por lint y fallarían en producción.

| Clase | Ejemplos | Regla |
|---|---|---|
| Personal | Cuenta, permisos, clóset, fotos | Borrado real al eliminar la cuenta, dentro de una función de la base. |
| Operativa | Cuotas, gasto, claves de idempotencia | Borrado real por caducidad, también por función. |
| Comercial | Publicaciones, pedidos, pagos | Sin borrado: `deleted_at` y unicidad parcial `WHERE deleted_at IS NULL`. |

Una tabla personal nueva se añade a la función que borra los datos de una cuenta, en la misma migración.

### 5. Migraciones idempotentes y compatibles

`prisma migrate deploy` no envuelve el archivo en una transacción y la versión anterior sigue atendiendo con el esquema nuevo. Cada tabla nueva lleva `IF NOT EXISTS`, RLS activado, `GRANT` explícito a `outfit_app` sin `DELETE` y la revocación a `anon` y `authenticated`. `pnpm migrations:check` y `test/integration/migrations.int-spec.ts` lo comprueban; un cambio destructivo necesita el comentario `-- migration-checker: allow-destructive: <motivo>`.

### 6. Rebanadas verticales

El controlador enruta. El servicio decide. El repositorio es el único dueño de las consultas Prisma. Un módulo nunca importa el repositorio de otro (lint). Cuando un módulo necesita a otro dentro de la misma petición, usa el servicio que ese módulo exporta: `ai` llama a `consents` y a `usage` así. Los efectos que pueden ocurrir después van por eventos de dominio.

`auth` y `users` comparten la tabla `users` a propósito: `auth` lee y crea el estado de la cuenta para identificar a quien llama, y `users` lo cambia.

### 7. Dinero y cuotas

Cuotas y gasto se reservan antes de llamar a un proveedor y se ajustan después. Cada contador se comprueba e incrementa en una sola sentencia (`... WHERE used + reserved < límite`), nunca leyendo primero y escribiendo después. Las operaciones que cuestan llevan `Idempotency-Key`, y su registro solo conserva una respuesta que no derive de una foto. El dinero va en enteros de la unidad menor, con moneda explícita: el gasto de IA, en millonésimas de dólar.

### 8. La IA solo propone

Un proveedor responde dentro de un contrato cerrado y se valida de nuevo al recibirlo, sea real o simulado. Nada fuera del contrato pasa: ni material, talla, género u otros atributos inferidos, ni texto libre. Esta API nunca guarda una prenda ni confirma atributos. Los modelos se eligen por configuración a través de OpenRouter; no añadas un adaptador por proveedor sin una razón medida. Un adaptador implementa la interfaz de `ai-provider.ts`, no reintenta, respeta la señal de cancelación y no escribe la petición en registros, disco ni caché. Sus pruebas usan `fakeTransport`: nunca una clave ni una llamada real. Distingue siempre pruebas con proveedor simulado de inferencia real.

El probador es la excepción acotada de ADR-014: su salida es una imagen, no un objeto estructurado. Su contrato cerrado es «una imagen o una negativa»: la imagen se decodifica y se recodifica al recibirla, cualquier texto que la acompañe se descarta y nada de ella se guarda ni se confirma como dato del clóset. Solo sale por la ruta fijada en la configuración (modelo, proveedor final fijado, `data_collection: 'deny'` y retención declarada) y con su propio interruptor, que no enciende ninguna otra función.

### 9. Respuestas

Siempre `{ code, message }` con mensaje fijo por código. Una denegación no revela el permiso ni el rol requerido. Un error del proveedor nunca se reenvía.

### 10. Arranque

La configuración insegura detiene el arranque. Las migraciones son un paso previo del despliegue, nunca del arranque. No hay `@nestjs/schedule`: Cloud Run escala a cero y las tareas llegan por Cloud Scheduler a rutas con `@ScheduledTask()`.

## Pruebas

- **Servicios:** unitarias, con el repositorio simulado mediante `mock<T>()`.
- **Repositorios:** `*.int-spec.ts` contra Postgres real y con el rol limitado. Nunca se simula Prisma.
- **Controladores:** por e2e, sin prueba unitaria.
- **Cuotas, gasto e idempotencia:** con pruebas de concurrencia.

Cada prueba describe una regla o una regresión. No añadas pruebas que repitan la implementación.

## Antes de entregar

```bash
pnpm lint && pnpm migrations:check && pnpm test:cov
```

```bash
pnpm db:up && pnpm test:integration && pnpm test:e2e
```

```bash
pnpm build && pnpm openapi:check
```

Reporta qué cambió, qué comandos se ejecutaron y qué quedó sin verificar. Distingue pruebas con proveedor simulado de llamadas reales, y local de staging.

Usa `pnpm` y conserva `pnpm-lock.yaml`. Ningún secreto se versiona, ni en respaldos de `.env`. No añadas tablas, colas, tiempo real ni código de marketplace antes de su etapa.
