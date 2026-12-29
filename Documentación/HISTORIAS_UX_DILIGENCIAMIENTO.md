# Historias de usuario para el diligenciamiento del IIP

Backlog inicial de mejoras UX y funcionales derivado del recorrido del portal de entidades con la cuenta de prueba. El objetivo principal es que una entidad pueda repartir el trabajo, responder en cualquier orden razonable, entender su avance y evitar respuestas inválidas.

## Priorización inicial

| Prioridad | Historia | Resultado esperado |
|---|---|---|
| P0 | HU-01 Seleccionar y cambiar componentes | La entidad puede completar todos los componentes o ajustar su selección después de empezar. |
| P0 | HU-02 Respetar límites numéricos del campo | Los valores se validan con los límites configurados para cada campo. |
| P1 | HU-03 Repartir el trabajo entre personas | La entidad coordina responsables y ve qué partes están pendientes o respondidas. |
| P1 | HU-04 Especificar la opción «Otra» | Seleccionar «Otra» permite describir la respuesta. |
| P1 | HU-05 Volver al inicio y moverse entre etapas | La persona puede regresar al resumen o a etapas previas sin perder el borrador. |
| P1 | HU-06 Entender el porcentaje de avance | El avance comunica por separado el progreso del flujo y el de las respuestas. |
| P2 | HU-07 Entender cuándo se guardó un soporte | La persona distingue entre archivo cargado, respuesta guardada y borrador guardado. |

## HU-01 Seleccionar y cambiar componentes

**Como** persona coordinadora del diligenciamiento de una entidad, **quiero** seleccionar todos los componentes que mi entidad va a responder y poder cambiar esa selección después, **para** repartir el trabajo sin tener que reiniciar el formulario.

### Criterios de aceptación

- En la selección inicial puedo seleccionar todos los componentes de una vez o elegirlos individualmente.
- Puedo volver a la selección desde el resumen o desde la etapa de diligenciamiento.
- Al agregar un componente se conserva el borrador y las respuestas ya guardadas de los demás componentes.
- Si intento quitar un componente con respuestas guardadas, el sistema explica qué ocurrirá y pide confirmación antes de descartarlas.
- El encabezado y el índice muestran claramente qué componentes están seleccionados y cuáles quedan pendientes.
- Si el formulario no tiene respuestas, cambiar la selección no elimina ni altera datos.

## HU-02 Respetar límites numéricos del campo

**Como** persona que responde una pregunta numérica, **quiero** que el campo indique y respete el mínimo, máximo y tipo numérico configurados, **para** no ingresar valores inválidos ni tener que corregirlos al final.

### Criterios de aceptación

- El formulario obtiene `min_value`, `max_value`, `numeric_kind` y `decimals` desde la definición del campo que entrega la API; no se codifican rangos particulares en el frontend.
- Cuando hay límites, se muestran junto al campo en texto comprensible, incluida la unidad si está configurada.
- El control permite valores en los extremos configurados y señala claramente valores menores al mínimo o mayores al máximo.
- Un valor fuera de rango, con decimales no permitidos o fraccionario en un campo entero no puede guardarse ni permite avanzar; el mensaje aparece junto al campo y en el resumen de errores.
- Los límites se aplican igual en preguntas simples, preguntas repetibles y campos de tarjeta.
- Si `max_value` no está configurado, no se inventa un máximo; se conserva el mínimo efectivo definido por el sistema.
- La API mantiene la validación como fuente final de integridad y devuelve un error que el formulario presenta asociado al campo correcto.

### Nota técnica para refinar

El repositorio ya declara `min_value`/`max_value` en los tipos del frontend, los pasa como atributos `min`/`max` y tiene validación en `numericRuleError`; Core también convierte las reglas de `rules.field_rules` al esquema del formulario y valida rangos. Por eso esta historia busca reproducir y corregir la falla observada a través del flujo completo de datos: regla en BD → respuesta de Core → control React → validación al guardar/avanzar. No se debe asumir que la causa sea la ausencia de código de validación.

## HU-03 Repartir el trabajo entre personas

**Como** persona coordinadora del diligenciamiento, **quiero** asignar preguntas o bloques a personas de mi entidad y conocer su estado, **para** que varias personas contribuyan sin duplicar ni pisar respuestas.

### Criterios de aceptación

- Puedo asignar componentes, variables o indicadores a usuarios habilitados para la misma entidad. El refinamiento debe decidir la granularidad inicial; la UI actual ya agrupa el recorrido por variable e indicador.
- Cada persona ve qué bloques tiene asignados y puede responder únicamente dentro del alcance definido para su rol.
- El resumen muestra responsable y estado por bloque: pendiente, en progreso o completo.
- Las respuestas se atribuyen al usuario que las ingresó y conservan fecha/hora de última edición.
- Dos personas no pierden cambios silenciosamente: ante edición concurrente el sistema avisa y permite revisar/recargar la versión actual.
- La coordinación y la atribución funcionan con cuentas individuales; no requieren compartir contraseña.

