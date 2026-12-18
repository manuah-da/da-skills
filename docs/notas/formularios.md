# Formularios (Contact Form 7)

Cada formulario es una carpeta `forms/<slug>/` con **5 archivos** (plantillas en `docs/templates/form/`):

| Archivo | Pestaña en CF7 | Contenido |
|---|---|---|
| `form.html` | Form | HTML + form-tags |
| `mail.json` | Mail | correo al dealer |
| `mail-2.json` | Mail (2) | auto-respuesta al cliente (`"active": false` salvo que la pidan) |
| `messages.json` | Messages | mensajes estándar en inglés (copiar tal cual) |
| `settings.txt` | Additional Settings | normalmente vacío |

- Nombre de carpeta = título en kebab-case: `water-werks-boat-service-request` → "Water Werks Boat Service Request".
- Antes de crear uno, revisa `forms/`: si ya hay uno que hace lo mismo, reúsalo.

## form.html estándar
```
<div class="form-wrapper">
<p>All fields marked with an asterisk (*) are required.</p>
<h3>Contact Info</h3>
<div class="form-wrapper__field"><label class="form-wrapper__label" for="PFX-your-name">First Name <span class="form-wrapper__required">*</span></label>
[text* your-name id:PFX-your-name autocomplete:given-name]
</div>
<div class="form-wrapper__field"><label class="form-wrapper__label" for="PFX-last-name">Last Name <span class="form-wrapper__required">*</span></label>
[text* last-name id:PFX-last-name autocomplete:family-name]
</div>
<div class="form-wrapper__field"><label class="form-wrapper__label" for="PFX-your-email">Email <span class="form-wrapper__required">*</span></label>
[email* your-email id:PFX-your-email autocomplete:email]
</div>
<div class="form-wrapper__field"><label class="form-wrapper__label" for="PFX-phone">Phone</label>
[tel phone id:PFX-phone autocomplete:tel]
</div>
<h3>Message</h3>
<div class="form-wrapper__field full"><label class="form-wrapper__label" for="PFX-your-message">Comments</label>
[textarea your-message id:PFX-your-message]
</div>
<div class="form-wrapper__field full">[submit "Submit"]</div>
</div>
```
- `PFX` = prefijo corto del sitio + id o slug del form (`ww-2764`, `ww-service`); único por form, así los `id` no chocan.
- Secciones con `<h3>`.
- Requerido → `*` en el tag **y** `<span class="form-wrapper__required">*</span>`. Opcional → ninguno.
- `full` (ancho completo): textarea, checkbox, radio largos, acceptance, submit.
- Nombres de campo: los de la lista de abajo (ver "Nombres de campo estándar"). Los que no están en la lista, en kebab-case (`your-message`, `comments`).
- **Nombres prohibidos**: los reservados de WordPress (`year`, `name`, `day`, `month`, `m`, `p`, `page`, `author`, `cat`, `tag`, `s`, `order`, `type`, `title`, `status`, `date`, …). CF7 marca "Unavailable names … are used for form controls". Usa prefijo: `unit-year`, `vehicle-trade-year`.
- Tipos: `email*` correo, `tel` teléfono, `date`, `number`, `select … include_blank "A" "B"`, `radio … use_label_element "A" "B"`, `checkbox`, `acceptance` (consentimiento), `textarea`, `file` (siempre con el componente de "Subir archivos", abajo).
- Si el sitio ya tiene otros forms con otro formato, copia el de ese sitio.

