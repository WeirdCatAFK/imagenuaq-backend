# Datamodel

El diccionario de datos —las 45 tablas y la vista, columna por columna— está en §7. Lo de
antes es el porqué: §1 la forma general, §2 las decisiones caras de revertir, §3 la
trazabilidad contra los requerimientos, §5 los huecos ya cerrados y §6 lo que falta.

Los identificadores (tablas, columnas, valores de catálogo) van en inglés, como el resto
del código; la prosa de este documento va en español, como el resto de la documentación de
dominio. Cada decisión cita el requerimiento que la obliga: los IDs `RF-*` vienen de
`../docs/Requerimientos funcionales.docx`.

## Estado

| Módulo                           | Tablas                                                                                                                                                                                                                                   | Estado                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| USR                               | `users`, `roles`, `areas`, `area_hierarchy`, `area_members`, `contract_types`, `permissions`, `role_permissions`                                                                                                         | Implementado                                                                         |
| CAL / AUS                         | `events`, `event_types`, `event_participants`, `event_exceptions`, `event_collections`, `collection_events`, `absences`, `absence_types`, `contract_type_entitlements`, `leave_balances`, `absence_status_history`, `period_closures`, `vehicles`, `vehicle_bookings` | Implementado;`contract_type_entitlements` aún sin topes (§5.4)                   |
| ARC                               | `folders`, `files`, `folder_areas`, `access_tokens`                                                                                                                                                                             | Implementado                                                                         |
| —                                | `logs`, `actions`                                                                                                                                                                                                                    | Implementado                                                                         |
| SOL / PRY / EST                   | `schemas`, `schema_versions`, `sheets`, `requests`, `projects`, `statuses`                                                                                        | Tablas por`projects-spine`, **todas con API**: `schemas` (§2.2), `statuses` (`RF-EST-02`), `requests` con su conversión (§2.13), `projects` con etapas, vistos buenos y valores (§2.12), y `/api/requesters` (§2.11) |
| MIG                               | `microsoft_app`, `microsoft_accounts`, `sheets`, `sheet_imports`                                                                                                                                  | Completo: registro de libros por`microsoft-accounts` y `microsoft-app`, mapeo de columnas e importación por `sheet-imports` (§2.10, §2.16) |
| FLW                               | `workflows`, `workflow_versions`, `flow_phases`, `flow_stages`, `project_stages`, `approvals`, `project_field_values`                                                                                                                                                             | Plantillas de flujo por fases con API (`/api/workflows`, §2.1, §2.17); el visto bueno avanza de fase (§2.12). Falta que un proyecto parta de una plantilla (§6) |
| TSK                               | —                                                                                                                                                                                                                                       | Sin modelar; cuelga de`projects` y `project_stages` (§6)                          |
| FIN                               | `providers`, `quotes`, `invoices`, `oficios`, `payments`, `receipts`, `finance_files` (vista) | Ciclo completo con API (`/api/finance`, §2.20); faltan el calendario de cobro y el historial del proveedor |
| INV, IMP, RPT, EXT                | —                                                                                                                                                                                                                                       | Sin modelar; §4 describe los puntos de enganche                                     |

La migración `projects-spine` aterrizó la columna vertebral del MVP: once tablas que
alcanzan para que una solicitud entre con folio, caiga en la bandeja de un área, se
convierta en proyecto y pase por etapas con visto bueno. Lo que quedó fuera es la mitad
*declarativa* de FLW y todo TSK, y §6 dice cómo entran sin volver a mover lo que ya está.

La forma autoritativa es `dbml/current.dbml`, que `scripts/genDBML.js` regenera después de
cada migración. Los `.dbml` escritos a mano que sirvieron de propuesta vivían en
`docs/design/` del directorio contenedor `ImagenUAQ/`, **fuera de este repositorio**; ya no
son la referencia de nada implementado, y quien clone solo `imagenuaq-backend` nunca los
tuvo. Este documento es lo que queda de ellos.

## 1. La columna vertebral

Cinco módulos que se leen como una sola cadena, y de los que cuelgan todos los demás:

```
schemas → schema_versions ─┬─ sheets                     (RF-MIG-01: el Excel sigue vivo)
                           │
           requests ─────┴──→ projects ─┬─ flow_phases → flow_stages ←── project_stages ──→ approvals
          │   (data JSONB)                ├─ project_field_values            (definición)      (ejecución)
                                          └─ notes                           (sin modelar; sin tasks, §2.18)

statuses  (catálogo por área; projects.status_id, requests.status_id)

workflows → workflow_versions → flow_phases → flow_stages   (plantillas, §2.1, §2.17)
```

Una solicitud entra por un formato (`schema_versions`), recibe folio y cae en la bandeja
del área (`RF-SOL-03`, `RF-SOL-04`). Una o varias solicitudes se convierten en proyecto
(`RF-PRY-01`). El proyecto pasa por fases de etapas: cada etapa es una definición en
`flow_stages`, cada intento de hacerla una fila en `project_stages`, y cada visto bueno una
fila en `approvals` (`RF-FLW-03`, `RF-PRY-03`). Las tareas colgarán del proyecto y,
opcionalmente, de la etapa.

Las mismas `flow_phases` y `flow_stages` guardan las plantillas de flujo, colgadas de una
versión en vez de un proyecto (§2.17). Las etapas de un proyecto se crean hoy a mano; que
un proyecto parta de una plantilla es el incremento siguiente (§6), y copia sus
definiciones sin mover nada de lo que ya está.

## 2. Decisiones de diseño

Las que cambian la forma del esquema y son caras de revertir después.

### 2.1 El flujo es una secuencia de fases, no un grafo

`RF-FLW-09` permite que un mismo proyecto derive en trabajo **simultáneo** para más de un
área, y `RF-FLW-02` pide armarlo en una interfaz visual. Una columna `orden int` sobre las
etapas no puede expresar trabajo en paralelo.

La primera propuesta fue un grafo: `workflow_stages` como nodos, `workflow_transitions` como
aristas y la posición de cada nodo en pantalla. **Se reemplazó por fases** (`flow-templates`)
porque el diseñador que se construyó arma el flujo por columnas: una fase es un conjunto de
etapas que trabajan a la vez, y la siguiente fase empieza cuando la anterior terminó. Eso
expresa la bifurcación (varias etapas en una fase) y la reunión (la fase siguiente espera a
todas), que es lo que las entrevistas describen, con un orden entero por fase y sin
posiciones que guardar.

**El límite, dicho para que no se descubra:** una bifurcación o una reunión solo ocurre en el
borde de una fase. Dos cadenas independientes que avanzan a ritmos distintos —diseño →
imprenta al lado de video → edición, cada una por su cuenta— no se pueden expresar. Si
aparecen, las aristas se agregan sobre `flow_stages` sin rehacer las tablas.

**Consecuencia:** `projects` **no** lleva `current_stage_id`. Con etapas en paralelo no hay
una etapa actual sino varias; la etapa actual es el conjunto de filas de `project_stages`
con `status = 'active'`. Poner esa columna es el error que obliga a rehacer el módulo
cuando aparece el primer proyecto que va a diseño e imprenta a la vez.

**Implementado así.** `flow_phases.seq` es el orden de las fases y es lo único que decide qué
sigue; `flow_stages.seq` es el orden de presentación dentro de una fase y no decide nada.

### 2.2 Formatos y flujos se versionan; las versiones publicadas son inmutables

`RF-SOL-01` y `RF-FLW-02` piden que coordinación dé de alta formatos y flujos sin
desarrollo. Si esas definiciones se editan en su lugar, dos cosas se rompen: una solicitud
vieja deja de poder mostrarse con los campos con los que se capturó, y un proyecto en
vuelo cambia de flujo a media ejecución.

Por eso `schemas → schema_versions` y `workflows → workflow_versions → flow_phases →
flow_stages`. Editar publica una versión nueva; `requests.schema_version_id` y
`projects.schema_version_id` apuntan a la versión con la que nacieron y nunca se mueven.

Las tablas se llaman `schemas` y `schema_versions`, no `forms` y `form_versions`: el mismo
objeto describe el formato de captura **y** el destino de una importación de Excel
(`sheets.schema_version_id`, §2.9), y llamarlo formato dejaría el segundo uso sin nombre.
El costo del nombre es que "schema" ya significa otra cosa en Postgres; se aceptó porque
ninguna de las dos acepciones aparece en las consultas de la otra.

**La inmutabilidad es un trigger, no una convención.** `schema_versions_immutable` rechaza
todo `UPDATE` sobre la tabla. Dejarla en la orquestación es dejarla al cuidado del próximo
que escriba un `UPDATE`, y para cuando se note, la historia que protege ya se reescribió.
Es el mismo criterio que `folders_no_cycle`. Las plantillas de flujo llevan tres:
`workflow_versions_immutable` rechaza editar una versión, y `flow_phases_immutable` y
`flow_stages_immutable` rechazan editar las fases y etapas de una versión o agregarle algo
después de publicada. Publicar escribe versión, fases y etapas en una sola sentencia, así
que pasa.

### 2.3 El payload de la solicitud es JSONB; los campos que se buscan son columnas

`RF-SOL-06` exige conservar **todo** lo capturado, incluidos los campos que después ocupa
facturación. `RF-SOL-05` exige buscar por nombre, entidad, folio, responsable y estatus.

Las dos cosas no quieren el mismo almacenamiento:

- `requests.data jsonb` guarda la captura completa, sea cual sea el formato. Un modelo EAV
  (`request_field_values`) daría lo mismo con un join por campo y sin ganar nada: nadie
  consulta un campo suelto de un formato arbitrario.
- Lo que `RF-SOL-05` busca sube a columnas reales (`folio`, `title`, `requester`,
  `status_id`, `assignee_id`). Son las mismas para todos los formatos, así que no
  dependen de la definición dinámica.
- La definición de los campos vive en `schema_versions.fields jsonb`, un arreglo ordenado.

**Esto último invierte lo que esta sección decía.** El argumento original era que los
campos debían ser filas (`form_fields`) porque el constructor de formatos y el validador
los consultan y los ordenan. Los consultan, sí, pero **de una versión a la vez**, que es
una sola lectura en JSONB; y nada busca a través de las definiciones de formatos
distintos, que es lo único que las filas comprarían. El orden, que era el otro motivo, lo
da el índice del arreglo sin una columna `sort_order`.

