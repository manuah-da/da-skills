# Páginas internas

## Estructura (wrapper del sitio)
Todas las páginas internas usan el mismo esqueleto (`docs/templates/page-blocks.html`, `docs/templates/page-custom.html`):

```
wp:group  "internal-v2" (metadata name "InternalPage", patternName core/block/594)   ← NO TOCAR
├─ wp:columns "internal-page__heading"                                               ← NO TOCAR
│   └─ wp:column → h1 "internal-page__title" (+ banner si el sitio lo usa)            ← solo cambia el texto del h1
├─ wp:columns "internal-page__content container"                                     ← NO TOCAR
│   └─ wp:column "text"                                                              ← NO TOCAR
│        {{CONTENT_BLOCKS}} / {{CUSTOM_HTML}}                                         ← AQUÍ va TODO el contenido
└─ (solo custom) wp:column "internal-page__cta-row container" → botón Contact Us     ← cambiar texto/link si aplica
```

### Modo custom (`docs/templates/page-custom.html`): plantilla FIJA
- Del archivo solo cambian dos cosas: el **texto del h1** (`{{PAGE_TITLE}}`) y **lo que va entre `<!-- wp:html -->` y `<!-- /wp:html -->`** (`{{CUSTOM_HTML}}`). Ahí se agrega o quita todo: HTML, `<style>`, `<script>`.
- Todo lo demás se queda **idéntico**: grupo y sus clases (`internal-v2 wickham-page-template`), `patternName`, heading centrado, columnas y la fila del botón **Contact Us**. No se agregan clases ni bloques fuera del `wp:html`.
- Como no se puede agregar clase al grupo, el CSS se limita a un div propio dentro del `wp:html`: `<div class="specials-page">…</div>` y selectores `.specials-page …`.

### Modo bloques: la estructura del PROYECTO, flexible
- La base es una **página del propio sitio** (`pages/reference-page.html` o una página interna existente): copia su wrapper y su heading tal cual (p. ej. Water Werks lleva imagen banner bajo el h1 y no tiene `patternName`). `templates/page-blocks.html` (= tu `template-block-editor.html`) es solo el respaldo si el sitio no tiene páginas.
- El h1 de la columna heading es el único h1; el contenido va dentro de la columna `text` (títulos desde `h2`).
- Aquí **sí se puede** modificar el layout y agregar estilo:
  - columnas, grupos, grids (`"layout":{"type":"grid"}`), botones, galerías, etc. con bloques nativos;
  - clases propias en los bloques (en el comentario **y** en el HTML), también en el grupo `internal-v2` (`"className":"internal-v2 inventory-v1"`);
  - un `wp:html` **solo con `<style>`** antes del grupo `InternalPage` (como en `template-block-editor.html`).
- El contenido debe seguir siendo editable por el cliente: textos e imágenes van en bloques nativos, no en `wp:html` (solo lo que no existe como bloque, p. ej. el iframe de un mapa).
- El formulario (h2 + grupo `internal-shortcode-v2`) va dentro de la columna `text`, al final.
- Markup exacto en [[bloques-gutenberg]]. El JSON del comentario y las clases del HTML deben coincidir, si no el editor dice "This block contains unexpected or invalid content".

## ¿Cuál modo?
- **Bloques (por defecto)**: el cliente puede editar visualmente. Si solo hace falta algo de estilo o un layout distinto, sigue siendo bloques (clases + `<style>`).
- **Custom**: cuando el diseño no se puede con bloques nativos (sliders, tabs, layouts muy especiales) o lo pide el usuario. Reglas de CSS/JS en [[css-js]].

Si no está claro cuál usar, pregunta: "¿Block editor o HTML custom?".

## Reglas de layout
- Texto + imagen → `wp:columns` (columna de texto + columna de imagen) para no dejar huecos. Si la imagen es vertical, mete más párrafos en la columna de texto hasta igualar la altura.
- 3+ imágenes seguidas → columnas o galería.
- Listas largas de links → clase `three-cols-list` si el sitio la tiene.
- CTAs → `wp:buttons`.
- Imágenes: clase `rounded-image` si el sitio la usa; `alt` descriptivo siempre (vacío solo si es decorativa).
- Teléfonos `tel:+1XXXXXXXXXX`, emails `mailto:`, links externos `target="_blank" rel="noopener"`, links internos relativos (`/contact-us/`).
- Direcciones: link a Google Maps (`target="_blank" rel="noreferrer noopener"`).
- En atributos `href`/`src` dentro del HTML, `&` se escribe `&amp;`.

## Archivos
- `pages/<slug>.html`; hija: `pages/<padre>/<hija>.html`.
- Imágenes nuevas → `media/` del sitio, nombre kebab-case, y en la página `/wp-content/uploads/AAAA/MM/<archivo>` (año/mes actual). Ver [[wp-sync]].