## HU-04 Especificar la opción «Otra»

**Como** persona que responde una pregunta de selección, **quiero** que al elegir «Otra» aparezca un campo para explicar mi respuesta, **para** entregar información que no está en las opciones precargadas.

### Criterios de aceptación

- Al seleccionar «Otra» en selección única o múltiple, aparece un campo de texto asociado y rotulado, por ejemplo, «Especifique otra respuesta».
- El campo se muestra solo mientras la opción «Otra» está seleccionada.
- Si la configuración marca el texto como obligatorio, la pregunta no se considera completa hasta que el campo tenga contenido válido.
- Al deseleccionar «Otra», su texto no se envía como respuesta activa; al guardar y volver, la selección y el texto se restauran correctamente.
- La respuesta se guarda junto con la opción y aparece como texto de opción más especificación en revisión e historial.

### Nota técnica para refinar

El componente `FieldInput` ya renderiza campos de texto para opciones que traen `text_input`. Hay que comprobar si las opciones «Otra» del formulario están configuradas con esa propiedad y si el dato se conserva en los flujos de guardar, revisión e historial. La corrección puede estar en la configuración de la opción y no en crear un control desde cero.

## HU-05 Volver al inicio y moverse entre etapas

**Como** persona que diligencia el formulario, **quiero** regresar al resumen o a una etapa anterior desde cualquier punto, **para** revisar mi selección y reorganizar el trabajo sin recorrer todo el formulario hacia atrás.

### Criterios de aceptación

- Existe una acción persistente y claramente rotulada para volver al resumen/inicio del diligenciamiento.
- Las etapas completadas del indicador de pasos permiten regresar a ellas, incluida la selección de componentes.
- Volver a una etapa anterior conserva el borrador; si hay cambios sin guardar, se guardan automáticamente o se muestra una confirmación que explique el riesgo.
- Regresar al resumen no se confunde con abandonar o enviar el formulario.
- Desde el resumen se puede continuar en el último punto trabajado o elegir una sección específica.

## HU-06 Entender el porcentaje de avance

**Como** persona que coordina el diligenciamiento, **quiero** distinguir el avance de las etapas del avance de las respuestas, **para** saber cuánto falta realmente.

### Criterios de aceptación

- El portal distingue con etiquetas diferentes el avance del flujo (por ejemplo, etapa 2 de 5) y el porcentaje de respuestas completadas.
- El avance de respuestas se calcula sobre preguntas obligatorias activas de los componentes seleccionados; las preguntas condicionales no aplicables no cuentan como pendientes.
- El porcentaje del formulario, el de cada componente y el de cada bloque usan la misma definición.
- Un borrador sin respuestas muestra 0 % de respuestas aunque términos y selección de componentes estén completados.
- Al cambiar la selección, la UI explica cómo afecta el denominador y recalcula el avance.

## HU-07 Entender cuándo se guardó un soporte

**Como** persona que adjunta un soporte, **quiero** saber si el archivo se cargó y si la respuesta quedó guardada en el borrador, **para** salir con confianza de que podré continuar después.

### Criterios de aceptación

- El campo diferencia los estados «cargando», «cargado», «guardando respuesta» y «guardado en borrador».
- Tras cargar un archivo se confirma su nombre, tipo y tamaño; un error indica qué condición falló y cómo corregirla.
- Si salir requiere guardar el borrador, aparece una acción clara y una advertencia antes de abandonar.
- Al volver al formulario se conserva el vínculo del soporte y se puede abrir o quitar según los permisos y reglas existentes.

## Comportamientos observados que conviene preservar

- «Guardar borrador» confirmó la hora del guardado y el formulario retomó el mismo indicador al volver desde la lista.
- El índice lateral permite saltar directamente entre variables y la navegación muestra el número de indicador actual dentro del componente.
- La validación de «Siguiente» señala preguntas obligatorias pendientes y ofrece enlaces para llegar a ellas.
- Las ayudas y ejemplos de algunas preguntas aportan orientación; conviene conservarlos al ajustar la navegación.

## Orden sugerido de trabajo

1. Reproducir el problema de límites numéricos y revisar el recorrido de datos desde `rules.field_rules` hasta la validación del borrador.
2. Corregir el retorno a selección de componentes y aclarar el estado del porcentaje antes de habilitar nuevas rondas de prueba.
3. Corregir configuración/renderizado de «Otra» y verificar persistencia en respuesta, revisión e historial.
4. Refinar la colaboración multiusuario: permisos por entidad, granularidad de asignación, atribución y manejo de conflictos.
5. Mejorar estados de carga y guardado de soportes.