Las filas vuelven el día que algo consulte campos entre formatos —un reporte de "qué
formatos piden tiraje", por ejemplo—. Mientras tanto, el `CHECK jsonb_typeof(fields) =
'array'` es lo que impide que la columna degenere en un objeto suelto.

**La forma de los campos** (`schema-field-sections`, `orchestration/schemas.js`) son dos
secciones, cada una con un arreglo ordenado:

```json
{
  "deliverables": [
    { "code": "doc_cot", "name": "Documento de cotización", "type": "document",
      "note": "PDF con la firma de Alma", "required": true }
  ],
  "information": [
    { "code": "inst_pet", "name": "Institución que hace la petición", "type": "text",
      "note": "", "required": true }
  ]
}
```

- `deliverables` es lo que el formato pide **producir**; `information`, lo que pide
  **declarar**. La agrupación se guarda en vez de derivarse: el constructor de formatos y la
  pantalla de captura muestran dos listas, y con un arreglo plano las armaban filtrando.
- `code` es `snake_case` y único **entre ambas secciones**. Es la llave en `requests.data`, el
  destino que nombra el mapeo de columnas de una hoja (§2.10) y la `key` bajo la que el valor
  cae en `project_field_values`; ninguno de los tres sabe de qué sección salió, así que el
  espacio de nombres es uno solo.
- `type` es un `data_types.code`; la coerción por la que pasa un valor la decide el tipo. Las
  lecturas agregan `baseType` del catálogo, para el cliente que solo distingue texto de
  número.
- `note` es la indicación humana del campo; puede ir vacía. `required` rechaza la solicitud
  sin ese valor.
- Ambas llaves de sección son obligatorias; una puede ir vacía, las dos no.

**Las secciones llevan arreglos y no objetos indexados por código**, y el motivo es del
almacenamiento: `jsonb` **no conserva el orden de las llaves de un objeto** —las reordena por
longitud y luego por bytes—, así que un objeto indexado por código perdería el orden de
captura y habría que reponerlo con un atributo `order` mantenido a mano. El arreglo lo
conserva sin pedir nada.

**No hay bandera `propagate`, y eso es una decisión.** Una versión anterior marcaba campo por
campo cuál salía hacia `project_field_values`. La propagación existe justamente para que las
herramientas posteriores —etiquetas, existencias, facturación— lean los datos del proyecto sin
recaptura (`RF-FLW-06`, `RF-IMP-05`), y en la organización no hay valores reservados que
justifiquen excluir alguno: **todo valor capturado viaja**, cada uno bajo su código. Un campo
es, en palabras de la coordinación, "simplemente un valor con su clave".

Las plantillas que pide `RF-SOL-01` ("conforme crecen las coordinaciones") son **clones**:
`POST /api/schemas/:id/clone` copia los campos de la última versión a la versión 1 de una
identidad nueva. Un catálogo de grupos de campos que los formatos compusieran se descartó:
añade una tabla y una regla de propagación para una reutilización que la copia ya da, y los
formatos que nombran las entrevistas comparten un puñado de campos, no bloques.
`schema-field-sections` siembra cinco formatos de partida (`solicitud_general`,
`papel_institucional`, `impresion`, `diseno_grafico`, `fotografia`) precisamente para
clonarlos.

### 2.4 Los valores que cruzan etapas son filas, no un JSONB acumulado

`RF-FLW-06` es explícito: el número de orden que genera diseño debe aparecer en el
registro de facturación de imprenta sin recaptura. `RF-IMP-08` lo repite desde el otro
lado.

`project_field_values(project_id, key, value, produced_by_stage_id)` guarda esos valores
como filas porque, a diferencia del payload de la solicitud, **otros módulos los buscan**
(imprenta busca por número de orden) y `RF-PRY-03` quiere saber qué etapa los produjo. Un
`projects.data jsonb` mutable perdería la procedencia y obligaría a un índice GIN para lo
que aquí es una búsqueda por igualdad.

### 2.5 El formato enruta a través del flujo, no por su cuenta

`RF-SOL-02` pide que cada formato esté asociado al área a la que se dirigen sus
solicitudes (el formato 02, papel institucional, cae primero a diseño gráfico).

En vez de una tabla de áreas destino en paralelo, `schema_versions.workflow_version_id`
apunta al flujo, y las etapas de su primera fase definen a qué áreas cae. Un solo lugar
decide el enrutamiento, que es también lo que `RF-FLW-04` automatiza al dar el visto bueno.
Es la misma lección de la migración `schema-proofing`: la jefatura de área estaba en tres
lugares y ninguno los mantenía de acuerdo.

**Revisable.** Si aparece un formato que debe existir sin flujo, la salida es permitir
`workflow_version_id` nulo más un área de destino explícita, no reintroducir la tabla
paralela.

**Implementado por la solicitud, no por el formato** (`request-flows`). El reparto quedó en la
solicitud: se le aplica una plantilla —se copia— o se le diseña un flujo, y cae en la bandeja
de cada área de su primera fase. La bandeja de un área es lo que se le asignó a mano más lo que
la tiene en la primera fase de su flujo; «sin repartir» es sin área y sin flujo. Al convertir, el
proyecto se lleva ese mismo flujo (§2.17). Lo que sigue pendiente es la mitad del formato: que
`schema_versions` sugiera una plantilla por omisión.

**El puente sigue en pie.** Antes de los flujos, el enrutamiento lo lleva `requests.area_id`: la
bandeja en la que la solicitud cayó, escrita al crearla. Es exactamente el "área de destino
explícita" del párrafo anterior, así que cuando entre FLW la columna no estorba —pasa a ser
el valor derivado de la etapa de entrada, y el único cambio es quién la escribe.

### 2.6 Las etapas se pueden repetir

Un visto bueno rechazado devuelve el trabajo a diseño. Por eso `project_stages` no es
única por la etapa sino por `(flow_stage_id, attempt)`: cada intento es una fila que apunta
a la misma definición. Sin el contador, el reproceso o sobrescribe la historia o falla al
insertar — y `RF-PRY-03` pide justamente esa historia.

Hasta `flow-templates` la clave fue `(project_id, area_id, seq, attempt)`, con `seq` ocupando
el lugar de la definición; eso impedía dos etapas de la misma área en una fase —propuesta y
visto bueno interno, ambas de diseño— y obligaba a copiar la definición en cada intento.
Con la definición separada (§2.17) las dos cosas desaparecen.

### 2.7 El historial de estatus se registra en `logs`, no en una tabla propia

`RF-USR-07` ya pide bitácora de quién creó, modificó o eliminó cada registro relevante.
Una `status_history` aparte sería un segundo mecanismo de auditoría para un caso
particular. `logs` ya tiene objeto (§5.3), así que los cambios de estatus son entradas
suyas.

Los vistos buenos **sí** son tabla propia (`approvals`): `RF-FLW-03` y `RF-FLW-05` los
tratan como un objeto de negocio con decisión, comentario y firmante, no como una traza.

**Y las ausencias también**, en `absence_status_history`, que es una excepción deliberada a
la regla de arriba. El motivo no es de forma sino de confidencialidad: `RF-AUS-13` restringe
quién puede ver el detalle de un permiso, y llevar ese rastro a la bitácora general
obligaría a que toda consulta contra `logs` recordara excluir `target_table = 'absences'`
para no filtrarlo. Mantener lo restringido dentro de las tablas `absence_*` deja una
frontera contigua que vigilar, en vez de un filtro que recordar.

Para las alertas de `RF-EST-03` y `RF-EST-04` ("lleva demasiado tiempo en el mismo
estatus") se desnormaliza `status_since` en la fila. Recorrer la bitácora para contestar
eso en cada consulta del tablero no escala, y el valor es reconstruible desde `logs` si
llega a divergir. Está implementado en `projects` y en `requests`; quien mueva
`status_id` tiene que mover `status_since` en el mismo `UPDATE`, y eso es regla de
orquestación, no del esquema.

Ojo con el nombre: `project_stages.status` **no** es un `status_id` del catálogo. Es la
máquina del flujo (`pending`, `active`, `waiting_external`, `done`, `cancelled`) y contesta
si el área puede trabajar; `statuses` contesta qué muestra el tablero (`RF-EST-01`). Son dos
preguntas distintas y por eso son dos columnas en dos tablas.

**El catálogo se edita en caliente y nada se borra.** `status.manage` es un tercer código de
permiso porque el catálogo no es un registro de trabajo: lo edita la coordinación, no quien
atiende un proyecto. Las lecturas se quedan en la sesión, porque todo tablero y todo
formulario necesitan su selector. Un estatus sale del catálogo poniéndose `is_active = false`,
nunca borrándose: `requests.status_id` y `projects.status_id` lo referencian, y desactivar
quita la opción de los selectores sin reescribir lo que ya pasó. El `code` y el `area_id`
tampoco se editan —son la etiqueta bajo la que se archivó lo anterior—, así que renombrar es
crear otro estatus.

`status-manage` agrega `rechazada` (global, terminal) porque los siete que sembró
`projects-spine` describen trabajo que avanza y ninguno dice "esto no se va a hacer"; sin él,
una solicitud rechazada se queda en `recibido` para siempre o se borra, y §2.8 existe
justamente para no perder lo que no se convirtió.

### 2.8 La solicitud no es un proyecto temprano

Es la fusión que casi todo borrador hace, y la que más cuesta deshacer. `RF-SOL-03` le da
folio a la solicitud **en cuanto entra**, antes de que nadie decida que es trabajo;
`RF-SOL-04` la pone en la bandeja del área; `RF-PRY-01` convierte **una o varias** en un
proyecto. Con una sola tabla, la solicitud rechazada no tiene dónde vivir y el proyecto que
nació de tres se queda con una.

Por eso `requests` y `projects` son tablas distintas y la relación va del lado de la
solicitud: `requests.project_id` nulo es una solicitud sin convertir, que es justo lo que
la bandeja consulta. Muchas a uno es la dirección que `RF-PRY-01` enuncia y la contraria no
tiene caso, así que no hay tabla puente.

**El folio lo genera la base.** `requests.folio` tiene `DEFAULT` sobre la secuencia
`requests_folio_seq`. Calcularlo en la orquestación con un `max() + 1` produce el mismo
folio dos veces exactamente cuando dos solicitudes entran a la vez, y `RF-SOL-03` pide un
identificador único. Reiniciarlo por año es cambiar la expresión del `DEFAULT`, no la
forma.

### 2.9 El Excel sigue vivo, y el sistema sabe cuál

`RF-MIG-01` no pide importar y olvidar: pide que las respuestas queden en la base
**mientras** el Excel actual se sigue usando, y `RF-MIG-02` pide poder traer lo que ya
existe. `src/routes/spreadsheets.js` ya lee un libro por Graph; lo que no tenía era dónde
anotar cuál libro, mapeado cómo, hacia qué formato.

`sheets` es ese registro. Tres decisiones dentro:

- **`drive_id` + `item_id`, no la URL.** Es el par que toman las llamadas a Graph; un
  enlace compartido ni sobrevive a que muevan el archivo ni identifica una tabla dentro
  del libro. `web_url` se guarda igual, porque es lo que un humano pega, pero es adorno.
- **`column_map` apunta a un `schema_version_id`, no a un `schema_id`.** Un mapeo se
  escribe contra las columnas de una versión concreta; apuntar a la identidad móvil lo
  desalinearía en silencio el día que el formato gane un campo. Reapuntarlo tras publicar
  una versión nueva es un acto deliberado, que es el costo correcto.
- **`last_imported_at`**, para que una importación periódica sepa desde dónde seguir en vez
  de releer el libro entero.

`requests.source = 'sheet'` es el otro extremo del hilo, y el `CHECK requests_sheet_origin`
impide que una solicitud capturada a mano diga venir de un libro.

### 2.10 El libro se lee con el acceso de una persona, no del sistema

`sheets` decía cuál libro; no decía **con qué acceso** se lee. La migración
`microsoft-accounts` lo resuelve con acceso delegado: alguien inicia sesión con su cuenta
Microsoft desde el frontend, consiente, y los libros que registra se leen como esa persona.
Cada `microsoft_accounts` es una de esas concesiones y `sheets.microsoft_account_id` dice
cuál lee cada libro. Cualquier cantidad de personas puede conectar una cuenta, y una cuenta
puede registrar cualquier cantidad de libros; ninguna de las dos cosas toca código.

Se descartó el registro de aplicación con permisos de aplicación (client credentials): leería
todos los drives del tenant bajo una sola identidad, más de lo que necesita el sistema y más
de lo que un tenant universitario le concede a una herramienta de una coordinación.

Tres decisiones dentro:

- **El refresh token va cifrado**, AES-256-GCM bajo `MS_TOKEN_KEY` de `.env`
  (`src/utils/crypto.js`). Microsoft lo rota en cada uso, así que la columna se reescribe
  cada vez que se lee un libro. El nombre de la columna contiene `token`, que es lo que
  `audit.js` redacta por patrón, así que la bitácora nunca lo lleva.
- **Una cuenta se revoca, no se borra.** `revoked_at` marca la concesión retirada — por la
  persona, o por Microsoft cuando el refresh falla con `invalid_grant` — y los libros que
  dependían de ella siguen diciendo qué cuenta hay que reconectar. El índice único es sobre
  `(user_id, ms_object_id)` entre las vivas: dos personas pueden conectar el mismo buzón
  compartido, cada una con su token.
- **`sheets.schema_version_id` ya admite NULL.** Registrar (qué libro) y mapear (hacia qué
  formato) son actos distintos y el segundo no tiene endpoint todavía; con NOT NULL la tabla
  no se podía insertar. NULL con `column_map` vacío se lee como "registrado, sin mapear", y
  la importación de `RF-MIG-02` lo rechaza en vez de adivinar.

Quién puede usar qué cuenta es regla de registros, no permiso: la persona que la conectó y
`admin`, aplicada en `orchestration/microsoft.js`. Los códigos `spreadsheet.read` y
`spreadsheet.write` dicen si alguien toca la función; aquello dice qué filas.

**El registro de aplicación también es dato** (`microsoft_app`, migración `microsoft-app`).
Las concesiones se hacen a una aplicación registrada en el portal de Entra — tenant, client
id y secreto — y ésos tres valores viven en una fila que un administrador guarda desde el
frontend, con el secreto cifrado bajo la misma `MS_TOKEN_KEY`. Es una sola fila con
`CHECK (id = 1)`, no una tabla genérica de configuración: un almacén clave/valor sería un
mecanismo inventado para un único uso. `.env` (`MS_*`) queda como respaldo cuando la fila no
existe, y es lo que usa la suite de pruebas. Crear el registro en sí sigue siendo un acto en
el portal: Microsoft no ofrece API para ello.

### 2.11 El solicitante es una cadena, no un padrón

`projects-spine` normalizó al solicitante en `entities` + `entity_contacts`, con llaves
foráneas desde `requests`, `projects` y `approvals`. **`requester-string` revierte eso.** La
coordinación decidió no llevar ese padrón, y el motivo es operativo: un registro de
solicitantes que cualquier captura alimenta acumula "Facultad de Química", "Fac. de Química",
"FCQ" y "facultad de quimica" como cuatro solicitantes, y el peor alimentador sería la
importación de hojas, que crearía una fila por cada variante que alguien escribió en un
formulario. Un padrón mal etiquetado es peor que una cadena: miente con estructura.

Lo que el padrón iba a sostener ya está sostenido por otra cosa:

- **Los externos** ven sus archivos por `access_tokens`, el mismo mecanismo temporal del
  drive personal, sin pantalla propia (`RF-EXT-01`, `RF-EXT-03`); no hace falta una fila que
  los identifique.
- **Los vistos buenos son internos** (`RF-FLW-03`). La conformidad del solicitante se captura
  como evidencia —un archivo, una nota—, no como firma, así que `approvals.approver_user_id`
  es obligatorio y no hay firmante externo.
- **Los pantones por facultad** (`RF-IMP-06`) ya son un catálogo indexado por nombre; el
  selector resuelve por cadena.
- **FIN** cobrará contra los datos fiscales que capture el formato, no contra una ficha de
  solicitante.

La cadena **sube a columna** (`requests.requester`, `projects.requester`) y no se queda en
`requests.data`, por el criterio de §2.3: `RF-SOL-05` busca por entidad solicitante, y el
autocompletado necesita un lugar del cual juntar las cadenas ya usadas. En el JSON la llave
cambiaría con cada formato (`dependencia`, `inst_pet`, ...) y las dos cosas tendrían que
adivinarla. Por lo mismo, los cinco formatos sembrados perdieron su campo `dependencia`.

**La deriva se contiene con autocompletado, no con una tabla.** `GET /api/requesters` regresa
las cadenas en uso con su número de apariciones, de más usada a menos; el nombre se corrige al
convertir la solicitud, que es donde un humano ya está viendo el registro. El índice es btree
sobre `lower(requester)`, que sirve al prefijo y a la igualdad; un `ilike '%algo%'` lo ignora,
y a esta escala eso es aceptable. El día que no lo sea, la respuesta es `pg_trgm`.

**Revisable.** Si aparece un dato que de verdad pertenezca al solicitante y no a la solicitud
—datos fiscales que no se recapturan, un portal con sesión propia—, la salida es una tabla
`requesters` con la cadena como llave natural y un `requester_id` nulable al lado de la
columna, no revivir `entities` con sus contactos.

### 2.12 La llave del proyecto se genera, y la etapa la cierra un visto bueno

`projects-intake` cerró las tres cosas que le faltaban al proyecto para tener API.

**La llave se genera y se puede sobrescribir.** `projects.key` se asignaba a mano, lo que está
bien cuando alguien bautiza el proyecto y estorba cuando la vía normal es convertir una
solicitud: la conversión se detendría a que una persona invente un nombre, y lo que se teclea
en ese momento es `PROYECTO-1`. Una secuencia da `PRY-000001` igual que `requests_folio_seq` da
`SOL-000001`, y quien sí quiere nombrar sigue mandando su llave, que se pasa a mayúsculas antes
de que el CHECK la vea. Sigue sirviendo como nombre de carpeta.

**La etapa no se marca `done` a mano.** `PATCH .../stages/:id` mueve `pending → active`,
`active ↔ waiting_external` —con el motivo que pide `RF-FLW-07`, y al salir del bloqueo el
motivo se borra porque describía una espera que terminó— y `→ cancelled`. `done` se rechaza:
una etapa se cierra registrando un visto bueno, que es lo que `RF-FLW-03` quiere que quede
escrito. Una etapa ya `done` o `cancelled` no cambia de estatus; se repite (§2.6).

**El rechazo abre el siguiente intento en la misma sentencia.** `advanceStage()` cierra la fila
y abre lo que sigue en un solo statement. Un rechazo abre la misma definición con
`attempt = max + 1`, que es lo que cuenta el índice único: dos llamadas simultáneas chocan
contra el índice y no entre ellas.

**Aprobar la última etapa abierta de una fase abre la siguiente** (`RF-FLW-04`, desde
`flow-templates`). Si al cerrar la etapa no queda nada `pending`, `active` ni
`waiting_external` en su fase, las etapas `pending` de la siguiente fase que tenga alguna pasan
a `active` en la misma sentencia, y cada una se anuncia con `stage_activated`. Una etapa
cancelada no retiene la fase; una pendiente sí, porque todavía no se hizo. Un rechazo nunca
avanza.

**Firmar desde el proyecto pide `project.write`, tomar parte en él y liderar el área de la etapa** o
una superior (`RF-USR-06`, `RF-FLW-03`); es el criterio de «Mis tareas» (§2.18). Al principio
bastaba `project.write`, y con eso cualquiera que lo tuviera editaba, firmaba y borraba proyectos de
otra área. Toma parte quien creó el proyecto, quien tiene una etapa, quien está en un área con etapa
en él y quien lidera un área superior a una de esas (`RF-USR-04`). La coordinación toma parte en
todos. La misma regla (`projectAccess.js`) cubre editar, cambiar de estatus, cerrar, archivar,
borrar, las etapas y los valores. `GET /api/projects/:id` la contesta como `editable`, y por etapa
como `canDeliver` y `canSign`, para que la pantalla no ofrezca lo que el servidor rechaza.
`approvals.approver_user_id` es
NOT NULL y es el actor de la sesión; `evidence_file_id` es nulable y espera a que ARC tenga
carga de archivos (§2.11).

**Borrar un proyecto es lógico y arrastra lo suyo.** En la misma sentencia sus solicitudes vuelven a
la bandeja sin proyecto (`RF-PRY-01`), sin el flujo, que ya era del proyecto. Sus etapas y órdenes de
impresión abiertas se cancelan, y sus carpetas, archivos y registros de finanzas se marcan borrados,
estos con su renglón de `logs` (`RF-USR-07`). Nada se borra de verdad.

**Cerrar se niega con etapas abiertas.** Es la forma más barata de la pregunta de `RF-EST-05`
—qué queda pendiente—; las mitades de facturas y evidencia de ese requerimiento esperan a FIN y
ARC. Archivar es un acto distinto de cerrar (trabajo terminado contra quitado de en medio) y
tiene su columna y su ruta.

**El estatus que puede vestir un proyecto está acotado**: global, o de un área que tenga una
etapa en ese proyecto. Si no, un tablero terminaría mostrando el vocabulario de otra área.

### 2.13 Una fila de la hoja se reconoce por su contenido

`request-intake` le dio a la solicitud lo que necesita para venir de un libro sin duplicarse.

**Graph no da un identificador estable de renglón.** `/rows` los entrega por índice, y ese
índice se mueve en cuanto alguien ordena la hoja, inserta arriba o arrastra celdas. Así que la
huella es un `sha256` de las celdas que el mapeo declare (`hashColumns`), normalizadas
—recortadas, en minúsculas, con los espacios colapsados—, guardada en `requests.source_hash` y
única por libro (`uq_requests_sheet_hash`, parcial). Reimportar la misma hoja recalcula las
mismas huellas y no crea nada; reordenarla tampoco. `source_index` se guarda, pero como
decoración: sirve para volver a ver el renglón, no para identificarlo.

**Se descartó escribir la marca de leído de vuelta en la hoja**, que es lo que `docs/Plan de
desarrollo.md` proponía para I2. Habría necesitado permiso de escritura en Graph
(`Files.ReadWrite.All`, otro consentimiento), una columna reservada en cada libro y la confianza
de que nadie la borra. La huella en la base no le pide nada a la hoja y no se puede alterar
desde Excel.

**El costo, dicho:** la huella solo cubre las columnas que el mapeo nombra. Si alguien corrige
una celda que sí entra, la fila se lee como nueva, y para eso está `possible_duplicate_of`: la
importación busca una solicitud del mismo libro con el mismo título y solicitante normalizados y
liga la nueva con ella, para que una persona decida. Si corrige una celda que no entra, el cambio
es invisible por diseño.

**`source_data` guarda el renglón completo indexado por encabezado, incluidas las columnas que el
mapeo ignora.** `RF-SOL-06` pide conservar todo lo capturado, y el mapeo de hoy no sabe qué va a
ocupar facturación mañana.

**La coerción de valores es una sola** (`src/utils/fieldValues.js`, pura): el mismo valor llega
escrito en un formulario, mandado por un cliente y leído de una celda, y los tres tienen que
acabar igual en `requests.data` o la bandeja muestra una fecha como `45000` y otra como
`15/03/2023`. El tipo decide la coerción, nunca la regla del mapeo: un mapeo puede decir en qué
orden está escrita una fecha, no que una cantidad se lea como fecha. Las fechas de Excel llegan
como serial —días desde 1899-12-30, por el bug del año bisiesto 1900 que Excel conserva— y los
seriales 1 a 60 caen en el rango que ese bug corrompe, así que se rechazan en vez de contestar un
día equivocado.

**Un año de dos dígitos también se rechaza, por la misma razón y con más filo.** Excel *muestra*
una fecha real como `1/8/26`, y leer esa celda como texto —lo que hace `from: "text"`— daba
`1926-08-01` sin error alguno, porque `Date.UTC(26, …)` interpreta 0 a 99 como 1900 + n. Una fecha
de entrega con cien años de retraso y ninguna queja es peor que una fila rechazada, así que la
coerción exige cuatro dígitos y el mensaje dice la salida: mapear la columna como fecha de Excel
en vez de como texto, que es donde el dato está completo. El año se fija además con
`setUTCFullYear()` y no se le pasa al constructor, porque ese mapeo de 1900 ocurre incluso con
`"0026"` escrito con sus cuatro dígitos.

**`source = 'sheet'` no se puede pedir por la API.** Solo la importación inserta esas filas,
porque es la única que tiene la huella y el renglón crudo; el CHECK `requests_hash_origin` lo
respalda.

**Convertir lleva todo.** El solicitante (corregible en ese momento, que es donde cae el
autocompletado), la versión del formato, y **cada valor capturado** como fila de
`project_field_values` bajo su código. Si dos solicitudes traen la misma clave, gana la primera y
las demás se regresan en `conflicts` en vez de perderse en silencio. Una solicitud ya convertida
no se edita ni se borra —el proyecto perdería lo que contesta—, salvo el solicitante.

### 2.13b La clave de un campo es vocabulario, no una etiqueta local

Una clave no pertenece al formato que la declara: es lo que nombra al valor en `requests.data` y
en `project_field_values`. Si un formato declara `numero_orden` como `text` y otro como `date`, un
proyecto acaba con dos cosas distintas bajo un solo nombre y la orden de impresión lee la que
encuentre.

Por eso **publicar un campo cuya clave ya existe con otro tipo se rechaza**, nombrando el formato
donde ya vive y con qué tipo. Reusarla con el mismo tipo es lo contrario de un problema: es el
punto. `GET /api/schemas/field-keys` es el vocabulario —cada clave publicada alguna vez, con su
definición más reciente y en qué formatos vive— y el constructor de formatos lo ofrece como
selector: al caer en una clave que ya existe, el nombre y el tipo se llenan solos y quedan
bloqueados.

Las claves de versiones retiradas **siguen** en el vocabulario: tienen datos capturados debajo, así
que no se pueden reusar con otro significado solo porque el formato de hoy dejó de pedirlas.

**La consecuencia, dicha:** el tipo de un campo tampoco cambia publicando una versión nueva. Es la
misma regla, no otra —los valores ya capturados son del tipo viejo y cambiarlo los volvería
mentira—. El nombre y la indicación sí se pueden cambiar, porque son etiquetas y no cambian lo
que el valor es.

**Un dato que ningún formato pide se registra aparte.** Una etapa puede entregar algo que la
solicitud nunca captura —el costo total, el número de guía—. Antes, el diseñador de flujos dejaba
escribir esa clave suelta: el proyecto la mostraba cruda, como texto, y no ofrecía dónde
capturarla, así que el visto bueno que la exigía no se podía dar. Ahora `field_keys` la registra
con su nombre y su tipo (`POST /api/schemas/field-keys`, para quien diseña formatos, flujos o
etapas de un proyecto), la clave sale del nombre, y `GET /api/schemas/field-keys` la lista junto
con las de los formatos (`source: registered`). La regla es la misma: una clave registrada no
puede publicarse en un formato con otro tipo. Las dos claves del pedido de finanzas (§2.15) viven
ahí también.

### 2.14 La etapa declara lo que recibe y lo que entrega

`stage-io-and-finance` le dio a la etapa dos arreglos: `inputs`, las claves de
`project_field_values` que quien atiende la etapa necesita para trabajar, y `outputs`, las que la
etapa entrega. Desde `flow-templates` viven en la definición, `flow_stages.input_keys` y
`output_keys`, junto a dos notas libres (`input_note`, `output_note`) que describen para una
persona lo que entra y lo que sale.

**Esto convierte `RF-FLW-06` en una garantía y no en una intención.** Antes una etapa producía
valores y la siguiente los encontraba si alguien se acordó de capturarlos;
`produced_by_stage_id` lo registraba después del hecho. Ahora **el visto bueno se niega** si una
salida declarada no tiene valor, nombrando cuál falta. Por eso imprenta encuentra el número de
orden: diseño no pudo cerrar sin capturarlo.

Solo se exigen las salidas, y solo al aprobar. Las entradas son informativas: un dato que no
llegó es el motivo por el que una etapa se queda esperando (`RF-FLW-07`), no un error de captura.
Rechazar tampoco exige nada —el trabajo se está devolviendo, no se entregó—, y el intento que se
abre comparte la misma declaración, porque es la misma definición.

**Editar la declaración alcanza a todos los intentos**, incluidos los ya cerrados: es una sola
definición. Un visto bueno no guarda copia de las salidas que exigió; si esa historia hace falta
algún día, se agrega a `approvals`, no se vuelve a copiar la definición por intento.

Son `jsonb` y no una tabla puente por lo mismo que los campos de un formato: se leen de una etapa
a la vez y nada busca entre etapas distintas.

### 2.15 El folio de una factura en un formato es un tipo de campo; la factura es un registro

`factura` y `cotizacion` entran a `data_types` como `string` con `properties.finance = true`.
Guardan el folio o la referencia que genera el sistema financiero de la UAQ cuando un formato lo
captura, que `RF-MIG-04` dice que se escribe a mano porque este sistema no lo sustituye.
`properties.finance` es cómo el resto del sistema sabe que un campo es de finanzas sin mantener
una lista aparte, igual que `properties.format` dice que un `email` se valida como dirección.

Esta sección decía antes que factura y cotización *eran* tipos de campo y no tablas. Eso alcanzaba
para un folio, pero no para contar cuántas facturas tiene un proyecto (`RF-FIN-07`), llevar el
estatus de cada una (`RF-FIN-03`, `RF-FIN-10`) ni su monto y su proveedor (`RF-FIN-06`). Desde
`finance-quotes-invoices` son registros con tabla propia (§2.20); el tipo de campo se queda para
el folio dentro de un formato.

**Finanzas ve el tablero y puede pedir.** El rol `finance` recibe `project.read` —el tablero
completo— y `finance.request`, con una sola ruta:
`POST /api/projects/:id/finance-request {kind, needed, note, count}`. Escribe dos claves
reservadas, `requiere_factura` y `requiere_cotizacion`, como valores ordinarios del proyecto, así
que el filtro del tablero las ve sin caso especial, y con `count` declara cuántas facturas espera
el proyecto (`projects.expected_invoice_count`). Retirar el pedido borra la fila en vez de escribir
«no» —un «no» guardado es indistinguible de un proyecto que nadie miró— y borra la cuenta
declarada.

No se le da `project.write` porque ese permiso alcanza para etapas, vistos buenos y cierre, que
no es lo que finanzas necesita (`RF-USR-05`: leer y escribir son independientes). Su trámite
propio —decidir cotizaciones, proveedores, después oficios y pagos— es `finance.write` (§2.20). El
código es `finance.request` y no `project.request` porque en este dominio «request» ya es la
solicitud.

### 2.16 El mapeo de columnas es un documento, y la corrida deja constancia

`sheet-imports` cerró la mitad que faltaba de `RF-MIG-02`: decir a qué formato se parecen las
filas de un libro y qué columna alimenta cada campo, sin tocar código, y dejar por escrito qué
pasó en cada importación.

**El mapeo vive en `sheets.column_map` y es mutable, a propósito.** No se versiona. Lo que sí es
inmutable es la versión del formato a la que apunta (`sheets.schema_version_id`), y lo ya
importado guarda su propia captura en `requests.data` y `source_data`, así que corregir el mapeo
no reescribe historia: cambia cómo se leerá la próxima fila. Una tabla de mapeos versionados
habría pedido saber qué versión leyó cada fila, que es exactamente lo que `source_data` ya
contesta mejor —guarda el renglón crudo, no la regla—.

**Las columnas se nombran por el texto de su encabezado, no por su posición.** Reordenar la hoja
—que pasa— no rompe nada; renombrar un encabezado —que también pasa— es un 400 que nombra la
columna al guardar, y un 409 al importar si la hoja cambió después. Las dos son fallas ruidosas,
que es lo que se quería: una importación que lee la columna equivocada en silencio es peor que una
que no corre.

**Las operaciones son cuatro** y se validan en `src/utils/columnMap.js`, pura:
`column` (una celda), `constant` (el mismo valor para todas las filas), `concat` (unir columnas) y
`split` (partir una celda por un separador y tomar un pedazo). `from: "text"` lee la celda como
Excel la muestra en vez de su valor, porque una fecha real llega como serial y a veces lo que
importa es lo que se ve. Una regla solo puede decir lo que la hoja sabe —en qué orden está escrita
una fecha, qué palabras son «sí»—; **el tipo del campo destino decide la coerción**, siempre
(§2.13). Al guardar, cada regla se poda a las llaves que su operación usa: un `constant` que
todavía recordara la columna que alguien intentó primero se leería como una regla que la usa.

**El estatus se traduce, no se ignora.** `column_map.status` lleva una tabla del vocabulario de la
hoja al catálogo (`{"VoBo": "esperando_vb"}`, sin distinguir mayúsculas) y un `default` que es un
**código** de estatus, no un valor de celda. Sin eso, importar un rastreador con 24 filas
terminadas las metería todas como trabajo nuevo, y la bandeja sería inútil el primer día. Los
códigos se validan contra `statuses` al guardar el mapeo, no al importar.

**Lo importado llega sin área.** No hay `target_area_id` en el libro: quién atiende una solicitud
depende de la solicitud, y el libro no lo sabe. Se reparte a mano desde la bandeja, que por eso
acepta `GET /api/requests?areaId=none`. La consecuencia, dicha: si nadie reparte, nadie las ve en
su área, y eso es visible —el filtro las cuenta— en lugar de silencioso, que es lo que un área por
omisión habría producido.

**`sheet_imports` es la constancia de la corrida.** Cuántas filas se leyeron, cuántas entraron,
cuántas ya estaban, cuántas fallaron y con qué mensaje, cuántas quedaron marcadas como posible
duplicado. Sobrevive a la respuesta HTTP porque «¿por qué no entró esa fila?» se pregunta al día
siguiente, no en el momento. Las filas son independientes: una que no se puede leer se anota y la
siguiente se intenta igual, porque detenerse en la fila 12 de 300 obliga a adivinar qué quedó
dentro.

**El `dryRun` cuenta y no escribe nada**, y es lo que hace juzgable un mapeo antes de aplicarlo,
junto con `POST /:id/mapping/preview`, que transforma las primeras filas sin guardar el mapeo
siquiera. La pregunta «¿esta columna es el tiraje?» es sobre los datos, no sobre la regla.

**El área no va a ser un campo del libro, y eso ya está decidido** (2026-09-28). Se consideró un
`target_area_id` en `sheets`, o un `areaId` dentro del `column_map`, para que lo importado no
llegara sin área. Se descartó: lo que un libro debería señalar es la **plantilla de flujo** con la
que nacen sus proyectos, y de ahí el área sale sola —de la etapa de entrada, que es lo que §6 y el
incremento de flujos declarativos ya plantean (`Requests.create` toma el área de las etapas de la
primera fase)—. Poner el área en el libro sería guardar dos veces la misma decisión y dejar que
se contradigan. Mientras un libro no pueda señalar una plantilla, lo importado sigue llegando sin área y se reparte
desde la bandeja; el filtro `areaId=none` es lo que hace que eso se vea en lugar de perderse.

**Una celda vacía en un campo obligatorio se resuelve en el mapeo, no rechazando el renglón.** La
regla admite `default`, que se usa justo cuando la celda viene vacía, y el asistente lo ofrece como
«Si viene vacía». Hizo falta descubrirlo importando de verdad: la primera corrida del rastreador
real metió 14 filas y rechazó 10, todas por la misma columna vacía en un campo obligatorio, y sin
ese control la única salida era quitarle el «obligatorio» al campo —cambiándoselo a todos los
formatos que lo usan— o vivir sin esas filas. Los motivos quedan en `sheet_imports.errors`, así que
la pregunta se contesta después y no sólo en el momento.

**Se puede poner la raya: marcar lo que ya estaba sin importarlo** (`sheet-row-marks`). Un
rastreador que ya lleva meses llega con dos docenas de renglones atendidos y cerrados desde antes
de que el sistema existiera. Importarlos crea dos docenas de solicitudes que nadie va a trabajar;
dejarlos significa que cada corrida futura los vuelve a leer, a intentar y —cuando les falta un campo
obligatorio— a reportar como error. `POST /api/spreadsheets/:id/baseline` calcula la huella de cada
fila de hoy y la guarda en `sheet_row_marks` **sin crear nada**, y `listSourceHashes()` une los dos
conjuntos, así que la importación las salta igual que si existiera la solicitud.

Tres cosas de esa tabla son decisiones:

- **Tabla y no columna en `sheets`.** Son muchas huellas por libro, una por renglón, y
  `UNIQUE (sheet_id, source_hash)` es la misma forma que ya tiene el antiduplicado, así que nada
  más de la importación cambia.
- **Marcar no lee ni valida los valores**, porque no va a guardar ninguno: una fila a la que le
  falta un campo obligatorio se puede marcar, y ése es justamente el caso normal. Sí necesita el
  mapeo, porque la huella se calcula sobre `hashColumns`.
- **Se guarda quién y cuándo, y se puede deshacer** (`DELETE .../baseline`). Marcar es un clic con
  consecuencia —esas filas dejan de entrar— y una decisión sin vuelta dejaría renglones fuera del
  sistema para siempre. Deshacer no toca lo ya importado: esas solicitudes siguen protegidas por su
  propia huella.

El límite es el mismo que el del antiduplicado: la huella depende de `hashColumns`, así que cambiar
esas columnas desalinea las marcas igual que desalinea las solicitudes ya importadas. Una razón más
para preferir una columna de identificador sobre el contenido.

**El costo, dicho:** la importación corre dentro de una petición HTTP y la lectura se corta a
10 000 filas. Para los rastreadores que existen —decenas o cientos de filas— alcanza; miles
pedirían un trabajo en segundo plano, que no está.

**Lo que llena el equipo es un campo interno.** Un rastreador suele traer columnas que no captura
el solicitante sino el equipo: folio, costo, número de guía. Un campo del formato con
`internal: true` las recibe como cualquier otro, y el mapeo las importa. El formulario del
solicitante nunca muestra un campo interno, y por eso no puede ser obligatorio: el servidor rechaza
`internal` junto con `required`. Si una etapa produce ese dato, la etapa también lo declara como
salida (§2.14), y su visto bueno lo exige.

### 2.17 La definición de la etapa se separa de su ejecución

`flow-templates` partió `project_stages` en dos. Hasta entonces una fila llevaba a la vez **qué es
la etapa** —área, título, orden, lo que recibe y lo que entrega— y **cómo va** —estatus, intento,
fechas, bloqueo—, y un rechazo copiaba lo primero en la fila del intento siguiente. Una plantilla
de flujo necesita lo primero sin lo segundo, y la alternativa obvia, una `workflow_stages` para
plantillas con las mismas columnas que `project_stages`, era la duplicación que ya costó la
jefatura de área en tres lugares (`schema-proofing`).

```
flow_phases   (workflow_version_id XOR project_id, seq, name)
  └─ flow_stages   (area_id, title, seq, input_keys, output_keys, notas, estimated_days,
                    default_assignee_id)                                    ← definición
       └─ project_stages   (attempt, status, assigned_to, fechas, bloqueo)  ← ejecución
            └─ approvals