## Subir archivos (`file`)
Todo campo de archivo usa el componente de `docs/templates/form-file-upload.html`, nunca el input nativo solo.
- Se ve como un recuadro para hacer clic o arrastrar. Cada archivo aparece como miniatura (las fotos) o tarjeta con su extensión (PDF, DOC…), con una × para quitarlo, y un contador ("3 photos ready · 1.2 MB").
- CF7 manda **un archivo por campo**, así que el componente junta todo en **un `.zip`** en el navegador y lo pone en el `[file]`. Las fotos (jpg/png/webp) antes se reducen a 1600 px en JPG; los demás archivos van tal cual. Sin plugins ni librerías.
- Límites: hasta `data-max-files` archivos (10) y **5 MB en total** (`data-max-mb="5"` y `limit:5mb` en el tag). Si se pasa, avisa en rojo y no adjunta. El botón Submit se desactiva mientras prepara las fotos.
- En iPhone las fotos HEIC llegan como JPG (el `accept` no incluye HEIC y el teléfono las convierte).
- Navegador muy viejo (sin `DataTransfer`): se ve el `[file]` normal de un solo archivo; por eso `filetypes` lleva `zip` **y** los formatos sueltos.
- Cómo agregarlo:
  1. El bloque `FIELD` de la plantilla va donde va el campo (normalmente antes del textarea), en **una sola línea**: CF7 mete `<p>`/`<br>` en los saltos. Reemplaza los `{{…}}`; la cabecera de la plantilla dice qué `accept`/`filetypes` usar para fotos o documentos.
  2. El `<style>` y el `<script>` de la plantilla van **una vez** al final de `form.html` (sirven para todos los campos de archivo del form).
  3. `mail.json` → `"attachments": "[nombre-del-campo]"`. En `mail-2.json` (al cliente) no.
- Nombre del campo en kebab-case según lo que pide: `trade-photos`, `unit-photos`, `resume`, `documents`. Opcional, salvo que pidan que sea requerido (`file*`).
- No metas `&`, `&&` ni `<` en el script (WordPress/CF7 los cambian y deja de funcionar). Si lo cambias, cámbialo también en la plantilla.
- Para probarlo antes de entregar: pon tu correo en `recipient` de `mail.json`, sube el form, envíalo con varias fotos y revisa que llegue el `.zip`. Luego regresa `recipient` a como estaba.

## mail.json
```json
{
  "active": true,
  "subject": "[_site_title] — Form Title",
  "sender": "[_site_title] <website@HOST-DEL-SITIO>",
  "recipient": "[_site_admin_email]",
  "body": "Contact Info\nFirst Name — [your-name]\nLast Name — [last-name]\nEmail — [your-email]\nPhone — [phone]\n\nMessage\nComments — [your-message]\n\nSent from [_site_title] ([_site_url]).",
  "additional_headers": "Reply-To: [your-email]",
  "attachments": "",
  "use_html": false,
  "exclude_blank": true
}
```
- Cuerpo agrupado igual que el form: título de sección, luego `Label — [campo]`.
- **Todo campo del form aparece en el mail y viceversa.** Si cambias un label en el form, cámbialo también en el mail.
- `sender` con el dominio del propio sitio (si no, el correo cae en spam). `recipient` = el correo que dé el cliente, o `[_site_admin_email]`.
- El campo `your-email` siempre es obligatorio (`email*`): el `Reply-To: [your-email]` no se quita, y si el campo es opcional CF7 marca "Invalid mailbox syntax is used in the Reply-To field". Aunque el form original lo tenga opcional.

## Nombres de campo estándar
Todo form CF7 usa **estos nombres** para el campo que corresponda. No hay que agregarlos todos: si el form no tiene ese dato, no se agrega; pero si tiene (o se le agrega) un campo que es uno de estos, va con este nombre exacto.

| Dato | Nombre |
|---|---|
| Nombre / apellido | `your-name` (First Name), `last-name` |
| Email | `your-email` |
| Teléfonos | `phone`, `your-phone`, `alternate-phone`, `cell-phone`, `mobile-phone`, `work-phone`, `workphone`, `cellphone`, `residence-phone` |
| Cómo contactarlo | `contact-method` |
| Dirección | `address`, `address1`, `address2`, `city`, `state`, `province`, `zip-code`, `postal-code`, `country` |
| Datos personales | `birthdate`, `gender` |
| Tipo de prospecto | `prospect-type`, `source-prospect-type` |
| Unidad de interés | `unit-name`, `unit-make`, `unit-model`, `unit-year`, `unit-stock`, `unit-price`, `unit-type`, `vin` |
| Compra | `purchase-timeframe`, `when-will-you-purchase`, `primary-use`, `preferred-sales`, `purchased-here` |
| Trade-in | `vehicle-trade-year`, `vehicle-trade-make`, `vehicle-trade-model`, `vehicle-trade-odometer`, `vehicle-trade-color`, `vehicle-trade-payoff`, `vehicle-trade-accessories`, `vehicle-trade-comments`, `trade-status` |
| Financiamiento | `primary-applicant-first-name`, `primary-applicant-last-name`, `secondary-applicant-first-name`, `secondary-applicant-last-name` |
| Servicio / partes | `service-type`, `user-reported-odometer`, `parts-number`, `parts-needed` |
| Tienda | `location`, `nearest-store` |

