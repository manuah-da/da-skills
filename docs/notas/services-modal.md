# Página de servicios con modal de detalles

Patrón para una página de **Services**: tarjetas con ícono y botones, y un modal que muestra el detalle de cada servicio. El contenido del modal se edita en Gutenberg (bloques Details), no en el código.

Implementación de referencia: `pages/services.html` del sitio Eberlin Boats (viene del template "services" de datemplates).

## Estructura (modo bloques, no usa template-html)
```
wp:group "internal-v2 services"
├─ wp:group "internal-page__heading" > wp:group "text" > h1 "internal-page__title"
├─ wp:group "internal-page__content container" > "container-gutenberg" > "text" > "services__grid"
│    └─ por servicio: wp:group tagName article "services__card"
│         ├─ wp:heading "services__card-title"            ← el título EXACTO del servicio
│         └─ wp:group "services__card-body"
│              ├─ wp:image "services__visual"              ← ícono del servicio
│              └─ wp:buttons "services__actions"
│                   ├─ wp:button "services__button services__button--details"  href="#service-details-<slug>"
│                   └─ wp:button "services__button"  (Request Information, sin href)
├─ wp:group "services-modal-sources" (metadata name "Service Modal Content Library"; oculto por CSS)
│    └─ por servicio con detalle: wp:details "services-modal-source"
│         ├─ <summary> = mismo texto que el título de la tarjeta
│         └─ contenido: p "services-modal__paragraph", group "services-modal__section" (h3 + p o
│            wp:list "services-modal__list"), opcional p "services-modal-source__phone" con link tel:
└─ wp:html: markup del modal (#service-details-modal) + <script> + <style>
```

## Cómo funciona el script
- Busca el Details cuyo `summary` coincide (normalizado) con el título de la tarjeta y lo copia al modal.
- Abre con el botón "Service Details" o con el hash `#service-details-<slug>`; cierra con la X, el fondo, "Close" o Esc; mantiene el foco dentro del modal.
- Los botones que no son "Service Details" pierden el `href` y reciben `modal-link cf7-<ID>`: el modal de formularios de la plataforma abre el form CF7 con ese id **numérico** (el de `.wpsync/state.json`, ej. Service Appointment `36`).

## Al adaptarlo a otro sitio
- Colores con `var(--main-color)` y un tono oscuro `color-mix(in srgb, var(--main-color) 70%, #000)`; fuentes del sitio.
- Script **sin `&`**: `&&` → `if` anidados; `/&/g` → `/\x26/g` (ver [[css-js]]).
- Teléfono, nombre del dealer (eyebrow del modal) y teléfono por defecto del script → los del sitio.
- Solo pon el botón "Service Details" en servicios que tengan descripción (si no, abre un modal vacío). El texto del detalle va tal cual del sitio viejo.
- Tema clásico (OceanWP): cada grupo se envuelve en `div.wp-block-group__inner-container`, por eso el CSS usa `.services__grid>div` y `.services__card-body>div`.
- El CSS adicional pone `padding-bottom` a todo `.wp-block-group` → en el `<style>` de la página: `.wp-block-group.internal-v2.services .wp-block-group { padding-bottom: 0 }`.
- Íconos: si el sitio viejo los tiene, úsalos (descargados a `media/` como `service-icon-<slug>.png`).