```

**Una fase pertenece a exactamente un dueño**: una versión de plantilla, una solicitud o un
proyecto (`flow_phases_one_owner`; el tercero lo agregó `request-flows`), con un índice único
parcial por cada uno. Aplicar una plantilla a una solicitud copia sus fases y etapas: la
solicitud puede ajustar su copia sin tocar la plantilla, y la plantilla puede publicar otra
versión sin mover lo que ya está en curso. **Convertir mueve las filas, no las copia**: las
mismas fases cambian de dueño de la solicitud al proyecto, y cada etapa recibe su primer intento
en `project_stages` —la primera fase activa—, así que lo que se revisó al repartir es literalmente
lo que se ejecuta. `workflow_version_id` en `requests` y `projects` dice de qué versión salió el
flujo. Un disparador impide que `project_stages` apunte a una etapa de plantilla: una plantilla no
se ejecuta.

**`project_stages.project_id` se fue.** El proyecto ya está en la fase de la definición;
guardarlo también en la ejecución era tenerlo dos veces, sin nada que mantuviera las copias de
acuerdo. Todo lo que lo leía tenía que unir con la definición de todos modos para saber el área o
el título. `query.js` hace esa unión en un solo lugar y entrega la etapa con los nombres de antes,
así que la orquestación casi no cambió.

**La persona sugerida es de la plantilla y de la solicitud; el responsable es del intento.**
`flow_stages.default_assignee_id` se llena en plantillas y en solicitudes, y al publicar o guardar
tiene que ser miembro activo del área de la etapa —es el único momento en que se puede revisar con
honestidad: la gente cambia de área—. Al clonar se vuelve a revisar y, si la persona ya no
califica, la copia sale sin ella en vez de fallar. Al convertir pasa a `project_stages.assigned_to`
si sigue en el área, y se borra de la definición del proyecto. `project_stages.assigned_to` sigue siendo el reparto del responsable de área
(`RF-TSK-01`), por intento.

**Un área que usa alguna versión de plantilla ya no se puede borrar**: las versiones son
inmutables, así que la referencia no se va. `areas.js` traduce el bloqueo a un 409, igual que con
las personas asignadas.

### 2.18 La etapa es la tarea; la carga se cuenta en etapas, no en horas

No hay tabla `tasks`. La unidad de trabajo de `RF-TSK-01` a `RF-TSK-05` es la etapa del
proyecto: el líder del área reparte sus etapas (`project_stages.assigned_to`), cada persona ve
en «Mis tareas» las etapas abiertas a su nombre, y la termina entregándola (`delivery_note` y,
opcional, un archivo de la carpeta del proyecto). La entrega no cierra la etapa: la cierra el
visto bueno (`RF-FLW-03`, §2.6), que arranca la siguiente; hasta entonces la etapa sigue en la
lista marcada como entregada. Se probó un desglose en tareas sueltas por proyecto y se quitó
antes de llegar a `dev`: duplicaba lo que la etapa ya dice y dejaba dos «cumplidos» que no se
hablaban.

`RF-TSK-06` y `RF-RPT-02` piden ver quién está más cargado. Se cuenta como etapas abiertas
(`pending`, `active`, `waiting_external`) de las que la persona es responsable, en proyectos que
no están concluidos, archivados ni borrados; una etapa entregada sin visto bueno todavía cuenta.
No hay horas estimadas ni cronómetro: la coordinación descartó registrar tiempo por persona
porque es una métrica que mide mal el trabajo de diseño y se presta a leerse en contra de quien
la captura. El tiempo trabajado de `RF-PRY-04` es el de cada etapa, de
`project_stages.started_at` a `ended_at`, que ya existían. Por eso no hay `time_entries`.

La carga de una persona es suya, la reparta el área que la reparta: si está en dos áreas, ambas
ven el mismo total. Las ausencias no se descuentan del conteo, se muestran al lado como días
fuera en la ventana consultada, leídos de `absence_availability` y nunca de `absences`
(`RF-TSK-07`); la sugerencia de a quién asignar es el integrante menos cargado sin ausencia en
la ventana. La bandeja del área son sus etapas abiertas sin responsable, ordenadas por la
prioridad y la fecha del proyecto, nunca por llegada (`RF-FLW-08`, `RF-TSK-05`).

Reparte quien tiene `task.write` y es líder del área de la etapa (la coordinación, todas), y
solo a integrantes de esa área; escribe el mismo `project_stages.assigned_to` que la ficha del
proyecto edita con `project.write`, que también exige que la persona sea del área. Ver las etapas
propias pide `task.read`, y con eso basta para entregarlas
(`PUT /api/tasks/stages/:stageId/delivery`): con `project.read` se verían además todos los proyectos
y sus finanzas, que no es lo que necesita quien hace la etapa (`RF-TSK-03`).

El visto bueno sigue el mismo criterio desde «Mis tareas»: el líder del área de la etapa (la
coordinación, cualquiera) ve las etapas entregadas que esperan su firma y las aprueba o las
devuelve con `task.write`, sin necesitar `project.write`. Es el mismo `approve` de §2.6; solo
cambia quién puede llamarlo por esa ruta.

`project_members` tampoco se creó: quién trabaja en un proyecto (`RF-TSK-04`) sale de los
responsables de sus etapas.

### 2.19 El calendario lee `events`; la etapa escribe el suyo

Todo lo que ocupa tiempo ya era una fila de `events`, y el calendario (`RF-CAL-02`, `RF-CAL-05`)
no agrega otra tabla para mostrarlo. Lo que faltaba era quién la llenara.

**La etapa en curso es un evento.** Un disparador sobre `project_stages` le crea el suyo al
activarse: del día en que arrancó a la fecha de entrega del proyecto (o un día, si no tiene),
de tipo `proyecto`, con el área de la etapa y su responsable como participantes, dentro de la
colección del proyecto (`projects.event_collection_id`, que se crea la primera vez). Reasignar
cambia el participante; terminar o cancelar cierra el evento en `ended_at`; mover la fecha del
proyecto mueve el fin de sus etapas abiertas. Es un disparador y no código de orquestación
porque las etapas se crean y avanzan por cinco caminos —convertir, agregar, avanzar, repetir
tras un rechazo, editar— y ninguno debe olvidarlo. El evento es derivado: el calendario no lo
deja mover, porque mueve la etapa solo de nombre.

Una etapa que ya terminó también tiene su evento, de su inicio a su fin: así se llenaron las
anteriores al calendario. El nombre que se muestra no es el que se guardó al crearlo: se
compone al leer, con la llave del proyecto y el título actual de la etapa, para que renombrarla
no deje una barra con el nombre viejo. Una etapa abierta de un proyecto concluido o archivado
no se muestra.

**La fecha de entrega del proyecto es una marca, no un evento** (`RF-CAL-02`, «entregas
próximas»). Sale de `projects.due_on` de los proyectos vivos al leer, con la misma visibilidad:
un proyecto es de quien lo creó y de las áreas y personas de sus etapas. No se guarda, así que
cambiar la fecha la mueve sin nada que sincronizar.

**Un evento sin participantes es global.** Los festivos y avisos que la coordinación da de alta
los ve todo el mundo; no se crea un área ficticia ni se enumeran todas. La API solo edita
eventos globales de tipo `festivo` o `general`, de modo que una etapa o una ausencia nunca se
tocan por esa ruta.

**Quién ve qué.** La coordinación ve todo. Cualquier otro con `calendar.read` ve los eventos
globales, los suyos y los de las áreas a las que pertenece y lo que cuelga de ellas en
`area_hierarchy`, incluidos los de sus compañeros. Las ausencias entran por
`absence_availability` y nunca por `absences` (`RF-AUS-12`). Por lo mismo, con solo `absence.read` las
ausencias ajenas salen sin motivo, documento ni tipo, y solo las autorizadas o gozadas; las
solicitudes ajenas las ve quien decide (`absence.approve`). El calendario dice quién falta,
no por qué.

**Las notas son post-its, y la personal es privada.** Una nota es un evento de tipo `nota`
pegado a un día. Quien la escribe decide quién la lee: solo él (su participante es él mismo),
un área a la que pertenece (participante el área) o, si es coordinación, todos (sin
participantes). La nota personal es la excepción a la regla de visibilidad: no la ve un
compañero de área ni la coordinación, solo su autor (`events.created_by`). Escribir notas pide
`calendar.read`, no `calendar.write`; cambiarla o moverla, ser su autor.

**La recurrencia se expande en SQL, en un subconjunto.** `calendar_occurrences(desde, hasta)`
genera las ocurrencias de la ventana con `generate_series` y aplica `event_exceptions`. Entiende
`FREQ=YEARLY` y `FREQ=WEEKLY;BYDAY=…`, con el fin en `recurrence_until` y no en `UNTIL`; la API
rechaza cualquier otra regla al guardar. Es lo que piden los festivos y los horarios, y evita
una dependencia de RFC 5545 completa. Una ocurrencia movida desde fuera de la ventana hacia
dentro no aparece, porque se busca por su inicio original.

**La ventana de cierre marca, no bloquea** (`RF-CAL-03`). `period_closures` guarda cada ventana
con una exclusión que impide que dos se traslapen. Un proyecto con costo cuyas fechas tocan una
ventana sale con `inClosure` en el tablero, en su ficha y en el calendario; nada se rechaza,
porque la coordinación decide qué se arrastra al siguiente periodo (`carried_over`).

### 2.20 Finanzas detecta lo que falta; el sistema no lo exige

El problema que repiten las entrevistas 005, 007 y 008 no es dónde guardar una factura, sino que
las áreas no la suben: de cinco facturas llegan tres y nadie lo nota hasta después. Un sistema que
rechace lo incompleto solo empuja ese trabajo de vuelta al correo. `finance-quotes-invoices` toma
el camino contrario: pide poco y le enseña a finanzas lo que falta.

**Casi todo es nulable.** Una factura con solo el monto ya cuenta (`RF-FIN-06` lista lo deseable,
no lo obligatorio); una cotización también. El folio fiscal (UUID del CFDI) es único entre las
facturas vivas, que es lo único que se exige porque evita contar dos veces la misma.

**El estado financiero de un proyecto es una consulta**, `GET /api/finance/projects`, ordenada por
cuántas facturas faltan. Cada proyecto trae sus banderas:

| Bandera | Cuándo |
| --- | --- |
| `missing_invoices` | Se declararon más facturas (`expected_invoice_count`) de las que hay |
| `costed_no_quote` | Con costo y sin ninguna cotización |
| `delivered_no_invoice` | Con costo, con alguna etapa entregada o el proyecto cerrado, y sin facturas |
| `invoice_not_in_oficio` | Una factura viva que no va en ningún oficio |
| `payment_no_folio` | Un pago sin folio de rastreo del sistema financiero (`RF-FIN-14`) |
| `correction_requested` | Algún registro con una solicitud de corrección sin atender |
| `no_finance_records` | Sin cotizaciones, facturas, oficios, pagos ni recibos |

**Los registros no tienen etapas** (migración `finance-without-stages`, 2026-11-23). Al principio
cotizaciones, facturas, oficios y recibos llevaban cada uno su estatus con fecha por paso
(emitida → en revisión → aprobada, subida → enviada → en pago → pagada, y así). Finanzas no lleva
esos trámites en el sistema: los lleva el sistema financiero de la universidad (`RF-MIG-04`). Lo
que sí necesita es decir «esto está mal, súbelo otra vez». Así que un registro se sube y ya. Si
está mal, quien tiene `finance.write` pide la corrección
(`POST /api/finance/{quotes|invoices|oficios|payments|receipts}/:id/correction {note}`). La nota
queda en el registro (`correction_note`, `correction_requested_at`, `correction_requested_by`), y
quien lo subió recibe un aviso con ella. Cualquier edición la borra. Las cotizaciones que estaban
rechazadas se borraron (lógico) al migrar, y los recibos cancelados quedaron borrados
(`receipts.deleted_at`). Las acciones de estatus siguen en el catálogo porque la bitácora las cita.

**Finanzas marca un proyecto como completo** (`PUT /api/finance/projects/:id/complete {complete}`,
`projects.finance_completed_at`). Completo sale de la lista de trabajo, del resumen periódico y no
levanta banderas; se ve con `GET /api/finance/projects?completed=true`. Sigue editable y se reabre
con `complete: false`. Es distinto de `no_finance`, que dice que el proyecto nunca tuvo finanzas.

**Un proyecto puede quedar fuera de finanzas** (`projects.no_finance`, migración
`project-no-finance`). Hay trabajo que no compra ni cobra nada —acomodar el mobiliario de un evento
de la UAQ—, y que aparezca cada vez como `no_finance_records` es ruido. Marcado, sale de la lista,
del resumen periódico y de los pendientes al cerrar, y no acepta cotizaciones ni facturas. Se
marca con `PATCH /api/projects/:id {noFinance}` (`project.write`); un proyecto con costo no puede
marcarse (CHECK), ni uno que ya tenga cotizaciones, facturas o un número de facturas declarado
(409), porque marcarlo escondería justo lo que finanzas debe ver.

**El oficio cobra a la entidad** (`RF-FIN-11`, migración `finance-oficios-payments-receipts`).
Pertenece a un proyecto y agrupa algunas de sus facturas; una factura va en un solo oficio
(`invoices.oficio_id`), y sus facturas cambian en cualquier momento. El monto se captura a mano,
porque lo que se cobra no siempre es lo facturado, y la API lo marca con `amountMismatch` cuando no
coincide con la suma de sus facturas. Borrarlo suelta sus facturas.

**El pago va en los dos sentidos** (`RF-FIN-14`, `RF-FIN-15`). `incoming` es la entidad pagando un
oficio; `outgoing`, la universidad pagando la factura de un proveedor. Los dos llevan el folio de
rastreo del sistema financiero y su comprobante, que suele llegar después (`PATCH`). El oficio y
la factura muestran `paidAmount` y `balance`; los pagos parciales y tardíos son lo normal.

**El recibo referenciado** (`RF-FIN-15`) es el otro esquema de cobro: la coordinación cobra a la
entidad. Se registra, se corrige y se borra como los demás; ya no pasa por validación, y el permiso
`finance.validate` se retiró.

**Cerrar nunca espera a finanzas** (`RF-FIN-08`). El cierre devuelve `financeGaps` y emite
`project_closed`; si hay algo más que `no_finance_records` —que solo, en un proyecto sin costo, es
lo normal— avisa a quien tenga `finance.read`. El proyecto sigue saliendo en la lista hasta que
se resuelva o finanzas lo marque completo. Bloquear el cierre habría dejado proyectos que nunca se
pueden cerrar, justo porque la carga no llega.

**Cada tres días, un resumen** (el trabajo `finance-gaps` de `src/scheduler.js`). El ciclo de
finanzas es de quince días a un mes, y resolver un pendiente toma tiempo: un aviso diario sería
ruido, uno semanal dejaría pasar media quincena. Cuenta los proyectos
no archivados con algún pendiente distinto de `no_finance_records` —que solo es lo normal en un
proyecto sin costo, y en uno con costo ya sale como `costed_no_quote`—. Quien tiene `finance.read`
recibe cuántos proyectos hay por bandera; cada líder de un área con etapa en esos proyectos
recibe sus claves, que es el «que el sistema avise a quien debe subir» de la entrevista 008. Un
aviso por persona y ventana de tres días: el trabajo corre a diario para ponerse al día si el
servidor estuvo abajo, y la llave —el primer día de la ventana— impide repetirlo. Las banderas son las
mismas de la lista: las dos leen `financeStanding` en `query.js`.

**Quién escribe qué.** Las áreas suben y corrigen cotizaciones y facturas con `project.write`, en
los proyectos en los que toman parte (§2.12);
finanzas, con `finance.write`, lleva oficios, pagos y recibos, pide correcciones, marca proyectos
completos y corrige el directorio de proveedores. Un área puede registrar un proveedor para no
detener una carga. Una cotización a la que apunta una factura no se borra. Finanzas no está en las
áreas del proyecto, así que `finance.write` le deja además agregar archivos dentro de la carpeta de
un proyecto (`RF-ARC-05`), sin renombrar ni borrar los ajenos.

**La bitácora va en la misma sentencia** (§5.6). Cada escritura de finanzas es un CTE que inserta
su renglón de `logs` junto con el cambio (`loggedChange` en `query.js`), sin pasar por el
despachador de eventos. Una acción que falte en el catálogo hace fallar la escritura completa.

**Los archivos de finanzas no se van con el semestre.** Un archivo al que apunta una cotización o
una factura (`finance_files`) vive `file_retention.finance_months` (60 por omisión) desde el
cierre del proyecto, o para siempre con `finance_keep_forever`. Es la decisión que el plan de
desarrollo dejaba pendiente para I9: la cotización y la evidencia de aprobación son justo lo que
finanzas necesita señalar después.

### 2.21 El formulario público reemplaza a Forms y escribe en el mismo Excel

`RF-MIG-01` pide que las respuestas queden en la base sin cerrar el Excel. Las áreas siguen en el
concentrador, pero ya no lo alimenta Microsoft Forms: lo alimenta el formato mismo, servido por la
aplicación.

**Un enlace, no una cuenta.** `form_links` busca por el hash de un token, igual que
`access_tokens` (§7.3). A diferencia de esos, este enlace se publica a propósito: el token también
se guarda cifrado (`token_enc`), y la lista lo vuelve a copiar.

Quien lo abre no tiene sesión: `GET /api/forms/:token` le da los campos y
`POST` crea una solicitud con `source = 'form'`. Como un enlace de Forms, no caduca: se revoca.
La solicitud queda a nombre de quien abrió el enlace (`created_by`). La carpeta y los archivos
necesitan autor, y el solicitante no tiene usuario (§2.11).

Se aceptan treinta respuestas por
dirección y hora, y el contador vive en memoria del proceso.

**Lo interno no se pregunta.** Un campo con `internal` lo llena el equipo, como la cotización o
la facturación. El formulario público no lo muestra y descarta lo que llegue para él. Por eso no puede ser
obligatorio (§2.16).
La captura del equipo lo sigue mostrando.

**Los archivos llegan después.** La respuesta devuelve el folio y una llave sellada (`seal`, una
hora) con la que el navegador sube cada archivo a la carpeta de la solicitud. El valor del campo
`document` es el id del archivo. Por eso un `document` obligatorio no se exige al responder: lo
exige la conversión, como con lo importado (§2.16).

**Opción de una lista.** El tipo `choice` lleva `choices` y `multiple` en el campo. Se guarda el
texto tal como lo escribe el formato aunque se responda en otra caja, y varias respuestas son un
arreglo. Al importar, una celda con varias se separa por `;`, que es como las escribe Forms.

**La fila vuelve al libro.** Un enlace puede nombrar un libro mapeado a una versión del mismo
formato. Entonces se responde con esa versión, para que las columnas coincidan.

Al terminar, `invertMapping()` corre el mapeo al revés. Solo las reglas `column` se invierten, así que
`concat`, `split` y `constant` quedan en blanco. La columna de identidad que ninguna regla llena
(el `Id` de Forms) recibe el folio. Antes de escribir se marca el hash de la fila en
`sheet_row_marks`, así una sincronización que corra en medio no la importa de regreso.

`requests.sheet_written_at` dice que ya está. Lo que Microsoft rechazó, o lo que el navegador dejó
sin terminar, lo escribe la tarea `form-write-back` cada cinco minutos. Escribir pide `Files.ReadWrite.All`: una cuenta que
solo consintió leer se reconecta una vez.

**Un texto aclara, no pregunta.** Una sección puede llevar bloques `{ kind: "text", title, text }`
entre sus campos: un encabezado opcional y una aclaración que el formulario, la captura y la vista
previa muestran en su lugar. No tienen clave ni valor, así que `fieldList()` los deja fuera y no
llegan al mapeo, al Excel ni al proyecto. Un formato con solo textos se rechaza: necesita al menos un
campo.

**Lo que queda abierto.** La carpeta de la solicitud no pasa al proyecto al convertir. Los
archivos siguen en la carpeta con el folio.

### 2.22 El vehículo se reserva; el calendario solo lo muestra

Coordinación comparte vehículos para entregar y recoger material. Ninguna entrevista los nombra;
el requisito que los cubre es `RF-CAL-04`: el calendario muestra la disponibilidad de los recursos
compartidos para evitar empalmes de reserva.

**Los vehículos son un catálogo** (`vehicles`), no una lista en código: coordinación los da de alta
y de baja con `vehicle.manage`. Uno dado de baja conserva sus reservas y no acepta nuevas.

**El empalme lo impide la base, no la API.** `vehicle_bookings` lleva un `EXCLUDE` sobre
`(vehicle_id, tstzrange(starts_at, ends_at))`, así que dos reservas del mismo vehículo no se
traslapan aunque lleguen a la vez; la API traduce el rechazo a un 409. Un rango es `[inicio, fin)`:
una reserva puede empezar justo cuando termina la anterior.

**Cada reserva tiene su evento**, de tipo `vehiculo` y global (sin participantes): la
disponibilidad es de todos. Lo crean y mantienen disparadores sobre `vehicle_bookings`, como el de
las etapas (§2.19), así que ningún camino de escritura lo olvida. El calendario lo muestra como su
propia capa (`kind: "vehicle"`) y arma el título con el nombre vigente del vehículo. El evento no se
edita por `/api/calendar/events`; se mueve por `/api/vehicles/bookings/:id`.

**Reserva quien tiene `vehicle.book`; la cambia quien la hizo o coordinación** (`RF-USR-06`). El
proyecto es opcional: hay entregas que no cuelgan de ninguno.

### 2.23 Fotografía: el folio existe antes que el cliente

El servicio de fotos de graduación (`RF-PRY-06`, primera sesión) vende fotos a estudiantes. La
prueba piloto falló en la captura en papel, que dejó correos mal escritos. También falló en
emparejar a cada quien con sus fotos ("Daniel" y "Juan"), en saber quién ya descargó y en el
espacio. El sistema es el mismo, con un modo Fotografía y un rol propio (`photo_manager`, con los
permisos `photo.read` y `photo.manage`).

#### El grupo nace con sus folios

Crear "Bachiller grupo 7 2026-1" con tamaño 30 genera 30 `photo_folios`, numerados `B7-001` en
adelante. Cada folio tiene un código de 8 caracteres. Las hojas se imprimen antes de que nadie se
registre. Llevan el folio, el código y un QR con la liga al portal. Crecer el grupo agrega folios al
final.

El grupo no es un proyecto. Su sesión aparece en el calendario como evento global de tipo
`fotografia`, y la mantienen disparadores como los de los vehículos (§2.22).

#### El código es la credencial

No hay cuenta de cliente: quien tiene la hoja ve su folio. El código usa base32 de Crockford, sin
I, L, O ni U, para teclearlo sin ambigüedad. La entrada se normaliza: mayúsculas, sin espacios ni
guiones, la O se lee como 0, y la I y la L como 1.

Son 40 bits. Bastan contra adivinar porque el
portal corta a una dirección que manda 20 códigos inválidos en una hora. De cada código se guarda el
hash para buscar y el texto cifrado (`MS_TOKEN_KEY`) para reimprimir la hoja, como en `form_links`
(§2.21). Solo `photo.manage` lee los códigos.

#### El catálogo de precios es dato

`photo_packages` guarda las fotos digitales, las impresas, el precio y el precio de preventa. Se
edita sin desplegar y se retira con `is_active`, nunca se borra. Cada grupo ofrece un subconjunto.

Antes del `presale_until` del grupo aplica el precio de preventa. El cobro copia el nombre, las
cantidades y el monto al folio, así que un cambio de precio no reescribe una venta. El pago ocurre en
cajas, y la mesa captura a mano el folio de cajas (`RF-MIG-04`). El sistema no cobra.

#### Los bytes van a otro bucket

Las fotos viven en `MINIO_PHOTOS_BUCKET`, con una cuota dura (`MINIO_PHOTOS_QUOTA`), aparte del
bucket de documentos. Así una temporada de sesiones no llena el espacio de los archivos de
coordinación, y el barrido de `RF-ARC-01` nunca toca una foto. Una muestra (`proof`) se guarda con
una vista previa pequeña con marca de agua, la única versión de ella que el cliente recibe. La foto
editada (`final`) se descarga completa, y cada descarga queda en `photo_downloads`.

#### Cuánto viven las fotos es configurable

`photo_retention` es una fila con 30 días por omisión. Cada grupo nuevo la copia en `download_days`,
y ese valor se cambia por grupo. Al marcar un folio como listo, `expires_at` es la hora actual más
`download_days`. Cambiar los días del grupo mueve ese plazo en los folios listos. El trabajo
`photo-expiry` borra las fotos vencidas, y sus bytes cuando ninguna otra foto los comparte.

#### El recorrido del folio

1. `generated`: el folio existe con su hoja.
2. `registered`: el cliente o la mesa capturan sus datos.
3. `paid`: la mesa registra el pago de cajas.
4. `proofs`: hay muestras para elegir.
5. `selected`: el cliente elige hasta las fotos de su paquete y envía su elección.
6. `ready`: se abre la descarga.
7. `printed` y `delivered`: las fotos impresas, si el paquete las trae.

El portal deja de editar datos una vez pagado el folio. Desde ahí corrige la mesa. En la mesa,
escanear la hoja abre su folio. Así se elige a quién van las fotos sin leer nombres.

### 2.24 Notas privadas sobre el personal: solo las lee quien las escribe

Coordinación pidió una libreta para llevar notas sobre su gente que nadie más vea. Es un
requisito nuevo, posterior a las entrevistas, todavía sin número `RF-USR` asignado en
`docs/Requerimientos funcionales.docx`.

- **Quién escribe.** Cualquiera que pueda abrir «Empleados», es decir, con `user.role`. No hay
  permiso nuevo.
- **Quién lee.** Solo el autor. Cada consulta de `staff_notes` filtra por `author_id` en el SQL,
  así que ni otra persona de coordinación las ve. La nota de otro autor responde 404, igual que una
  que no existe.
- **Qué no sale de ahí.** La bitácora (`RF-USR-07`) registra que alguien escribió, cambió o borró
  una nota sobre quién, nunca el texto. Las notas no entran a búsquedas, exportaciones,
  notificaciones ni al socket.
- **Borrar es borrar.** La fila se elimina. Si se elimina la cuenta del autor o de la persona, sus
  notas se van con ella (`ON DELETE CASCADE`).

Queda por confirmar con la oficina jurídica o de transparencia de la universidad qué se puede
escribir ahí y cuánto tiempo se guarda.

## 3. Trazabilidad

La columna **Estado** dice si la tabla citada existe hoy: ✔ implementado, ◑ parcial,
✗ la tabla aún no está creada.

| RF                              | Cubierto por                                                                                                        | Estado |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------ |
| RF-SOL-01                       | `schemas`, `schema_versions.fields` por secciones, clonado, vocabulario de claves (§2.2, §2.3, §2.13b)        | ✔ |
| RF-SOL-02                       | El flujo de la solicitud: cae en la bandeja de cada área de su primera fase; `requests.area_id` para lo repartido a mano (§2.5) | ◑ falta que el formato sugiera una plantilla |
| RF-SOL-03                       | `requests.folio`, de la secuencia`requests_folio_seq` (§2.8); API en `/api/requests`                           | ✔ |
| RF-SOL-04, RF-SOL-05            | Columnas promovidas de`requests` + `idx_requests_inbox` (§2.3); `GET /api/requests` con sus filtros            | ✔ |
| RF-SOL-06                       | `requests.data`, `requests.folder_id`, y`source_data` con el renglón crudo del libro (§2.13)                  | ✔ |
| RF-SOL-07                       | `requests.requester` /`projects.requester` como cadena, con autocompletado en `/api/requesters`; el contacto es un campo del formato (§2.11) | ✔ |
| RF-SOL-08                       | `requests.source`                                                                                                 | ✔ |
| RF-PRY-01                       | `requests.project_id` (§2.8)                                                                                      | ✔ |
| RF-PRY-02                       | `projects` + `project_stages`; API en`/api/projects` (§2.12). Las áreas participantes se derivan de las etapas | ◑ falta`project_members` para los integrantes |
| RF-PRY-03                       | `project_stages` + `approvals` + `logs`                                                                       | ✔ |
| RF-PRY-04                       | `project_stages.started_at`/`ended_at`: el tiempo por etapa, sin registro por persona (§2.18)                    | ✔ |
| RF-PRY-05                       | `notes.kind`                                                                                                      | ✗ |
| RF-PRY-06                       | `workflows` + `workflow_versions`, copiadas a la solicitud y movidas al proyecto (§2.1, §2.5, §2.17). El servicio de fotografía, en `photo_*` (§2.23) | ✔ |
| RF-PRY-07                       | `projects.has_cost`                                                                                               | ✔ |
| RF-PRY-08                       | `projects.carried_over`; `period_id` espera a`periods` (CAL/FIN)                                            | ◑ |
| RF-PRY-09                       | `project_materials.origin`                                                                                        | ✗ |
| RF-FLW-01, RF-FLW-02            | `flow_phases` + `flow_stages`, de plantilla, de solicitud o de proyecto (§2.1, §2.17)                     | ◑ plantillas y flujo de la solicitud en el diseñador; el de un proyecto en curso se edita etapa por etapa |
| RF-FLW-03                       | `approvals`; el rechazo abre`attempt + 1` (§2.6, §2.12)                                                      | ✔ |
| RF-FLW-04                       | `advanceStage()`: aprobar la última etapa abierta de una fase abre la siguiente (§2.12) + `notifications` (`stage_activated`) | ✔ |
| RF-FLW-05                       | Descartado como firma: el visto bueno es interno y la conformidad del solicitante se captura como evidencia (§2.11) | ✗ por decisión |
| RF-FLW-06                       | `project_field_values` (§2.4) + `flow_stages.input_keys`/`output_keys`, exigidas al firmar (§2.14)            | ✔ |
| RF-FLW-07                       | `project_stages.status = 'waiting_external'` + `blocked_reason` (CHECK)                                        | ✔ |
| RF-FLW-08                       | `projects.priority`, `requests.priority`; sin orden por fecha de llegada                                        | ✔ |
| RF-FLW-09                       | Etapas en paralelo dentro de una fase; sin etapa actual: el conjunto de `project_stages` activas (§2.1) | ✔ |
| RF-TSK-01 … RF-TSK-05          | `project_stages.assigned_to` + la entrega de la etapa; sin tabla `tasks`; API en `/api/tasks` (§2.18)          | ✔ |
| RF-TSK-06, RF-TSK-07            | Consulta sobre `project_stages`, `area_members` y `absence_availability`; sin tabla nueva (§2.18)    | ✔ |
| RF-EST-01                       | `projects.status_id` → `statuses`                                                                              | ✔ |
| RF-EST-02                       | `statuses.area_id`; el catálogo global viene sembrado, los de área los pone coordinación por`/api/statuses`   | ✔ |
| RF-EST-03, RF-EST-04, RF-EST-09 | `status_since`; sin `alert_rules`                                                                               | ◑ `status_since` sí; `alert_rules` descartado por ahora (2026-10-21) |
| RF-EST-05                       | Sin tabla: el cierre rechaza etapas abiertas y devuelve `financeGaps` (§2.20); falta la evidencia      | ◑ |
| RF-EST-06                       | `notifications`: eventos de etapa (`HANDLERS` en `notifications.js`) y trabajos programados (`src/scheduler.js`) | ✔ |
| RF-EST-10                       | `notifications`                                                                                                   | ✗ espera las rutas de AUS |
| RF-EST-07, RF-EST-08            | Consulta sobre`projects` + `status_since` + `idx_projects_open`                                              | ✔ |
| RF-MIG-01, RF-MIG-02            | `microsoft_accounts` + `sheets` (§2.9, §2.10) + `requests.data`/`source_hash` (§2.13) + `sheets.column_map` y `sheet_imports` (§2.16) | ✔ |
| RF-MIG-01 (formulario)          | `form_links`, `requests.form_link_id`/`sheet_written_at`, `invertMapping()` y `sheet_row_marks` (§2.21)          | ✔ |
| RF-FIN-01 … RF-FIN-04          | `quotes`, sin decisión: finanzas pide corrección; `GET /api/finance/quotes` (§2.20)                          | ✔ |
| RF-FIN-05, RF-FIN-06, RF-FIN-09 | `invoices` por proyecto; solo el monto es obligatorio; `GET /api/finance/invoices` (§2.20)                     | ✔ |
| RF-FIN-07, RF-FIN-08            | `projects.expected_invoice_count` + `GET /api/finance/projects` con sus banderas; `projects.finance_completed_at` aparta los completos; el cierre avisa, no bloquea (§2.20) | ✔ |
| RF-FIN-10                       | Sin estatus por decisión: las facturas se suben y se corrigen (§2.20)                                           | ✗ por decisión |
| RF-FIN-11                       | `oficios` agrupando facturas del proyecto (§2.20)                                                              | ✔ |
| RF-FIN-12, RF-FIN-13            | Sin pasos ni «sin respuesta» por decisión (§2.20)                                                              | ✗ por decisión |
| RF-FIN-14                       | `payments.tracking_folio` y `GET /api/finance/payments?missingFolio=true`                                       | ✔ |
| RF-FIN-15                       | `payments.direction` y `receipts` (§2.20)                                                                      | ✔ |
| RF-FIN-16                       | Sin validación del recibo por decisión (§2.20)                                                                 | ✗ por decisión |
| RF-FIN-17                       | `invoices.quote_id`, `receipts.quote_id` y las facturas de cada oficio                                          | ✔ |
| RF-FIN-18                       | `providers`; el historial es consulta sobre cotizaciones, facturas y pagos                                      | ◑ falta la consulta de historial |
| RF-USR-08                       | `finance.read` (cruzado, solo lectura) + `finance.write` para el trámite (§2.15, §2.20)                       | ✔ |
| RF-MIG-04                       | `project_field_values` con la clave del folio externo (`folio_sin`)                                             | ✔ |
| RF-CAL-02                       | `events` + `event_participants`; la etapa escribe el suyo por disparador (§2.19)                              | ✔ |
| RF-CAL-03                       | `period_closures` + `projects.has_cost`; marca, no bloquea (§2.19)                                            | ✔ |
| RF-CAL-04                       | `vehicles` + `vehicle_bookings` sin empalmes, con su evento en el calendario (§2.22); falta mobiliario y material (INV) | ◑ |
| RF-CAL-05                       | `absence_availability` como capa del calendario; falta el conmutador con el módulo de ausencias (I11)         | ◑ |
| RF-USR-01, RF-USR-02            | `users`, `areas`, `area_members`, `roles`                                                                   | ✔ |
| RF-USR-03, RF-USR-04            | `area_members` + `area_hierarchy` (§5.5): el área propia y, recorriendo el árbol, todo lo que cuelga de ella | ✔ |
| RF-USR-05, RF-USR-10            | `permissions` + `role_permissions` (§5.2)                                                                      | ✔ |
| Notas privadas (RF-USR sin número) | `staff_notes`, leídas solo por su autor (§2.24)                                                               | ✔ |
| RF-USR-07                       | `logs` con `target_table`/`target_id` (§5.3)                                                                 | ✔ |
| RF-USR-09                       | `areas` + `area_hierarchy` (§5.5): un área y una coordinación son la misma tabla; `Coordinación` es la raíz sembrada y `DEFAULT_AREA` el padre por omisión | ✔ |

`RF-TSK-07` y `RF-CAL-06` cruzan con ausencias: la ocupación del área debe descontar las
ausencias autorizadas. Se resuelven leyendo `events` (público) y **nunca** `absences`
(restringido) — la misma frontera que obliga a que la notificación de `RF-EST-10` lleve
fechas y duración pero nunca el motivo.

## 4. Puntos de enganche de los módulos restantes

Lo que la columna vertebral deja preparado, para no rediseñarla al llegar a ellos. Desde
`projects-spine`, los enganches marcados existen de verdad y no son promesas:

- **FIN** — el ciclo completo existe (§2.20), con la bitácora en la misma sentencia. Falta el
  calendario de cobro y el historial del proveedor, que son consultas; `projects.requester` es el
  destinatario del cobro y `project_field_values` lleva el número de orden que `RF-IMP-08` pasa
  a facturación imprenta.
- **INV** — independiente del proyecto salvo por préstamos ligados a uno. Faltan
  `inventory_items`, `inventory_loans`, `inventory_movements`, y para `RF-INV-07` las
  licencias compartidas con su bitácora de sesiones.
- **IMP** — `print_orders` cuelga de `projects`; los pantones por facultad son un catálogo
  indexado por nombre que resuelve contra `projects.requester` (`RF-IMP-06`).
- **EXT** — `access_tokens` ya da compartición temporal de solo lectura (`RF-ARC-03`,
  `RF-EXT-03`), y por §2.11 eso es todo lo que `RF-EXT-01` necesita: el externo recibe un
  enlace con vigencia, no una cuenta ni una pantalla.
- **RPT** — sin tablas: son consultas. `RF-RPT-02` (carga por persona) sale de
  `project_stages.assigned_to` (§2.18); `RF-RPT-03` de `status_since`.

## 5. Huecos en el modelo ya implementado

Independientes de la columna vertebral, y encontrados al contrastar el esquema vigente con
los requerimientos. **Los primeros cuatro se cerraron en `I0-dbFixes`**, una migración por hueco para
que el rollback fuera granular:

El diagnóstico se conserva abajo porque explica por qué el esquema quedó como quedó.

### 5.1 Los días de ausencia no tenían dimensión de tipo — cerrado

`contract_types.annual_offdays` era un entero y `days_off` una fila por usuario y año.
Eso no alcanzaba para:

- `RF-AUS-03` — catálogo de **tipos** de ausencia configurable desde la aplicación (nombre,
  unidad de conteo, tope, vigencia, si descuenta días). No existe `absence_types`, así que
  `RF-AUS-09` (días institucionales que no descuentan) no se puede ni expresar.
- `RF-AUS-04` — los topes pertenecen a (esquema de contratación × tipo × **vigencia**), y
  cambiarlos **no debe reescribir el histórico ya consumido**. Un entero mutable sobre
  `contract_types` hace exactamente lo que el requerimiento prohíbe.
- `RF-AUS-05` — las excepciones individuales (días por antigüedad en el esquema
  sindicalizado) solo se pueden sobrescribir para la bolsa global, no por tipo.
- `RF-AUS-14` — el permiso necesita estatus propio (solicitado, autorizado, rechazado,
  cancelado, gozado) con fecha y usuario en cada cambio. `absences` solo tiene
  `approved_by`/`approved_at`: rechazado y cancelado son irrepresentables, y `RF-AUS-06`
  pide reponer los días al cancelar.

**Cómo se cerró.** `absence_types` es el catálogo configurable de `RF-AUS-03`, con
`consumes_balance` para los días institucionales de `RF-AUS-09`.
`contract_type_entitlements` mueve el tope a (esquema × tipo × vigencia): cambiarlo cierra
la fila vigente con `valid_to` e inserta otra, nunca hace `UPDATE amount`, que es lo que
`RF-AUS-04` prohíbe. Una restricción `EXCLUDE` impide que dos vigencias se traslapen y
vuelvan ambiguo el tope de una fecha. `leave_balances` reemplaza a `days_off` con
dimensión de tipo, y su `granted` es la excepción individual de `RF-AUS-05`. `absences`
gana `absence_type_id` y `status`, y `absence_status_history` guarda usuario y fecha de
cada cambio (`RF-AUS-14`).

La pregunta del ciclo — año calendario o aniversario de contratación, que para el esquema
sindicalizado no coinciden — dejó de ser de modelo: `leave_balances` guarda
`cycle_start`/`cycle_end` como fechas, así que cualquiera de los dos se siembra sin otra
migración. **Sigue pendiente decidirlo con control de personal**, pero ya no bloquea el
esquema.

Consecuencia de mantener `absences.event_id` como PK: como el permiso crea su evento desde
que se solicita, `events` por sí solo sobre-reporta ausencias. La vista
`absence_availability` filtra por `status IN ('approved','taken')` y expone fechas, persona
y área sin `reason` ni `document_file_id`. **Es lo que deben leer `RF-TSK-06`, `RF-TSK-07`,
`RF-CAL-05` y `RF-CAL-06`**, y de donde sale la notificación de `RF-EST-10` con fechas y
duración pero sin motivo.

### 5.2 No había dónde guardar un permiso — cerrado

`users.role_id → roles.name` era todo el modelo. `RF-USR-05` (lectura y edición
independientes, asignables por rol) y `RF-USR-10` (ver el motivo de una ausencia es un
permiso distinto de ver la disponibilidad) vivían solo en código.

**Cómo se cerró.** `permissions` y `role_permissions`, con el catálogo sembrado en la
migración porque los códigos son el requerimiento hecho dato. `project.read` y
`project.write` son dos filas y no dos niveles de una: un `level` ordenado no podría
expresar `finance.read` de `RF-USR-08`, que es lectura transversal sin escritura en ningún
lado. `availability.read` y `absence.read_detail` separados son literalmente `RF-USR-10`, y
que existan como dos filas es lo que impide colapsarlos al implementar.

**El rol se queda global — decidido, no pendiente.** Durante un tiempo esta sección dejó
abierto mover `role_id` a `area_members`, para que alguien pudiera tener un rol distinto en
cada área. Se descartó. El rol dice **qué puede hacer** una persona y el área dice **sobre
qué registros**, y son dos preguntas separadas:

- `RF-USR-05` —qué puede hacer— la contesta `role_permissions`, y no cambia de un área a
  otra: quien puede editar proyectos, puede editar proyectos. En la API los códigos siguen
  los **bloques** de cada router, no sus endpoints: un `recurso.read` para el bloque de
  lecturas y un código de escritura para el de escrituras, montados una vez cada uno; un
  tercer código solo donde un `RF-*` obliga a que una parte del router conteste distinto
  (`absence.read_detail`, `RF-AUS-13`). `/api/areas` es el primero en aplicarlo
  (`area.manage` sobre sus escrituras).
- `RF-USR-03` y `RF-USR-04` —sobre qué registros— las contesta `area_members`, cruzada con
  `area_hierarchy` cuando hay que bajar por el organigrama (§5.5). Así se acotan `project.write`
  (§2.12) y `area.manage`, que alcanza las áreas que la persona lidera y las que dependen de ellas.
  Quién lidera un área se decide desde arriba, nunca por su propio líder, y borrar o mover áreas es
  de la coordinación. Borrar un área sin uso pero con historia la retira (`areas.is_active`): deja las
  listas y el organigrama, un disparador le niega todo lo nuevo y se puede reactivar. Ahí sí sigue siendo
  cierto que alguien encabeza un área y es integrante de otra: eso vive en
  `area_members.is_area_leader`, que es donde `schema-proofing` lo puso.

La consecuencia a tener presente: un rol por área sería la única forma de expresar a alguien
que puede *editar* en un área y solo *leer* en otra. Hoy eso no se puede decir, y si algún
día hiciera falta, la forma es la que esta sección describía —`role_id` en `area_members`—
con el costo de tocar cada punto donde se autoriza. No es una omisión: es el caso que se
decidió no soportar.

### 5.3 `logs` registraba quién hizo qué, pero no sobre qué — cerrado

`RF-USR-07` pide bitácora sobre proyecto, estatus, archivo y factura. `logs(user_id, action_id, created_at)` no tenía referencia al objeto, así que "quién borró esta factura"
no tenía respuesta.

**Cómo se cerró.** `target_table` y `target_id`, más `before_data`/`after_data`. No hay FK
posible porque el objetivo es una tabla distinta en cada fila; lo que sí se exige es que las
dos mitades viajen juntas, con el mismo patrón `num_nonnulls(...) IN (0, 2)` de
`event_participants` y `access_tokens` — cero es legítimo (`user_login` no tiene objeto),
uno siempre es un error. Con esto §2.7 ya es implementable.

### 5.4 Los catálogos estaban vacíos — cerrado

El esquema era correcto y la base era inservible. Siete migraciones levantaron 26 tablas y
sembraron dos catálogos: `permissions` y la única fila de `absence_types` que necesitaba su
propio backfill. Todo lo demás a lo que apunta una llave foránea `NOT NULL` quedó vacío, y
eso no es un detalle cosmético: en una base recién migrada cierra los caminos de escritura.

- `users.role_id` y `users.contract_type_id` son `NOT NULL` y `roles` y `contract_types` no
  tenían filas: no se podía insertar un usuario, y sin usuario no hay sesión, ni autor, ni
  integrante de área, ni ausencia.
- `logs.action_id` es `NOT NULL` contra `actions`, vacía: `RF-USR-07` pide bitácora y no se
  podía escribir un solo renglón.
- `events.event_type_id` es `NOT NULL` contra `event_types`, vacía: la mitad de calendario
  quedaba igual de cerrada.
- `role_permissions` vacía. §5.2 dejó las asignaciones a coordinación por `RF-USR-05`, y ese
  criterio sigue siendo el correcto, pero suponía que alguien podía entrar a configurarlas.
  Nadie podía: el rol que configuraría tampoco tenía permisos.

**Cómo se cerró.** `catalog-bootstrap` siembra solo lo que un requerimiento nombra: los
cuatro roles de `RF-USR-02` más `finance` de `RF-USR-08`, los cuatro esquemas de
contratación de `RF-AUS-02`, las siete áreas de `RF-USR-01`, los cuatro `event_types`, el
tipo `dia_institucional` de `RF-AUS-09` y un catálogo de `actions`. Añade índices únicos en
`areas.name` y `contract_types.name` — no existían, así que dos "Imprenta" eran posibles,
por captura repetida o por el alta en caliente que exige `RF-USR-09` — y con ellos cada
`INSERT` es idempotente vía `ON CONFLICT`.

Dos asignaciones de permisos se siembran porque son definiciones, no configuración: `admin`
recibe todos, porque es el rol desde el que se configuran los demás y dejarlo vacío es el
bloqueo descrito arriba; `finance` recibe `finance.read` y nada más, porque esa asignación
*es* el rol según `RF-USR-08`. `worker` y `area_lead` quedan vacíos a propósito: ahí sí es
política de coordinación.

El catálogo de `actions` es genérico a propósito — `record_created`, `record_updated`,
`record_deleted`, `status_changed`, más un verbo con nombre donde el verbo dice algo que las
columnas no. `target_table` ya dice sobre qué tabla, y `before_data`/`after_data` ya dicen si
fue alta, cambio o baja, así que un juego de verbos por tabla los repetiría y crecería con
cada tabla nueva: la bitácora acabaría siendo una segunda copia peor del esquema.
`status_changed` es la excepción con nombre porque §2.7 pone ahí el historial de estatus, y
como código propio se consulta por índice en vez de comparando dos `jsonb`. No hay
`absence_approved`, pese al ejemplo en el comentario de `actions.code`: el estatus de un
permiso va a `absence_status_history` por `RF-AUS-13`, y mandarlo a `logs` obligaría a que
toda consulta sobre la bitácora recordara excluir `target_table = 'absences'` o lo filtraría.

**Lo que sigue pendiente:** `contract_type_entitlements` sigue vacía. Los topes por esquema
son las cifras del contrato colectivo y no están en ningún documento del repositorio.
Inventar un número plausible sería peor que dejarlo vacío: por `RF-AUS-04` cada fila afirma
qué tope estuvo vigente en un periodo, y una equivocada explicaría en silencio días ya
consumidos contra un tope que nunca existió. Es dato operativo que carga control de
personal, no una migración.

### 5.5 La organización era una lista, no una estructura — cerrado

`areas` era un catálogo plano: siete filas sin relación entre ellas. Dos requerimientos
necesitan que esa relación sea dato:

- `RF-USR-09` — dar de alta nuevas áreas **y coordinaciones** sin desarrollo, "dado que la
  estructura organizacional crece". Una coordinación no es otro tipo de registro: es un
  área con áreas debajo. Sin dónde decir cuál cuelga de cuál, dar de alta un área y dar de
  alta una coordinación son la misma operación y la diferencia vive solo en quien la
  recuerda.
- `RF-USR-04` — los responsables de área y la coordinación consultan el trabajo de "todos
  los usuarios a su cargo". Eso es un **subárbol** de áreas, no un área, y la consulta
  simplemente no se podía escribir.

**Cómo se cerró.** `area_hierarchy`, una fila por área que *tiene* padre. Sin fila = raíz,
así que la tabla guarda solo las excepciones: la mayoría de las áreas no cuelgan de nadie, y
una columna `parent_area_id` sobre `areas` habría sido siete NULL y el mismo join.

**La llave primaria es `child_area_id` sola**, y ahí está toda la decisión. La forma obvia
—y el primer borrador de la migración— era `PRIMARY KEY (parent_area_id, child_area_id)`,
que permite que un área tenga varios padres. Eso deja de ser un árbol, y el organigrama que
`RF-USR-09` implica se queda sin forma de dibujarse: el subárbol de un área con dos padres o
se dibuja dos veces —la misma gente en dos lugares, sin nada que indique que son un solo
equipo— o se dibuja una vez y la gráfica miente sobre una de las dos líneas de autoridad.
Con el hijo como llave, el segundo padre lo rechaza la base y no tiene que elegirlo el
frontend.

**Rechazado: una columna `level`** para colocar el nodo en el diagrama. La profundidad no es
un hecho del área, es consecuencia de dónde cuelga hoy, y mover un subárbol obligaría a
reescribir `level` en todos sus descendientes —una operación que nadie va a recordar hacer,
y que deja una gráfica que se dibuja con seguridad a la profundidad equivocada. Se calcula
con un CTE recursivo al leer.

**Los ciclos de más de un salto no son restricción de tabla.** `CHECK (parent <> child)`
cubre el salto directo; A bajo B bajo A necesitaría un trigger o una cerradura transitiva
materializada, y ambos le cobran a cada escritura por algo que solo produce un UPDATE a
mano. En su lugar: `Areas.setParent()` rechaza como padre a un descendiente del hijo, y la
consulta de lectura lleva la cláusula `CYCLE` del CTE recursivo (Postgres 14+), de modo que
un ciclo escrito por `psql` trunca una rama en vez de colgar la petición. Es cinturón de
seguridad, no la guarda: quien agregue una segunda ruta de escritura a esa tabla debe la
misma verificación.

`ON DELETE CASCADE` de los dos lados: borrar un área elimina el enlace con su padre y los
enlaces con sus hijos, que quedan como raíces —siguen siendo dibujables. La alternativa,
`RESTRICT` del lado del padre, se niega a borrar una coordinación hasta que cada área abajo
se haya movido a mano, que es justamente el estado del que intenta salir quien reorganiza.

El rol sigue siendo global, y eso está decidido y no pendiente: `area_members` y
`area_hierarchy` contestan sobre qué registros ve cada quien, `role_permissions` contesta qué
puede hacer. Ver §5.2.

**El árbol tiene raíz.** `catalog-bootstrap` §4 leyó "Coordinación" y "Secretaría
Particular" como la misma oficina y la sembró como una de las siete áreas, sin nada arriba.
`coordinacion-root` revisa eso en un solo punto: la coordinación es el nivel que consulta el
trabajo de "todos los usuarios a su cargo" (`RF-USR-04`), y en la jerarquía eso es el
subárbol *bajo* ella, así que tiene que ser un nodo encima de las áreas y no junto a ellas.
La migración renombra la fila sembrada a `Coordinación` —no la duplica— y cuelga de ella
toda área que era raíz. De ahí en adelante la regla no vive en el esquema: `DEFAULT_AREA` en
`.env` nombra el área bajo la que cae un área creada sin `parentAreaId` (un `null` explícito
pide una raíz) y el área en la que `admin:create` pone a un administrador sin `--area`.
Si la variable no está o no coincide con ninguna área no hay predeterminado y la nueva área
es raíz, sin aviso: decisión, no descuido.

### 5.6 La bitácora existía pero nadie escribía en ella — cerrado

`logs` y `actions` estaban desde el esquema inicial, §5.3 les agregó el objeto
(`target_table`, `target_id`, `before_data`, `after_data`) y `catalog-bootstrap` sembró los
trece códigos de acción. No faltaba nada del modelo: faltaba que algo escribiera. `RF-USR-07`
—bitácora de quién creó, modificó o eliminó cada registro relevante— seguía sin cumplirse con
las cuatro tablas listas.

**Cómo se cerró.** Sin migración: es código. La orquestación anuncia lo que hizo por
`src/utils/events.js` y `access/orchestration/audit.js` lo convierte en una fila. Cuatro
decisiones que conviene no reabrir:

- **El actor no es un argumento.** Viaja en un `AsyncLocalStorage` que siembra
  `middlewares/context.js` por petición. Las alternativas eran pasar el usuario por unas
  treinta firmas de orquestación —una preocupación de bitácora en medio de los argumentos del
  dominio, que además crece cada vez que se quiera acarrear algo más— o emitir desde las
  rutas, que no conocen la fila anterior y tendrían que releerla. Fuera de una petición no hay
  contexto y el actor es nulo: un cambio hecho por `scripts/createAdmin.js` está genuinamente
  sin atribuir, y `logs.user_id` es nullable justamente para poder decirlo.
- **Es un despachador y no una llamada directa.** Ya se sabe quién se suscribe después:
  `RF-EST-03` y `RF-EST-06` necesitan avisar cuando un proyecto lleva demasiado en un estatus,
  y `RF-FLW-04` cuando un visto bueno habilita la siguiente etapa. Disparan sobre los mismos
  eventos.
- **Un suscriptor que falla no tumba la petición.** Se reporta con el evento completo a
  stderr y se sigue. El costo, dicho para que no se descubra: una escritura puede tener éxito
  y su fila de bitácora no, y nada las reconcilia. Es aceptable para usuarios, áreas y roles.
  **No** es evidentemente aceptable para FIN, cuyos registros necesitan integridad de
  auditoría; ahí la forma que no puede perder una fila es un CTE que escriba `logs` en la
  misma sentencia que el cambio, como `createUser()` ya escribe `area_members`.
- **La redacción es un patrón, no una lista.** `before_data` y `after_data` son filas enteras
  y una fila de `users` lleva `password_hash`. Se borra cualquier columna que empate
  `/password|secret|token|hash|salt/i`, de modo que una tabla nueva con un secreto queda
  redactada por omisión y hay que sacarla a mano de la regla, que es la dirección segura.

**Lo que se audita hoy** es lo que existe: `users`, `areas`, `area_members`, `roles`,
`permissions` y los otorgamientos de permiso, más el acceso (`user_login`,
`user_login_failed`). `status_changed` está sembrado y sin usar porque nada tiene estatus
todavía; entra con `RF-EST-01` en I3, y §2.7 es donde vive ese diseño. Los verbos de archivo
entran con ARC.

**El área de cada acción, y de dónde sale.** `logs.area_id` guarda el área a la que
pertenecía el actor cuando hizo el cambio (`1788899167759_log-area.sql`). Es lo que hace
contestable `RF-USR-04` —un responsable consulta el trabajo de todos a su cargo— sin nombrar
a cada persona una por una, y `RF-USR-03` toma el área como unidad, así que el área es lo que
la bitácora debe indexar.

Dos alternativas descartadas, porque las dos parecen más baratas y son peores:

- **Derivarla al leer**, cruzando `logs` con `area_members`. Contesta dónde está la persona
  **ahora**. Mover a alguien de Imprenta a Diseño convertiría retroactivamente en Diseño todo
  lo que hizo en su vida. La bitácora existe para decir qué era cierto **entonces**: por eso
  se desnormaliza, igual que `before_data` copia la fila en vez de apuntarla.
- **Tomarla del JWT.** Es gratis y está a la mano —el token ya podría cargarla— pero vive
  siete días y nada relee la base sobre un token verificado, así que quien cambie de área
  seguiría estampando la anterior durante el resto de la semana. Una bitácora
  confiadamente equivocada sobre el pasado es peor que una callada.

Lo que se hace en su lugar: `query.insertLog()` resuelve el área con una subconsulta **dentro
del mismo INSERT**. No cuesta un viaje extra —la fila se está insertando de todos modos— y
siempre lee el valor vigente. El token **sí** carga `areaId`, pero solo para que una pantalla
sepa de qué área es quien la abrió sin gastar una petición; es una foto, como `role`, y no es
lo que sella la bitácora.

Cuál área, dado que `area_members` es muchos a muchos: `users.primary_area_id`, la única
respuesta de un solo valor que tiene el esquema. Quien pertenece a dos áreas y actúa sobre la
segunda queda atribuido a la primera. Es una imprecisión conocida y es el límite honesto de
atribuir la acción al área de la *persona* en vez de a la del *registro afectado* —que es la
mejor pregunta y no tiene respuesta genérica, porque el registro afectado es una tabla
distinta en cada fila.

**Lo que sigue pendiente:** no hay ruta para *leer* la bitácora. `audit.forTarget()` y
`audit.forAreas()` están escritos y probados, pero sin endpoint ni pantalla, así que hoy la
bitácora se consulta por `psql`.

### 5.7 Una sesión no se podía revocar, solo esperar a que caducara — cerrado

Las cuentas se borran en suave: se marca `deleted_at` y `uq_users_email_live` libera la
dirección. Lo que eso no hacía era terminar la sesión que la persona ya tenía en la mano.
La sesión es un JWT sin estado y `verifyToken()` no releía `users`, así que una cuenta dada
de baja seguía sirviendo hasta siete días —`TOKEN_TTL`— y la única palanca era rotar
`JWT_SECRET`, que cierra la sesión de **todos**, no la de una.

Se toleraba mientras no hubiera forma de dar de baja por HTTP. Al abrir
`DELETE /api/users/:id` dejó de tolerarse: un endpoint que responde 200 y deja la cuenta
usable es peor que no tenerlo.

**Lo que se hace:** `users.token_version integer NOT NULL DEFAULT 0`. `issueToken()` lo
firma, `verifyToken()` lo compara contra la fila, y `query.deleteUser()` lo incrementa **en
la misma sentencia** que marca `deleted_at` —dos sentencias dejarían una ventana en la que
la cuenta ya no existe y su token todavía sirve, que es justo el hueco que la columna vino
a cerrar.

**Rechazado:** un `TOKEN_TTL` más corto acorta la ventana sin cerrarla, y la paga con un
login cada pocas horas para todo el mundo. Rechazada también una tabla de sesiones o una
lista de revocación: son un segundo almacén que mantener, y ninguno hace falta cuando la
fila del usuario ya se está leyendo.

**El costo, que es una reversión y conviene decirlo:** `verifyToken()` ahora hace una
lectura por llave primaria en cada petición autenticada, donde antes no leía nada y
`requireRole()` salía gratis. A decenas de usuarios y baja concurrencia es el precio
correcto, y compra algo más que la revocación: `role`, `roleId` y `areaId` salen de la fila
y no del token, así que un cambio de rol o de área surte efecto en la petición siguiente en
vez de esperar a que el token caduque. Los permisos siguen sin leerse ahí —
`requirePermission()` los consulta aparte, porque el catálogo es editable en tiempo de
ejecución (`RF-USR-05`).

### 5.8 La foto de perfil apuntaba a un almacén que nadie encendió — cerrado

`schema-proofing` §6 cambió `avatar_url text` por `avatar_file_id bigint REFERENCES
files (id)`, para que la foto fuera un objeto más del almacén direccionado por contenido.
Es el mejor modelo y no se revierte por sus méritos: `storage.js` estaba escrito pero **no
conectado**, y conectarlo era I8. Mientras tanto,
`query.js` traía dos métodos, `updateProfilePicture` y `getUserProfilePicture`, que leían y
escribían una columna `profile_picture` que **nunca existió**: código muerto con forma de
función.

**Lo que se hace:** `profile_picture bytea` y `profile_picture_mime varchar(100)`, con un
`CHECK (num_nonnulls(...) IN (0, 2))` —el mismo patrón de `logs_target_complete`— porque
unos bytes sin tipo no le dicen al navegador si mira un PNG o un JPEG, y un tipo sin bytes
no es nada. Se elimina `avatar_file_id` en la misma migración: dos columnas para un mismo
hecho es exactamente la falla que `schema-proofing` existía para corregir, y nada la
escribía nunca, así que no se pierde dato alguno.

**Es deuda declarada, no una decisión de arquitectura.** El almacén ya está conectado
(`file-store-minio`, MinIO detrás de `/api/documents`), así que la deuda se puede pagar: el
camino de vuelta es el Down de esta migración: reponer `avatar_file_id`, migrar los bytes a
`files` y soltar la columna. Ningún `RF-*` pide la foto de perfil; conviene saberlo antes de
defenderla.

### 5.9 `admin` se quedó atrás de su propio catálogo — cerrado

`catalog-bootstrap` §8 concede a `admin` **todo** el catálogo de permisos, y la razón está en esa
migración: un administrador que no puede administrar el modelo de autorización es un bloqueo del
que solo se sale corriendo `scripts/createAdmin.js` a mano.

`stage-io-and-finance` creó `finance.request` y lo concedió a `finance`, a quien le sirve, pero no
volvió a pasar por `admin`. Desde entonces `admin` traía 15 de 16 permisos.

**Lo encontró la prueba que existe para eso**, `roles.test.js::admin arrives holding every
permission`, que compara el catálogo completo contra lo que el rol trae en vez de contra un
número. Apareció en la corrida completa de 2026-09-25, no antes, porque la corrida anterior a esa
fue anterior a la migración.

`admin-holds-finance-request` lo corrige hacia adelante: la migración culpable ya estaba aplicada
y publicada, y una migración aplicada no se reescribe.

**Lo que no se hizo, dicho:** un disparador sobre `permissions` que conceda cada alta a `admin`
sola. Se descartó porque `role_permissions` es lo que lee `requirePermission()` y lo que audita
`RF-USR-07`; una fila que aparece sin que nadie la escriba deja de ser legible. La red es la
prueba, que falla nombrando la diferencia, y `createAdmin.js`, que reconcede el catálogo entero en
cada corrida. La consecuencia práctica: **toda migración que agregue un permiso tiene que
concederlo a `admin` en la misma migración.**

## 6. Lo que falta de la columna vertebral, y cómo entra

`projects-spine` dejó FLW a medias y TSK sin empezar. `flow-templates` cerró la mitad
declarativa de FLW: plantillas por fases, versionadas, y la etapa separada en definición y
ejecución (§2.1, §2.17). Lo que sigue es el camino que falta, escrito ahora para que no se
invente después.

**Un proyecto parte de una plantilla** — hecho por `request-flows`, a través de la solicitud: se
le aplica una plantilla o se le diseña un flujo al repartirla, y al convertir el proyecto se lleva
esas mismas filas (§2.5, §2.17). `requests.workflow_version_id` y `projects.workflow_version_id`
dicen de qué versión salió. Lo que falta:

- **Editar el flujo de un proyecto ya en curso** en el diseñador. Hoy se hace etapa por etapa con
  `/api/projects/:id/stages`; reemplazarlo entero choca con los intentos que ya existen.
- `schema_versions` gana `workflow_version_id`, para que un formato sugiera una plantilla por
  omisión al capturar (§2.5).

**Lo que se descartó del plan original:** `workflow_transitions` y las posiciones de nodo
(§2.1 dice por qué), `is_entry` (la primera fase ya lo dice) y `requires_entity_approval`
(`RF-FLW-05` se descartó como firma, §2.11).

**TSK.** Sin tablas nuevas: la etapa es la tarea y `project_stages.assigned_to` es el reparto
(§2.18). `tasks`, `project_members` y `time_entries` se descartaron; `notes` sigue sin modelar.

**EST.** `alert_rules` y `notifications`, que son lo único que falta para `RF-EST-03`,
`RF-EST-04`, `RF-EST-06`, `RF-EST-09` y `RF-EST-10`; `status_since` ya está puesto y es la
mitad cara.

**Lo que no debe cambiar al hacer nada de lo anterior**, porque revertirlo cuesta el módulo
entero: `projects` no gana una etapa actual (§2.1), `requests` y `projects` siguen siendo
tablas distintas (§2.8) y una `schema_versions` publicada no se edita (§2.2).

## 7. Diccionario de datos

Las 45 tablas y la vista, tal como están en la base hoy. Es la referencia de "qué guarda
esta columna"; el porqué está en §2 y el estado de cada módulo en §1.

Convenciones de las tablas de abajo:

- **Tipo** es el tipo real de Postgres. `bigint` en una llave primaria siempre es
  `GENERATED ALWAYS AS IDENTITY`, así que no se repite en cada fila.
- **Nulo** dice si la columna admite `NULL`.
- **Predet.** es el `DEFAULT`; vacío significa que no tiene.
- Las llaves foráneas se anotan en la descripción como `→ tabla.columna`.
- Los `CHECK`, los índices parciales y las restricciones `EXCLUDE` **no** aparecen aquí:
  viven en el `.sql` de su migración, que es el único lugar donde se leen completos. El
  diccionario dice qué guarda cada columna, no todo lo que la restringe.

Esta sección se escribe a mano y se contrasta contra la base. Para verificarla después de
una migración, `dbml/current.dbml` es la instantánea generada y `npm run migrate:status`
dice si la base está al día.

### 7.1 USR — personas, áreas y autorización

#### `users`

Cuenta de una persona del equipo. Las crea un administrador; nadie se registra solo
(`RF-USR-01`, `RF-USR-02`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `primary_area_id` | bigint | sí | | Área principal, la que se estampa en la bitácora → `areas.id` |
| `schedule_id` | bigint | sí | | Horario laboral como colección de eventos → `event_collections.id` |
| `contract_type_id` | bigint | no | | Esquema de contratación; decide los topes de ausencia → `contract_types.id` |
| `role_id` | bigint | no | | Rol global, no por área (§5.2) → `roles.id` |
| `email` | varchar(320) | no | | Identidad de acceso. Único **entre las cuentas vivas**: el índice es parcial sobre `deleted_at IS NULL` |
| `full_name` | varchar(200) | no | | Nombre para mostrar |
| `birthday` | date | sí | | Cumpleaños |
| `password_hash` | varchar(500) | sí | | bcrypt, costo 12. `NULL` significa **invitación sin canjear**: es lo que hace válido el token de alta, y llenarlo lo consume |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta de la cuenta |
| `deleted_at` | timestamptz | sí | | Baja lógica. Libera el correo para una cuenta nueva |
| `token_version` | int | no | `0` | Contador de revocación (§5.7). `verifyToken()` lo compara contra el claim en cada petición; subirlo invalida toda sesión anterior |
| `profile_picture` | bytea | sí | | Foto de perfil. Deuda declarada (§5.8): debería vivir en `files` cuando I8 encienda el almacén |
| `profile_picture_mime` | varchar(100) | sí | | Tipo MIME de la foto. Va con la anterior: ambas o ninguna |

#### `roles`

Catálogo de roles. Es global y se queda global; qué puede hacer cada uno lo dicen
`role_permissions` (`RF-USR-02`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(50) | no | | Único. `admin`, `area_lead`, `worker`, `finance` |
| `description` | text | sí | | Para qué es el rol |

#### `permissions`

Catálogo de permisos. Lectura y escritura son permisos **independientes**, que es lo que
`RF-USR-05` exige.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `code` | varchar(100) | no | | Único. `recurso.accion`, p. ej. `project.write` |
| `label` | varchar(200) | no | | Nombre visible |
| `description` | text | sí | | Qué habilita, con su `RF-*` |

#### `role_permissions`

Qué permisos tiene cada rol. Editable en caliente desde `PUT /api/roles/:id/permissions`,
por eso los permisos **no** viajan en el JWT.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `role_id` | bigint | no | | Parte de la llave primaria → `roles.id` |
| `permission_id` | bigint | no | | Parte de la llave primaria → `permissions.id` |

#### `areas`

Área o coordinación. Las dos son la misma tabla; lo que las distingue es su lugar en
`area_hierarchy` (`RF-USR-09`, §5.5).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(200) | no | | Único |
| `description` | text | sí | | A qué se dedica |

#### `area_hierarchy`

El organigrama. `child_area_id` es la llave primaria **completa** —un solo padre por
área—, y eso es lo que hace que el árbol se pueda dibujar.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `child_area_id` | bigint | no | | Llave primaria; el área subordinada → `areas.id` |
| `parent_area_id` | bigint | no | | El área de la que cuelga → `areas.id` |

#### `area_members`

Quién pertenece a qué área. Es muchos a muchos: alguien puede estar en dos áreas y liderar
solo una (`RF-USR-03`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `area_id` | bigint | no | | → `areas.id` |
| `user_id` | bigint | no | | → `users.id`. Único junto con `area_id` |
| `is_area_leader` | boolean | no | | Si lidera **esta** área. La jefatura vive aquí y en ningún otro lado (§5.5) |

#### `contract_types`

Esquemas de contratación: honorarios, eventual, base de confianza, base sindicalizada y
becario. Son condiciones de empleo (`RF-AUS-02`), así que agregar uno es una migración, no
un endpoint; lo configurable es `contract_type_entitlements`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(200) | no | | Único |

### 7.2 CAL / AUS — calendario, ausencias y días de ausencia

#### `events`

Todo lo que ocupa tiempo: horarios, etapas de proyecto, ausencias y días festivos.
`starts_at`/`ends_at` describen la **primera** ocurrencia; las recurrencias se expanden al
leer, para la ventana pedida.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `event_type_id` | bigint | no | | → `event_types.id` |
| `title` | varchar(300) | no | | Título visible |
| `description` | text | sí | | Detalle libre |
| `all_day` | boolean | no | `false` | Evento de día completo |
| `starts_at` | timestamptz | no | | Inicio de la primera ocurrencia |
| `ends_at` | timestamptz | no | | Fin de la primera ocurrencia |
| `timezone` | text | no | `America/Mexico_City` | Zona con la que se expande la recurrencia |
| `rule` | text | sí | | Regla RFC 5545, p. ej. `FREQ=WEEKLY;BYDAY=MO,WE,FR`. `NULL` = ocurrencia única |
| `recurrence_until` | timestamptz | sí | | Fin de la recurrencia |
| `created_by` | bigint | sí | | Quién lo creó → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta del registro |

#### `event_types`

Catálogo del tipo de evento.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `code` | varchar(50) | no | | Único. `horario`, `proyecto`, `ausencia`, `festivo` |
| `label` | varchar(200) | no | | Nombre visible |

#### `event_participants`

A quién le aplica un evento. Exactamente uno de `user_id` / `area_id` va lleno; las filas
de área se abren a sus integrantes al consultar.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `event_id` | bigint | no | | → `events.id` |
| `area_id` | bigint | sí | | Participante colectivo → `areas.id` |
| `user_id` | bigint | sí | | Participante individual → `users.id` |

#### `event_exceptions`

Una ocurrencia concreta de un evento recurrente que se movió o se canceló, sin tocar la
serie.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `event_id` | bigint | no | | Serie a la que pertenece → `events.id` |
| `original_start` | timestamptz | no | | Qué ocurrencia sustituye. Único junto con `event_id` |
| `is_cancelled` | boolean | no | `false` | La ocurrencia no sucede |
| `starts_at` | timestamptz | sí | | Nuevo inicio, si se movió |
| `ends_at` | timestamptz | sí | | Nuevo fin, si se movió |

#### `event_collections`

Un conjunto de eventos con nombre: el horario de una persona, el calendario de un
proyecto, el periodo vacacional de un esquema.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `key` | varchar(200) | no | | Único. `horario_daniel`, `vacaciones_contrato_x` |
| `name` | varchar(300) | no | | Nombre visible |
| `description` | text | sí | | Para qué es |

#### `collection_events`

Qué eventos integran una colección.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `event_id` | bigint | no | | → `events.id` |
| `collection_id` | bigint | no | | → `event_collections.id`. Único junto con `event_id` |

#### `period_closures`

La ventana administrativa de cierre de semestre (`RF-CAL-03`): mientras dura no se ejecutan
proyectos con costo. Solo marca (§2.19). Dos ventanas no pueden traslaparse (`EXCLUDE` sobre
`daterange(starts_on, ends_on, '[]')`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(200) | no | | Nombre visible, p. ej. `Cierre 2026-2` |
| `starts_on` | date | no | | Primer día de la ventana |
| `ends_on` | date | no | | Último día, incluido. No antes de `starts_on` |
| `created_by` | bigint | sí | | Quién la dio de alta → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta del registro |

#### `vehicles`

Los vehículos que se reservan para entregar y recoger material (`RF-CAL-04`, §2.22).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(100) | no | | Nombre visible. Único |
| `plate` | varchar(20) | sí | | Placas |
| `is_active` | boolean | no | `true` | Uno dado de baja no acepta reservas nuevas |

#### `vehicle_bookings`

Un vehículo ocupado de `starts_at` a `ends_at` (§2.22). Dos reservas del mismo vehículo no se
traslapan (`EXCLUDE` sobre `vehicle_id` y `tstzrange(starts_at, ends_at)`). Los disparadores crean,
mueven y borran su evento.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `vehicle_id` | bigint | no | | → `vehicles.id` |
| `event_id` | bigint | sí | | → `events.id`, único. Lo pone el disparador al insertar |
| `kind` | varchar(20) | no | | `delivery` (entrega) o `pickup` (recolección) |
| `destination` | varchar(300) | no | | A dónde va |
| `project_id` | bigint | sí | | → `projects.id`, opcional |
| `notes` | text | sí | | |
| `starts_at` | timestamptz | no | | Sale |
| `ends_at` | timestamptz | no | | Regresa. Después de `starts_at` |
| `booked_by` | bigint | no | | Quién reservó → `users.id`. Solo él o coordinación la cambia |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta del registro |

#### `absences`

El permiso en sí. **Contiene lo restringido** por `RF-AUS-13` —el motivo y el respaldo
documental—, así que nada relacionado con disponibilidad lee esta tabla: para eso está la
vista `absence_availability`. La llave primaria es el evento, no un id propio: una ausencia
*es* un evento con detalle.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `event_id` | bigint | no | | Llave primaria → `events.id` |
| `reason` | text | no | | **Restringido** (`RF-AUS-13`): el motivo del permiso |
| `approved_by` | bigint | sí | | Quién autorizó → `users.id` |
| `approved_at` | timestamptz | sí | | Cuándo se autorizó |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Cuándo se solicitó |
| `document_file_id` | bigint | sí | | **Restringido**: respaldo documental → `files.id` |
| `absence_type_id` | bigint | no | | → `absence_types.id` |
| `status` | varchar(20) | no | `requested` | `requested`, `approved`, `rejected`, `cancelled`, `taken` (`RF-AUS-14`) |

#### `absence_types`

Catálogo de tipos de ausencia, configurable desde la aplicación (`RF-AUS-03`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `code` | varchar(50) | no | | Único. `vacaciones`, `permiso_economico`, `incapacidad`, `dia_institucional` |
| `label` | varchar(200) | no | | Nombre visible |
| `unit` | varchar(10) | no | | Unidad de conteo: `day` u `hour` |
| `consumes_balance` | boolean | no | `true` | `false` para días institucionales, que aplican sin descontar días (`RF-AUS-09`) |
| `requires_document` | boolean | no | `false` | Si exige respaldo documental |
| `is_active` | boolean | no | `true` | Si se puede seguir solicitando |

#### `contract_type_entitlements`

El tope de días por (esquema × tipo × periodo de vigencia). Cambiar un tope **cierra** la
fila con `valid_to` e inserta otra; nunca se actualiza `amount`, para que lo ya consumido
siga explicándose con el tope vigente entonces (`RF-AUS-04`). Se capturan en Tipos de contrato, para
cualquier tipo que descuente días. Cambiar o terminar un tope no altera los días de ausencia ya otorgados.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `contract_type_id` | bigint | no | | → `contract_types.id` |
| `absence_type_id` | bigint | no | | → `absence_types.id` |
| `amount` | numeric(6,2) | no | | Tope del periodo |
| `valid_from` | date | no | | Inicio de vigencia |
| `valid_to` | date | sí | | Fin de vigencia. `NULL` = sigue vigente |

Una restricción `EXCLUDE` (`cte_no_overlap`) impide que dos periodos del mismo esquema y
tipo se traslapen, porque entonces "el tope en la fecha D" sería ambiguo. No es expresable
en DBML: se lee en la migración.

#### `leave_balances`

Días de ausencia por persona, tipo y ciclo. El ciclo es un par de fechas y no un año, porque el
sindicalizado no corre por año calendario. La fila se crea la primera vez que hace falta —al
solicitar, al autorizar o al consultar— con el tope del esquema vigente en esa fecha y lo que ya
consumieron las ausencias autorizadas del ciclo. Por ahora el ciclo es el año calendario.

Ajustar lo otorgado a una persona (`RF-AUS-05`) pide `absence.manage` y `absence.read_detail`, porque
los días de ausencia de otra persona nombran los tipos que consumió.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `user_id` | bigint | no | | → `users.id` |
| `absence_type_id` | bigint | no | | → `absence_types.id` |
| `cycle_start` | date | no | | Inicio del ciclo. Único junto con `user_id` y `absence_type_id` |
| `cycle_end` | date | no | | Fin del ciclo |
| `granted` | numeric(6,2) | no | | Otorgado. Nace como copia del tope del esquema y se sube individualmente para las excepciones de `RF-AUS-05`, como los días por antigüedad |
| `used` | numeric(6,2) | no | `0` | Consumido. Puede exceder `granted`: pasarse se advierte y no se niega (`RF-AUS-07`) |
| `note` | text | sí | | Por qué se otorgó algo distinto al tope |

#### `absence_status_history`

Quién cambió el estatus de un permiso y cuándo. Es la excepción deliberada a §2.7: vive
aquí y no en `logs` por confidencialidad, para que lo restringido quede en una frontera
contigua.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `event_id` | bigint | no | | Permiso afectado → `absences.event_id`, en cascada |
| `status` | varchar(20) | no | | El estatus al que pasó |
| `changed_by` | bigint | sí | | Quién lo cambió → `users.id` |
| `changed_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Cuándo |
| `note` | text | sí | | Comentario del cambio |