- Ejemplos: año/marca/modelo del vehículo que quiere → `unit-year`, `unit-make`, `unit-model`; millaje del vehículo a servicio → `user-reported-odometer`; millaje del trade-in → `vehicle-trade-odometer`; partes que necesita → `parts-needed`.
- Al actualizar un form existente, los campos que correspondan a la lista se renombran a ella (`veh-make` → `unit-make`, `zipcode` → `zip-code`) y se actualiza su `mail.json` si los nombra (`[all-fields]` no cambia).

## Shortcode en la página
- Form nuevo (todavía sin id): `[contact-form-7 title="Form Title"]`. El `title` debe ser **exactamente** el que WP Sync le pondrá: el nombre de la carpeta en Title Case (`refer-a-friend` → "Refer A Friend", `sea-doo-info-request` → "Sea Doo Info Request"; los guiones se vuelven espacios).
- Cuando el usuario lo sube, WP Sync muestra el id (también queda en `.wpsync/state.json` → `items["forms/<slug>/form.html"].id`, ej. `2951:form`) → cambiar a `[contact-form-7 id="2951" title="Form Title"]` y volver a subir la página.
- Va dentro del grupo `internal-shortcode-v2` (ver [[bloques-gutenberg]]), precedido de un `h2`.
- **Página en modo custom**: el mismo wrapper va dentro del `wp:html` para que tome el estilo global de `.form-wrapper`:
  ```html
  <div class="wp-block-group internal-shortcode-v2 mi-form"><div class="internal-page__shortcode">[contact-form-7 id="…" title="…"]</div></div>
  ```
  y en el `<style>` de la página: `.mi-form { padding: 0 }` (el CSS adicional pone `padding-bottom` a todo `.wp-block-group`), `.mi-form .internal-page__shortcode { margin: 0 }` y `.mi-form .form-wrapper__field p { text-align: left }` (el tema centra los `<p>` en móvil). Sácalo de cualquier contenedor con estilos propios de títulos/párrafos de la página.

## Forms embebidos de Zoho → CF7
- La página pública del form (`https://forms.zohopublic.com/<cuenta>/form/<Nombre>/formperma/<id>`) se puede descargar con un script.
- Campos: `[elname=livefield-elem]` con `compname`, `mandatory="true"` (requerido), `fldtype` (1 text, 2 textarea, 3 number, 5 date, 7 name → first/last, 8 address → street/city/state/zip, 9 email, 11 phone, 12 select, 14 checkbox, 18 casilla tipo "acepto", 19 file, 25 firma, 34 términos, 52 heading). Label en `label.fieldlabel`; título y descripción en `.headerCont h2` / `.zfDesText`. Ignora `Grid*` y `Divider*` (solo layout).
- Forms con los mismos campos en varias páginas → **un solo** form CF7; el asunto del mail con `[_post_title]` para saber de qué página vino.
- Firma (pad para dibujar) no existe en CF7 → `[text* signature]` "Signature (type your full name)" + `[date* signature-date]`.
- Contratos/términos → texto dentro de `<div class="form-wrapper__terms">` (caja con scroll en el CSS de la página) + `[acceptance …] Acepto … [/acceptance]`.
- "Stay in the loop" / newsletter → `[acceptance nombre optional] texto [/acceptance]`.
- Opciones con comillas rectas (`"In & Out"`) → comillas tipográficas; CF7 no acepta `"` dentro de una opción.
- Adjuntos (`file`) también en `attachments` del mail.

## Estandarizar un form existente
- No cambies los nombres de campo, **salvo** para pasarlos a los de "Nombres de campo estándar" (y entonces actualiza el mail).
- Solo arregla markup, labels, secciones y mail al estándar. Di al usuario qué cambiaste.

## Textos de dealers de botes / motos / etc.
Adapta los labels al giro: "Vehicle" → "Boat" en dealers de botes. En botes el número de serie es **HIN** (no VIN), pero no lo cambies sin que lo pidan.
