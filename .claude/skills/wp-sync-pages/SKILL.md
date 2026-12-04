---
name: wp-sync-pages
description: Migrate (one page or a whole list of URLs) or build WordPress pages and Contact Form 7 forms as local WP Sync files (pages/*.html, forms/<slug>/*). Use when asked to scrape/copy a page from another website into a WP Sync site folder, create a new page in the site's style, or create/standardize a CF7 form (form.html, mail.json, mail-2.json, messages.json, settings.txt). Works on local files only; the user uploads with the WP Sync VS Code extension.
---

# WP Sync — migrar / crear páginas y formularios

`VAULT` = la raíz de este vault (`../../` desde esta skill). Todas las rutas de aquí son relativas a esa carpeta.

**Antes de empezar lee `VAULT/AGENTS.md`** (reglas que siempre aplican: no escribir en el sitio, no inventar texto, etc.).

## Flujo

### 1. Conoce el sitio
- Trabajas en la carpeta de un sitio WP Sync (tiene `.wpsync/`). Lee `.wpsync/config.json` → `site`.
- Lee 2–3 páginas de `pages/` (y `pages/reference-page.html` si existe) y 1 form de `forms/`. Lo que hace ese sitio manda sobre las plantillas.
- Lee `VAULT/notas/paginas.md`. Elige modo **bloques** o **custom**; si dudas, pregunta.

### 2. Scrapea la página origen
- **Varias páginas (o un sitio completo): usa el flujo de `VAULT/notas/migracion.md`** (script `site-scrape` → plan → adaptar). No las scrapees a mano una por una.
- Una sola página: puedes usar el mismo script con `--only`, o WebFetch; si está bloqueada (Cloudflare), curl con User-Agent de navegador o Playwright con Chrome real.
- Solo el contenido principal (sin header, nav, footer, sidebars, banners de cookies, chats).
- Guarda: h1, headings en orden, párrafos, listas, tablas, links, botones, imágenes (+alt), videos/mapas, formularios (campos, labels, requeridos, opciones).
- Links internos del sitio viejo → rutas relativas del nuevo. Si la página destino no existe, déjala y avísalo.

### 3. Imágenes y archivos
- Descárgalas a `<sitio>/media/` con nombres kebab-case. No bajes logos/íconos del tema viejo.
- En la página apunta a `/wp-content/uploads/AAAA/MM/<archivo>` (año/mes actual). WP Sync las convierte a WebP y corrige las rutas al subirlas (`VAULT/notas/wp-sync.md`).
- Videos > 10 MB: no los bajes, avisa.

### 4. Arma la página
- Plantilla: `VAULT/templates/page-blocks.html` o `VAULT/templates/page-custom.html`.
- Bloques: markup exacto de `VAULT/notas/bloques-gutenberg.md`.
- CSS/JS: `VAULT/notas/css-js.md` (jQuery para scripts; Swiper solo preguntando; sin `&` en scripts).
- Archivo `pages/<slug>.html` (hija: `pages/<padre>/<hija>.html`). Sin `{{PLACEHOLDERS}}` sobrantes.

### 5. Formulario (si la página tiene uno)
- Sigue `VAULT/notas/formularios.md` y copia `VAULT/templates/form/` a `forms/<slug>/` (los 5 archivos).
- En la página: `[contact-form-7 title="<Título>"]` hasta que exista el id.

### 6. Revisa antes de entregar
- Custom: el archivo es **idéntico** a `page-custom.html` salvo el texto del h1 y lo de dentro del `wp:html`.
- Bloques: wrapper y heading iguales a la página de referencia del sitio; los cambios (layout, clases, `<style>`) están solo en el contenido y en el `wp:html` de estilos antes del grupo.
- Cada `<!-- wp:x {json} -->` tiene su cierre y sus clases coinciden con el HTML.
- Todo campo del form está en `mail.json` y viceversa; los `.json` son JSON válido.
- No quedó `&&` en ningún `<script>`; los `&` en atributos van como `&amp;`.

### 7. Reporte (en español, breve)
- Archivos creados y modo usado.
- Orden para subir: **medios** (WP Sync → Subir medios) → **form** (`form.html`) → **página** (padre antes que hija) → cambiar el shortcode al id real.
- Lo que no se pudo copiar (iframes, scripts, páginas faltantes, videos grandes).