#### `absence_availability` (vista)

Quién falta y cuándo, **sin** el motivo ni el respaldo. Es la costura que hace que
`RF-AUS-12` y `RF-AUS-13` puedan convivir: filtra los permisos a `approved` y `taken`, y
expone solo fechas, persona y área. Todo lo que calcule disponibilidad (`RF-TSK-06`,
`RF-TSK-07`, `RF-CAL-05`, `RF-CAL-06`) y la notificación de `RF-EST-10` leen esto y nunca
`absences`.

| Columna | Tipo | Descripción |
| --- | --- | --- |
| `event_id` | bigint | El evento de la ausencia |
| `starts_at` | timestamptz | Inicio de la primera ocurrencia |
| `ends_at` | timestamptz | Fin de la primera ocurrencia |
| `all_day` | boolean | Día completo |
| `timezone` | text | Zona del evento |
| `rule` | text | Recurrencia RFC 5545, si la hay |
| `recurrence_until` | timestamptz | Fin de la recurrencia |
| `user_id` | bigint | Quién falta |
| `area_id` | bigint | Área a la que aplica, si el participante es colectivo |

### 7.3 ARC — carpetas, archivos y almacenamiento

El almacén invierte lo habitual: **Postgres es el sistema de archivos y MinIO es una bolsa de
bytes indexada por SHA-256** (`content/ab/cd/<hash>` en un solo bucket). La identidad es el
contenido; el nombre, la ruta y el dueño son columnas. No hay actualización de un archivo:
otros bytes son otro hash, y renombrar o mover es actualizar una fila sin tocar el bucket.

`file-store-minio` soltó `file_locations` y `storage_volumes`: MinIO reparte cada objeto
entre sus cuatro discos con código de borrado, así que ya no hay disco que elegir ni
colocación que recordar. Se descartó también guardar el objeto bajo su ruta legible
(`PRY-000001/Diseño/x.pdf`), que fue lo que trajo la primera integración con MinIO:
renombrar una carpeta se volvía copiar cada objeto debajo de ella, y `folder_areas` y
`access_tokens` no tenían dónde colgarse.

**Quién toca qué carpeta** (`RF-USR-05`) se resuelve en `orchestration/documents.js`, no con
el código de permiso: `document.read` / `document.write` abren el router. **Leer es para todos**:
cualquiera con `document.read` ve y descarga cualquier carpeta, porque cerrar la lectura por área
causaba fricción sin proteger nada (`files-open-read` retiró `document.browse`, que ya no daba
nada). Escribir sí se concede: ser dueño de la carpeta o de una ancestra es control total; si no,
decide la ancestra más cercana con filas en `folder_areas`, con el mejor nivel entre las áreas
de quien pregunta, y sin fila el nivel es `read`. Borrar o recompartir
el trabajo ajeno no basta con escribir, porque es lo que `RF-USR-05` quiere evitar: lo hace
el dueño de la carpeta, el autor del archivo, o quien además de escribir tenga el permiso
`document.manage`.

**Los nombres no son llave.** Dos archivos o dos carpetas hermanas pueden llamarse igual; los
distingue su id, y el objeto en MinIO se llama por su hash. `file-store-minio` quitó los
índices únicos de nombre que traía `file-sharing`. Una carpeta inexistente o borrada responde 404.

#### `folders`

Carpeta. El árbol es propio del sistema, no de Drive (`RF-ARC-02`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `parent_id` | bigint | sí | | Carpeta padre; `NULL` = raíz → `folders.id` |
| `name` | varchar(255) | no | | Nombre. Puede repetirse entre hermanas |
| `owner_id` | bigint | no | | Dueño → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |
| `deleted_at` | timestamptz | sí | | Baja lógica |

Un trigger (`folders_no_cycle`) rechaza que una carpeta sea su propia ancestra, cosa que
ninguna restricción declarativa puede atrapar.

#### `files`

Un archivo dentro de una carpeta. La fila es el nombre y el lugar; los bytes se ubican por
`hash`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `folder_id` | bigint | no | | Carpeta contenedora → `folders.id` |
| `author_id` | bigint | no | | Quién lo subió → `users.id` |
| `hash` | char(64) | no | | SHA-256 del contenido, hex minúsculas. **No** es único: dos filas con el mismo hash es justo lo que significa deduplicar |
| `name` | varchar(255) | no | | Nombre visible. Puede repetirse dentro de la carpeta |
| `size` | bigint | no | | Tamaño en bytes |
| `mime` | varchar(255) | sí | | Tipo MIME |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |
| `deleted_at` | timestamptz | sí | | Baja lógica |

#### `folder_areas`

Qué área puede escribir en qué carpeta. Todas leen todo; `read` sólo sirve para que una
subcarpeta con filas propias deje sin escritura a un área que la tenía arriba. La carpeta que no
tiene filas usa las de su ancestra más cercana, y `GET /api/documents/folders/:id` las devuelve
como `inherited`. Es lo que da `RF-USR-03` sobre archivos.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `folder_id` | bigint | no | | Parte de la llave primaria → `folders.id` |
| `area_id` | bigint | no | | Parte de la llave primaria → `areas.id` |
| `level` | varchar(10) | no | | Nivel de acceso concedido |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |

#### `access_tokens`

Enlace de compartición. Es lo que cumple `RF-ARC-03` y `RF-EXT-03`: el externo ve y nunca
edita, sustituye ni borra. Apunta a una carpeta **o** a un archivo, no a ambos.

Hoy sólo se emiten enlaces a carpetas, siempre `read` y siempre con vencimiento
(`/api/documents/folders/:id/links`); se abren sin sesión en `/api/shared/:token` y alcanzan
la carpeta y todo lo que tiene debajo. Emitir y revocar pide el permiso de rol
`document.share` más poder ver la carpeta: sacar trabajo del sistema es decisión de
coordinación, no de quien creó la carpeta. Una descarga por enlace queda en la bitácora sin
usuario y con el id del enlace.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `token_hash` | char(64) | no | | Único. Hash del token; el token en claro solo lo tiene quien recibió el enlace |
| `folder_id` | bigint | sí | | Carpeta compartida → `folders.id` |
| `file_id` | bigint | sí | | Archivo compartido → `files.id` |
| `level` | varchar(10) | no | | Nivel concedido |
| `authorizer` | bigint | no | | Quién emitió el enlace → `users.id` |
| `expires_at` | timestamptz | no | | Caducidad |
| `revoked_at` | timestamptz | sí | | Revocación anticipada |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Emisión |

#### `file_retention`

Cuánto vive un archivo, en una sola fila que la coordinación cambia sin desplegar
(`/api/documents/retention`; leer pide `document.read`, cambiar `document.manage`). Dentro de
la carpeta de un proyecto el plazo corre desde que el proyecto se concluye o se archiva, así que
un proyecto abierto nunca pierde archivos; fuera de todo proyecto, desde la carga. Un barrido
diario en el proceso del API (`main.js`, mientras no exista el programador de I6) marca la fila
como borrada, registra `file_expired` y elimina el objeto de MinIO cuando ninguna fila viva
comparte su hash. La bitácora se conserva.

Cada proyecto recibe su carpeta raíz, nombrada con su clave, al crearse (o al abrirla por
primera vez, `/api/projects/:id/folder`), y cada área con una etapa en él obtiene `write`
sobre ella; una concesión puesta a mano no se pisa. Las demás áreas la leen igual, como a
cualquier carpeta (`RF-ARC-02`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | boolean | no | `true` | Llave primaria; `CHECK (id)` deja una sola fila |
| `months` | integer | no | `6` | Meses de vida; mayor que cero |
| `finance_months` | integer | no | `60` | Meses de vida de un archivo al que apunta un registro de finanzas (`finance_files`), desde el cierre del proyecto (§2.20) |
| `finance_keep_forever` | boolean | no | `false` | Los archivos de finanzas no vencen nunca |
| `updated_by` | bigint | sí | | Quién lo cambió → `users.id` |
| `updated_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Último cambio |

### 7.4 Bitácora

#### `logs`

Quién hizo qué, sobre qué y desde qué área (`RF-USR-07`). La escribe únicamente
`access/orchestration/audit.js`, suscrito a los eventos que emite la orquestación; el actor
no es un argumento, sale del `AsyncLocalStorage` de la petición.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `user_id` | bigint | sí | | Quién actuó → `users.id`. `NULL` fuera de una petición (un script) o cuando el correo no corresponde a ninguna cuenta |
| `action_id` | bigint | no | | Qué hizo → `actions.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Cuándo |
| `target_table` | varchar(50) | sí | | Tabla afectada. **No** es llave foránea: el objetivo es otra tabla en cada fila |
| `target_id` | bigint | sí | | Llave primaria de la fila afectada, dentro de `target_table` |
| `before_data` | jsonb | sí | | La fila antes. `NULL` = se creó. Las columnas que casan con `/password\|secret\|token\|hash\|salt/i` se borran antes de guardar |
| `after_data` | jsonb | sí | | La fila después. `NULL` = se eliminó |
| `area_id` | bigint | sí | | Área del actor **en ese momento**, tomada de `users.primary_area_id` dentro del propio INSERT → `areas.id`. `NULL` = no registrada, nunca "sin área" |

#### `actions`

Catálogo cerrado de acciones. Emitir un código que no está aquí lanza excepción en vez de
saltarse la fila: un hueco silencioso en una bitácora es peor que uno ruidoso.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `code` | varchar(50) | no | | Único. `record_created`, `status_changed`, `user_login`… Los cuatro `record_*` son agnósticos de la tabla, y por eso las tablas nuevas no necesitan códigos nuevos |
| `label` | varchar(200) | no | | Nombre visible |

### 7.5 SOL / PRY / FLW / EST — solicitudes, proyectos, etapas y estatus

#### `statuses`

Catálogo de estatus, con dimensión de área (`RF-EST-02`). `area_id` nulo es el catálogo
global, que es el punto de partida de todas las áreas y viene sembrado con los siete que
nombra `RF-EST-01`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `area_id` | bigint | sí | | Área dueña del estatus → `areas.id`. `NULL` = global |
| `code` | varchar(50) | no | | `recibido`, `en_proceso`, `esperando_vb`… Único dentro del área, y único entre los globales |
| `label` | varchar(200) | no | | Nombre visible |
| `sort_order` | int | no | `0` | Orden de presentación |
| `is_terminal` | boolean | no | `false` | Si el registro se considera cerrado. `RF-EST-05` valida el cierre contra esto |
| `is_active` | boolean | no | `true` | Si se puede seguir asignando |

#### `requests`

La solicitud. Existe desde que entra, tenga o no proyecto (§2.8): `project_id` nulo es
exactamente lo que consulta la bandeja del área.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `folio` | varchar(50) | no | secuencia | Único y consultable (`RF-SOL-03`). Lo genera `requests_folio_seq` con formato `SOL-000001`, no la orquestación |
| `schema_version_id` | bigint | no | | Formato con el que se capturó → `schema_versions.id` |
| `project_id` | bigint | sí | | Proyecto al que se convirtió → `projects.id`. `NULL` = sin convertir. Varias solicitudes pueden apuntar al mismo (`RF-PRY-01`) |
| `requester` | varchar(300) | sí | | Quién solicita, como cadena (§2.11). Se corrige al convertir, con autocompletado sobre las ya usadas |
| `area_id` | bigint | sí | | Bandeja asignada a mano → `areas.id`. Lo que tiene flujo cae además en las áreas de su primera fase (§2.5) |
| `workflow_version_id` | bigint | sí | | Versión de plantilla de la que se copió su flujo → `workflow_versions.id`. Nulo si se diseñó desde cero o no tiene flujo |
| `title` | varchar(300) | no | | Nombre corto de lo solicitado |
| `data` | jsonb | no | `{}` | **La captura completa** (`RF-SOL-06`), con la forma que dicte `schema_versions.fields`. Lo que `RF-SOL-05` busca sube a columnas reales en vez de quedarse aquí |
| `status_id` | bigint | no | | → `statuses.id` |
| `status_since` | timestamptz | no | `CURRENT_TIMESTAMP` | Desde cuándo lleva ese estatus. Lo mueve quien mueve `status_id` |
| `assignee_id` | bigint | sí | | Responsable → `users.id` |
| `priority` | int | no | `0` | Prioridad manual. Mayor es más urgente; no hay FIFO (`RF-FLW-08`) |
| `source` | varchar(20) | no | `form` | `form`, `email`, `sheet`, `manual`. Las que llegan por correo se registran a mano en el mismo formato (`RF-SOL-08`) |
| `sheet_id` | bigint | sí | | Libro del que se importó → `sheets.id`. Solo puede ir lleno si `source = 'sheet'` |
| `folder_id` | bigint | sí | | Carpeta con lo que adjuntó el solicitante → `folders.id` |
| `form_link_id` | bigint | sí | | Enlace público por el que llegó → `form_links.id` (§2.21) |
| `sheet_written_at` | timestamptz | sí | | Cuándo se agregó su fila al libro del enlace. Nulo con un enlace que tiene libro = pendiente |
| `created_by` | bigint | sí | | Quién la capturó → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Entrada |
| `deleted_at` | timestamptz | sí | | Baja lógica |

#### `projects`

El proyecto (`RF-PRY-02`). Las áreas participantes **se derivan** de sus etapas y no se
guardan, y no hay etapa actual: eso es el conjunto de `project_stages` activas (§2.1).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `key` | varchar(50) | no | | Identificador corto y legible; sirve como nombre de carpeta. Se asigna, no se genera. Único entre los vivos, y restringido a mayúsculas, dígitos, `-` y `_` |
| `title` | varchar(300) | no | | Nombre del proyecto |
| `description` | text | sí | | Detalle |
| `requester` | varchar(300) | sí | | Quién lo pidió, como cadena (§2.11). Se hereda de la solicitud al convertir |
| `schema_version_id` | bigint | sí | | Formato del que nació → `schema_versions.id` |
| `workflow_version_id` | bigint | sí | | Versión de plantilla de la que salió su flujo → `workflow_versions.id`. Nulo si se armó a mano |
| `status_id` | bigint | no | | Estatus visible → `statuses.id` (`RF-EST-01`) |
| `status_since` | timestamptz | no | `CURRENT_TIMESTAMP` | Desde cuándo. Desnormalizado para que la alerta de `RF-EST-03`/`RF-EST-04` no recorra la bitácora |
| `priority` | int | no | `0` | Prioridad manual por urgencia (`RF-FLW-08`) |
| `has_cost` | boolean | no | `false` | Con costo o sin costo; el tratamiento financiero difiere (`RF-PRY-07`) |
| `expected_invoice_count` | integer | sí | | Cuántas facturas debe tener (`RF-FIN-07`), declarado por finanzas o coordinación. Nulo: nadie lo declaró |
| `no_finance` | boolean | no | `false` | Nunca pasa por finanzas: fuera de toda lista, resumen y revisión al cerrar (§2.20). No convive con `has_cost` |
| `carried_over` | boolean | no | `false` | Rezagado de un periodo anterior (`RF-PRY-08`). El `period_id` espera a que exista `periods` |
| `starts_on` | date | sí | | Inicio previsto |
| `due_on` | date | sí | | Compromiso de entrega. No puede ser anterior a `starts_on` |
| `folder_id` | bigint | sí | | Carpeta del proyecto → `folders.id` (`RF-ARC-01`) |
| `event_collection_id` | bigint | sí | | Para que aparezca en el calendario como una colección → `event_collections.id` |
| `created_by` | bigint | sí | | Quién lo creó → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |
| `closed_at` | timestamptz | sí | | Cierre |
| `archived_at` | timestamptz | sí | | Archivado: sale del tablero. Distinto de eliminar |
| `deleted_at` | timestamptz | sí | | Baja lógica |

#### `workflows`

La identidad estable de una plantilla de flujo (`RF-FLW-02`, `RF-PRY-06`). Su contenido vive
en `workflow_versions`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `code` | varchar(50) | no | | Código corto. **Único** |
| `name` | varchar(300) | no | | Nombre visible |
| `is_active` | boolean | no | `true` | Desactivar es la baja; las versiones siguen legibles |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |

#### `workflow_versions`

Una versión publicada de una plantilla. **Inmutable** (§2.2): editar publica otra.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `workflow_id` | bigint | no | | → `workflows.id` |
| `version` | int | no | | Número de versión, desde 1. Único junto con `workflow_id` |
| `published_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Publicación |
| `published_by` | bigint | sí | | Quién la publicó → `users.id`. Es la sesión, nunca un campo del cuerpo |

#### `flow_phases`

Una fase de un flujo: sus etapas trabajan en paralelo y la siguiente fase empieza cuando esta
termina (§2.1). Pertenece a exactamente uno: una versión de plantilla, una solicitud o un
proyecto (§2.17).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `workflow_version_id` | bigint | sí | | Versión de plantilla dueña → `workflow_versions.id`, en cascada |
| `request_id` | bigint | sí | | Solicitud dueña mientras no se convierte → `requests.id`. Al convertir, la fase pasa al proyecto (§2.5) |
| `project_id` | bigint | sí | | Proyecto dueño → `projects.id` |
| `seq` | int | no | | Orden de la fase, desde 1. **Es lo que decide qué fase sigue.** Único por dueño |
| `name` | varchar(100) | no | | Nombre visible. Las fases creadas a mano en un proyecto se llaman `Fase <seq>` |

#### `flow_stages`

La definición de una etapa: qué área, qué hace, qué necesita y qué entrega (§2.14, §2.17). Sus
intentos viven en `project_stages`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `phase_id` | bigint | no | | → `flow_phases.id`, en cascada |
| `seq` | int | no | `1` | Orden de presentación dentro de la fase. **No decide qué sigue.** Único por fase |
| `area_id` | bigint | no | | Área que la atiende → `areas.id`. Impide borrar el área |
| `title` | varchar(300) | no | | Qué se hace en esta etapa |
| `default_assignee_id` | bigint | sí | | Solo en plantillas: persona sugerida, miembro activo del área al publicar → `users.id` |
| `input_keys` | jsonb | no | `[]` | Claves que la etapa necesita para trabajar (`RF-FLW-06`). Informativas |
| `output_keys` | jsonb | no | `[]` | Claves que la etapa entrega. **El visto bueno se niega** si alguna no tiene valor |
| `input_note` | text | sí | | Descripción libre de lo que entra |
| `output_note` | text | sí | | Descripción libre de lo que sale |
| `estimated_days` | int | sí | | Días hábiles estimados, mayor que 0. Obligatorio en plantillas, opcional en proyectos |

#### `project_stages`

Cada intento de hacer una etapa del proyecto (`RF-FLW-01`, `RF-PRY-03`). La definición está en
`flow_stages`; aquí solo la ejecución (§2.17). Varias pueden estar activas a la vez, que es
`RF-FLW-09`.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `flow_stage_id` | bigint | no | | La definición que este intento ejecuta → `flow_stages.id`. Siempre de un proyecto, nunca de una plantilla |
| `attempt` | int | no | `1` | Reintento. Un visto bueno rechazado devuelve el trabajo y la etapa se repite (§2.6). Único junto con `flow_stage_id` |
| `status` | varchar(20) | no | `pending` | `pending`, `active`, `waiting_external`, `done`, `cancelled`. Es la máquina del flujo, distinta del estatus visible del proyecto |
| `blocked_reason` | text | sí | | Motivo del bloqueo. **Obligatorio** cuando `status = 'waiting_external'` (`RF-FLW-07`) |
| `assigned_to` | bigint | sí | | A quién se le asignó → `users.id`. Es el reparto del líder de área (`RF-TSK-01`): la etapa aparece en «Mis tareas» de esa persona |
| `delivery_note` | text | sí | | `RF-FLW-03`: la evidencia de lo entregado, escrita por quien hace la etapa (el responsable, el líder del área o quien tiene `project.write`). Vive en el intento: una repetición empieza en blanco |
| `delivery_file_id` | bigint | sí | | Archivo opcional de la entrega → `files.id`, normalmente en la carpeta del proyecto |
| `delivered_by` | bigint | sí | | Quién entregó → `users.id` |
| `delivered_at` | timestamptz | sí | | Cuándo; la última entrega del intento reemplaza a la anterior y la bitácora guarda ambas |
| `event_id` | bigint | sí | | Para que aparezca en el calendario como tiempo de desarrollo previsto → `events.id` |
| `started_at` | timestamptz | sí | | Inicio real |
| `ended_at` | timestamptz | sí | | Fin real. No puede ser anterior a `started_at` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |

#### `approvals`

El visto bueno (`RF-FLW-03`). Es objeto de negocio y no traza, porque `RF-EST-05` pregunta
por **los que faltan** y una bitácora no se puede consultar por ausencia. El visto bueno de
doble parte de `RF-FLW-05` son dos filas, una por lado.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_stage_id` | bigint | no | | Etapa que se aprueba → `project_stages.id`, en cascada |
| `decision` | varchar(20) | no | | `approved` o `rejected` |
| `approver_user_id` | bigint | no | | Quien firmó → `users.id`. Siempre interno (§2.11) |
| `comment` | text | sí | | Comentario opcional de la decisión |
| `evidence_file_id` | bigint | sí | | La conformidad del solicitante como evidencia → `files.id` (§2.11) |
| `decided_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Cuándo se firmó |

#### `project_field_values`

Los datos que una etapa produce y otra consume sin recaptura (`RF-FLW-06`, `RF-IMP-08`): el
número de orden que genera diseño y que imprenta ocupa para facturar. También es donde se
capturan a mano los folios que generan el SIN y el sistema financiero (`RF-MIG-04`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id`, en cascada |
| `key` | varchar(100) | no | | Nombre del dato: `numero_orden`, `folio_sin`, `pantone`. Único por proyecto |
| `value` | text | no | | El valor. Indexado junto con `key` porque la búsqueda es por igualdad |
| `produced_by_stage_id` | bigint | sí | | Qué etapa lo generó → `project_stages.id`. Es lo que un JSONB acumulado no puede decir |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta |
| `updated_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Última corrección |

#### `field_keys`

Las claves de datos que ningún formato declara (§2.13b): lo que una etapa pide o entrega sin que
la solicitud lo capture. El vocabulario las une con las de los formatos.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `key` | varchar(100) | no | | Llave primaria. `snake_case`, sale del nombre |
| `name` | varchar(200) | no | | Nombre visible |
| `type` | varchar(50) | no | | Tipo del valor → `data_types.code`. No cambia |
| `note` | text | sí | | Indicación para quien lo captura |
| `created_by` | bigint | sí | | Quién lo registró → `users.id` |
| `created_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Alta del registro |

### 7.6 MIG — importación de los rastreadores de Excel

`microsoft_app`, `microsoft_accounts` y `sheets` están descritos en §2.9 y §2.10. Lo que agregó
`sheet-imports` es la constancia de cada corrida (§2.16).

#### `sheet_row_marks`

Filas marcadas como ya vistas sin haberlas importado: la raya que hace utilizable un rastreador con
historia (§2.16).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `sheet_id` | bigint | no | | Libro → `sheets.id`, en cascada |
| `source_hash` | varchar(64) | no | | La huella que calcularía la importación. Única por libro |
| `marked_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Cuándo se puso la raya |
| `marked_by` | bigint | sí | | Quién decidió no importarlas → `users.id` |

#### `sheet_imports`

Qué pasó cada vez que se importó un libro. Existe porque «¿por qué no entró esa fila?» se
pregunta después, cuando la respuesta HTTP ya se cerró.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `sheet_id` | bigint | no | | Libro importado → `sheets.id`, en cascada |
| `run_by` | bigint | sí | | Quién la corrió → `users.id`. Nulo si la corrió un proceso sin sesión |
| `started_at` | timestamptz | no | `CURRENT_TIMESTAMP` | Inicio |
| `finished_at` | timestamptz | sí | | Fin. Nulo significa que la corrida se cortó a media lectura |
| `rows_read` | int | no | `0` | Filas debajo del encabezado, antes de decidir nada |
| `rows_created` | int | no | `0` | Solicitudes nuevas |
| `rows_skipped` | int | no | `0` | Ya importadas: su huella ya estaba (§2.13) |
| `rows_failed` | int | no | `0` | No se pudieron leer; ninguna se insertó a medias |
| `rows_flagged` | int | no | `0` | Entraron, pero parecen corrección de una fila anterior |
| `errors` | jsonb | no | `'[]'` | `[{index, message}]`, el renglón y por qué. CHECK de arreglo |

### 7.7 FIN — cotizaciones, facturas, oficios, pagos, recibos y proveedores

Los montos son `numeric(12,2)` con `CHECK >= 0` y salen de la API como cadena, para no perder
centavos en un flotante. Las tres tablas se borran de forma lógica (`deleted_at`).

#### `providers`

Directorio de proveedores (`RF-FIN-18`). El nombre es único, sin distinguir mayúsculas, entre los
vivos.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `name` | varchar(300) | no | | Razón social o nombre comercial |
| `rfc` | varchar(13) | sí | | RFC, en mayúsculas |
| `contact_name`, `email`, `phone`, `notes` | | sí | | Contacto |
| `created_by` | bigint | sí | | → `users.id` |
| `created_at`, `deleted_at` | timestamptz | | | Alta y baja lógica |

#### `quotes`

Cotización de un proyecto, visible desde que se emite (`RF-FIN-01` a `RF-FIN-04`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id` |
| `provider_id` | bigint | sí | | → `providers.id` |
| `entity` | varchar(300) | sí | | Entidad, como cadena (§2.11), cuando no es de un proveedor |
| `amount` | numeric(12,2) | no | | Monto |
| `description` | text | sí | | Concepto |
| `file_id` | bigint | sí | | Archivo en la carpeta del proyecto → `files.id` |
| `status` | varchar(20) | no | `issued` | `issued`, `in_review`, `approved`, `rejected` |
| `in_review_at`, `decided_at` | timestamptz | sí | | Fecha de cada paso; `decided_at` existe si y solo si está aprobada o rechazada |
| `decided_by`, `decision_comment` | | sí | | Quién decidió y por qué |
| `created_by`, `created_at`, `deleted_at` | | | | Alta y baja lógica |

#### `invoices`

Factura de un proyecto, agrupada por proyecto y no por área (`RF-FIN-05` a `RF-FIN-10`). Solo el
monto es obligatorio (§2.20).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id` |
| `quote_id` | bigint | sí | | Cotización que la respalda, del mismo proyecto (`RF-FIN-17`) → `quotes.id` |
| `provider_id` | bigint | sí | | → `providers.id` |
| `amount` | numeric(12,2) | no | | Monto |
| `material` | text | sí | | Material adquirido |
| `invoice_folio` | varchar(100) | sí | | Folio de la factura |
| `fiscal_folio` | varchar(36) | sí | | UUID del CFDI, en mayúsculas; único entre las vivas |
| `destination` | varchar(300) | sí | | Entidad destino, como cadena |
| `file_id` | bigint | sí | | Archivo en la carpeta del proyecto → `files.id` |
| `status` | varchar(20) | no | `uploaded` | `uploaded`, `sent`, `in_payment`, `paid` |
| `payment_folio` | varchar(100) | sí | | Folio que confirma que pasó a pago |
| `oficio_id` | bigint | sí | | El único oficio en que se envió → `oficios.id` |
| `sent_at`, `in_payment_at`, `paid_at` | timestamptz | sí | | Fecha de cada paso |
| `created_by`, `created_at`, `deleted_at` | | | | Alta y baja lógica |

#### `oficios`

Cobro a la entidad solicitante con algunas facturas de un proyecto (`RF-FIN-11` a `RF-FIN-13`).

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id` |
| `folio` | varchar(100) | no | | Folio del oficio; único, sin distinguir mayúsculas, entre los vivos |
| `recipient` | varchar(300) | sí | | Entidad destinataria, como cadena |
| `amount` | numeric(12,2) | no | | Monto cobrado, capturado a mano |
| `note` | text | sí | | Notas |
| `stamped_file_id` | bigint | sí | | Timbrado, en la carpeta del proyecto → `files.id` |
| `status` | varchar(20) | no | `issued` | `issued`, `sent`, `signed`, `answered`, `paid` |
| `sent_at`, `signed_at`, `answered_at`, `paid_at` | timestamptz | sí | | Fecha de cada paso alcanzado |
| `created_by`, `created_at`, `deleted_at` | | | | Alta y baja lógica |

#### `payments`

Un pago en cualquiera de los dos sentidos (`RF-FIN-14`, `RF-FIN-15`). Nunca mueve un estatus.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id` |
| `direction` | varchar(10) | no | | `incoming` (paga `oficio_id`) u `outgoing` (paga `invoice_id`); un CHECK exige el destino que corresponde y solo ese |
| `oficio_id`, `invoice_id` | bigint | sí | | Lo que se paga |
| `provider_id` | bigint | sí | | → `providers.id` |
| `amount` | numeric(12,2) | no | | Monto |
| `paid_on` | date | sí | | Fecha del pago |
| `tracking_folio` | varchar(100) | sí | | Folio de rastreo del sistema financiero. Nulo: no ha llegado |
| `proof_file_id` | bigint | sí | | Comprobante → `files.id` |
| `note` | text | sí | | Notas |
| `created_by`, `created_at`, `deleted_at` | | | | Alta y baja lógica |

#### `receipts`

Recibo referenciado: la coordinación cobra a la entidad (`RF-FIN-15`, `RF-FIN-16`). Se cancela, no
se borra.

| Columna | Tipo | Nulo | Predet. | Descripción |
| --- | --- | --- | --- | --- |
| `id` | bigint | no | identidad | Llave primaria |
| `project_id` | bigint | no | | → `projects.id` |
| `quote_id` | bigint | sí | | Cotización del mismo proyecto → `quotes.id` |
| `requester` | varchar(300) | sí | | A quién se cobra, como cadena |
| `amount` | numeric(12,2) | no | | Monto |
| `reference`, `concept` | | sí | | Referencia y concepto |
| `file_id` | bigint | sí | | → `files.id` |
| `status` | varchar(20) | no | `draft` | `draft`, `pending_validation`, `validated`, `issued`, `paid`, `cancelled` |
| `submitted_at`, `validated_at`, `issued_at`, `paid_at`, `cancelled_at` | timestamptz | sí | | Fecha de cada paso |
| `validated_by` | bigint | sí | | Quién validó; nunca el autor (CHECK) → `users.id` |
| `validation_comment` | text | sí | | Comentario de la validación o motivo del último rechazo |
| `created_by`, `created_at` | | | | Alta |

#### `finance_files` (vista)

Los archivos a los que apunta un registro vivo de finanzas —cotización, factura, timbrado de un
oficio, comprobante de un pago o recibo—; el barrido de vencimiento les aplica `finance_months` en
vez de `months`. La migración de cada tabla de finanzas nueva la redefine.

## 8. El recorrido de una solicitud, paso por paso

Las secciones anteriores describen **qué es** cada tabla. Ésta describe **qué mueve** una
solicitud de un estado al siguiente y **quién** puede moverla, porque eso no se lee en ningún
diccionario de datos: se lee salteando entre seis archivos de `orchestration/`. Lo que sigue es el
recorrido completo tal como está construido hoy, con lo que todavía mueve una mano marcado como
tal.

### 8.1 Hay dos vocabularios de estado, y no se tocan

Es la confusión más fácil de tener con este modelo, así que va primero.

| | `statuses` | `project_stages.status` |
| --- | --- | --- |
| Qué es | El catálogo visible: «Recibido», «Esperando VB», «Entregado» | La máquina del flujo: `pending`, `active`, `waiting_external`, `done`, `cancelled` |
| Quién lo define | Coordinación, en caliente (`RF-EST-02`), global o por área | El código. Es un CHECK, no una tabla |
| Sobre qué vive | `requests.status_id`, `projects.status_id` | Cada renglón de `project_stages` |
| Quién lo mueve | Una persona, con `PUT /api/{requests,projects}/:id/status` | La máquina de etapas y el visto bueno |

**Nada los conecta, y es a propósito.** Un proyecto puede decir «Recibido» mientras todas sus
etapas están `done`, porque el estatus visible es el que coordinación quiere mostrar y la máquina
es el estado real del trabajo. Mezclarlos habría significado una de dos cosas, las dos peores: o
el catálogo deja de ser configurable —porque el código tendría que saber cuál código significa
«terminado»—, o la máquina deja de ser confiable, porque cualquiera podría cerrar una etapa
renombrando un estatus.

**El costo, dicho:** hoy nada avisa cuando los dos se contradicen. La lectura del proyecto lleva
`activeStageIds` justamente para que una pantalla pueda mostrar las dos cosas juntas y la
contradicción se vea.

### 8.2 El recorrido

Cada paso dice la ruta, el permiso y qué queda en `logs`. «A mano» significa que la ruta existe y
nadie la llama en automático.

| # | Paso | Ruta | Permiso | Queda en la bitácora | ¿Automático? |
| --- | --- | --- | --- | --- | --- |
| 1a | Nace capturada | `POST /api/requests` | `request.write` | `record_created` | — |
| 1b | Nace importada de Excel | `POST /api/spreadsheets/:id/import` | `spreadsheet.write` **y** `request.write` | `sheet_imported` + un `record_created` por fila | sí, por corrida |
| 2 | Se reparte a un área | `PATCH /api/requests/:id` | `request.write` | `record_updated` | **a mano** |
| 3 | Se atiende: estatus, responsable, solicitante | `PUT /:id/status`, `PATCH /:id` | `request.write` | `status_changed`, `record_updated` | **a mano** |
| 4 | Se convierte en proyecto | `POST /api/requests/:id/convert` | `request.write` **y** `project.write` | `request_converted` + `record_created` del proyecto | — |
| 5 | El proyecto recibe etapas | `POST /api/projects/:id/stages` | `project.write` y tomar parte (§2.12) | `record_created`, `stage_activated` | **a mano** (E lo hará) |
| 6 | La etapa arranca, se atora o se cancela | `PATCH /api/projects/:id/stages/:stageId` | `project.write` | `record_updated`, `stage_activated` | **a mano** |
| 7 | La etapa se firma | `POST .../stages/:stageId/approvals` | `project.write` | `record_created` + `stage_completed` (+ `stage_activated` si se rechazó) | — |
| 8 | Los valores cruzan de una etapa a otra | `PUT /api/projects/:id/field-values/:key` | `project.write` | `record_updated` | **a mano**, y exigido al firmar |
| 9 | Se cierra y se archiva | `POST /:id/close`, `POST /:id/archive` | `project.write` | `record_updated` | **a mano** |

Lo que cada paso hace por dentro, en una línea:

1. **Nace.** Folio `SOL-000001` de secuencia, estatus global `recibido` salvo que el mapeo del
   libro traduzca el de la hoja (§2.16), captura validada contra la versión del formato. La
   capturada trae área si el cuerpo la manda; **la importada no trae ninguna** a propósito: el
   libro no sabe a quién le toca.
2. **Se le da un flujo.** `PUT /api/requests/:id/flow` copia una plantilla o guarda uno diseñado
   para ella, y con eso cae en la bandeja de cada área de su primera fase (§2.5). `areaId=none` en
   la bandeja es donde se encuentran las que no tienen flujo ni área.
3. **Se atiende.** Un estatus de área solo se puede poner si el área es la de la solicitud o está
   en la primera fase de su flujo; los globales siempre. El solicitante se corrige con el
   autocompletado de `/api/requesters` (§2.11).
4. **Se convierte.** Llave `PRY-000001` de secuencia u otra dada, y **todo** lo capturado pasa a
   `project_field_values` bajo su código (§2.13). Se pueden convertir varias solicitudes en un
   proyecto; si dos traen la misma clave gana la primera y las demás regresan en `conflicts`.
   Desde aquí la solicitud ya no se edita ni se borra, salvo el solicitante.
5. **Las etapas.** Salen del flujo de la solicitud: las mismas fases pasan al proyecto y cada etapa
   recibe su primer intento; las de la primera fase nacen `active` y las demás `pending`. Sin flujo
   se pueden mandar a mano en `stages`, donde `seq` es la fase. Cada una declara `inputs` y
   `outputs`, que son claves de `project_field_values` (§2.14), y vive como definición en
   `flow_stages` más un intento en `project_stages` (§2.17).
6. **La máquina.** `pending → active` arranca y sella `started_at`; `active ↔ waiting_external`
   la para sobre un tercero y exige el motivo que pide `RF-FLW-07`; `→ cancelled` la tira.
   **`done` no se puede poner a mano**: una etapa la cierra una firma.
7. **La firma.** Quien tiene `project.write`, toma parte en el proyecto y lidera el área (§2.12). `approved` cierra la etapa, y antes
   verifica que todo lo que declaró en `outputs` tenga valor —ahí es donde `RF-FLW-06` deja de ser
   una intención—; `rejected` la cierra igual y abre la misma etapa en `attempt + 1`, `active`, en
   la misma sentencia (§2.6). **Si con esa firma no queda nada abierto en la fase, la siguiente
   fase arranca** en la misma sentencia (§2.12).
8. **Los valores.** `produced_by_stage_id` nulo significa «vino de la solicitud».
9. **El cierre.** Se rechaza mientras quede una etapa `active` o `waiting_external`. Archivar es
   un acto aparte con su propia columna, porque cerrar y dejar de ver no son lo mismo.

### 8.3 Lo que todavía mueve una mano, y por qué

Cuatro cosas. Ninguna es un olvido, pero tampoco todas son decisiones firmes:

- **El estatus visible.** Por §8.1, y ésa sí es una decisión.
- **El aviso de la etapa siguiente.** Desde `flow-templates` la fase siguiente arranca sola al
  firmar la última etapa abierta; lo que falta es que alguien se entere, que son las
  `notifications` de EST (§6).
- **El flujo de cada solicitud.** Decisión de F: el libro no sabe por qué áreas va a pasar, y un
  flujo por omisión habría escondido el problema en vez de mostrarlo. Alguien le aplica una
  plantilla o le diseña uno (§2.5).
- **El estatus de una solicitud ya convertida.** Éste **no** es una decisión, es un pendiente:
  §8.4.

### 8.4 Costuras que el recorrido deja ver, y lo que costaría cerrarlas

Escribir el recorrido completo sirvió para esto. Cinco cosas, de la más barata a la más cara:

1. **Una solicitud convertida se queda en «Recibido» para siempre.** `convert()` la liga al
   proyecto y no toca su `status_id`; sale de la bandeja solo porque el filtro trae
   `converted=false` por omisión. O sea que el renglón miente sobre sí mismo, y «¿qué pasó con mi
   solicitud?» se contesta por el proyecto y no por ella. **Costaría** un estatus terminal
   `convertida` sembrado como ya está `rechazada`, y una línea en `convert()`.
2. **El área de la solicitud y las áreas de las etapas no se relacionan.** Una solicitud tiene un
   área; el trabajo vive en etapas que tienen la suya. Nadie ha dicho si el área de la solicitud
   *se convierte* en la de la primera etapa o solo registra quién la repartió. **Costaría**
   decidirlo: una línea en `convert()` si la respuesta es la primera, y una frase aquí si es la
   segunda. Hoy la respuesta de hecho es la segunda, sin haberla dicho.
3. ~~**`priority` es un entero sin vocabulario.**~~ **Resuelto.** La interfaz ofrece tres
   niveles: Alta, Media y Baja, que se guardan como 90, 60 y 30. Un valor anterior se lee como Alta
   desde 80 y como Media desde 50. Las solicitudes y los proyectos nuevos nacen en Media. La columna
   sigue siendo un entero y el orden no cambia (`RF-FLW-08`), así que no hizo falta migración.
   Las órdenes de impresión muestran la urgencia de su proyecto y se ordenan por ella.
4. **Nada avisa cuando el estatus visible y la máquina se contradicen.** Por §8.1 no se van a
   unir, pero sí se puede ver: el proyecto ya publica `activeStageIds`. **Costaría** que la
   pantalla los muestre juntos; no es una tabla, es una vista.
5. **El flujo declarativo (E).** Las plantillas por fases y el avance al firmar entraron con
   `flow-templates` (§2.1, §2.12, §2.17). Falta la instanciación: que un proyecto —o la conversión
   de una solicitud— parta de una versión de plantilla (§6). El recorrido de §8.2 sigue siendo la
   especificación contra la que hay que revisarlo.
