# Migrar blog en lote (wp-post-bulk + WP Sync)

Para migrar **todos los artículos de un blog** de otro sitio a WordPress como **Posts (entradas)**. Para páginas y formularios sueltos usa [[paginas]] / la skill `wp-sync-pages`.

Son 3 pasos:
1. **La herramienta descarga** (`tools/wp-post-bulk/prepare.cjs`): recorre el blog y deja **una carpeta por post** en `posts/` del sitio de WP Sync.
2. **La IA estructura** cada post: escribe el adapter del sitio y revisa el resultado (bloques, links, imágenes, `post.json`).
3. **El usuario sube con WP Sync** (clic derecho en `posts/` → Subir carpeta al sitio). Ver [[wp-sync]] → Posts.

- Docs propias de la herramienta: `README.md` y `PARA-CLAUDE.md` de esa carpeta. Léelas antes de tocarla.
- Requiere Node 20+. Dependencias: `cheerio` (leer HTML) y `sharp` (WebP). `npm ci` la primera vez.

## Resultado: una carpeta por post
```
<Sitio>/stg/posts/<slug>/
  index.html     contenido en bloques de Gutenberg (imágenes como src="assets/image-01.webp")
  post.json      { "title", "date", "excerpt", "categories": ["blog"], "featured": "assets/featured.webp", "featuredAlt" }
  assets/        featured.webp, image-01.webp…
```
- El nombre de la carpeta es el slug.
- `status` no va: borrador o publicado se elige al subir.
- `categories`: slugs (o nombres) de categorías. Si no existen en el sitio destino, al subir la extensión pide su nombre y las crea; también deja elegir otra categoría para todo el lote.
- `date` en formato local de WordPress: `2026-01-02T10:00:00`.

## Qué cambia por sitio (lo único que escribe la IA)
`prepare.cjs` es general: **no se modifica**. Por cada sitio:

1. Copia `site.example/` → `site-<cliente>/`. Las carpetas `site-<cliente>/` son de clientes: **no se suben al repo** (`.gitignore`).
2. `site-<cliente>/config.json`:
   | Clave | Qué es |
   |---|---|
   | `source.listingUrl` | listado del blog origen |
   | `sourceUrls` | (opcional) lista fija de URLs si el listado no se puede leer |
   | `contentDir` | dónde quedan las carpetas: la `posts/` del sitio de WP Sync, relativa a `config.json` (p. ej. `../../../<Sitio>/stg/posts`) |
   | `categorySlugs` | categoría por defecto que se escribe en cada `post.json` |
3. `site-<cliente>/adapter.cjs`:
   - `discover()` → **todas** las URLs de artículos, recorriendo la paginación, sin duplicados. Comprueba el total contra lo que muestra el sitio.
   - `extract()` → `title` + `bodyHtml` (o `blocksHtml` hecho a mano para layouts especiales); además `slug`, `date` (`2026-01-02T10:00:00`), `excerpt`, `categories`, `featuredImageUrl`, `featuredAlt` cuando existan.
   - `mapLink()` → link interno del origen a la ruta real del destino, o `null` para dejar solo el texto.
   - `fetchHtml()` (opcional) si el sitio se renderiza con JavaScript.
   - El selector de contenido excluye header, footer, nav, sidebars, anuncios y formularios del sitio viejo.

## Flujo
```powershell
cd tools\wp-post-bulk
npm ci
node prepare.cjs --config=site-<cliente>/config.json
```
1. Primero **un artículo de muestra** (`sourceUrls` con una URL) y revisa con el usuario su `index.html`, `post.json` e imágenes.
2. Luego el lote completo.
3. **Hasta aquí llega la IA.** Reporta: total de artículos, categorías usadas (¿existen en el sitio?), links que quedaron como texto, imágenes faltantes.
- Los posts **ya ligados** al sitio (están en `.wpsync/state.json`) no se tocan aunque se vuelva a correr `prepare.cjs`.
- Correrlo otra vez sobre un post no subido rehace su `index.html`/`post.json`. Las imágenes ya descargadas no se vuelven a bajar.

## Subir (lo hace el usuario, con WP Sync)
- Clic derecho en `posts/` → **Subir carpeta al sitio**. También puedes hacerlo sobre la carpeta de un solo post para probar uno primero.
- La extensión pregunta borrador o publicado y la categoría, sube las imágenes de `assets/` y crea cada post con fecha, extracto, categorías e imagen destacada.
- Si se corta, se vuelve a subir: lo ya creado quedó ligado y no se duplica.
- Un post que ya está en el sitio con el mismo slug y título no se crea otra vez. Otro post distinto con ese slug se sube como `<slug>-2`.
- Credenciales: las de WP Sync (almacén de VS Code). Nada en archivos.
- `La categoría no existe en el sitio`: pasa al guardar-y-subir; con **Subir** la extensión ofrece crearla (o se elige una que exista).

## Caso Shopify + Bloggle (ej. Anchor Marine)
- El sitio bloquea scripts → `export-shopify-blog.js` (cambia `BLOG` si no es `/blogs/blog`): se corre una vez en la consola del navegador sobre `/blogs/<blog>`, recorre listado + paginación + feed Atom (`/blogs/<blog>.atom`, trae la fecha original) y cada artículo, y descarga un JSON. El adapter lee ese JSON en `fetchHtml()` y `discover()`.
- Contenido en `#bloggy--article`. Bloques de Bloggle → Gutenberg (con `blocksHtml`):
  | Bloggle | Gutenberg |
  |---|---|
  | `bggle--block` (p, ul, h2…) | párrafos, listas, headings |
  | `bggle_image` (`data-src`) | `wp:image` |
  | tabla imagen + texto por fila | `wp:columns` |
  | tabla de datos | `wp:table` (1.ª fila como encabezado) |
  | `bggle_faq` | `wp:details` |
  | `bggle_summary` | `wp:list` |
  | `bggle_button` | `wp:buttons` |
  | `bggle_table-of-content`, `bggle_product-slider`, `bggle_reco_blog_posts`, `<script>` | se quitan |
- Imágenes del CDN con `?width=1600` (los originales pesan varios MB). Imagen destacada = `og:image` del artículo.

## Caso origen WordPress con API abierta (ej. Florida RVs, InteractRV)
- Prueba primero `<blog>/wp-json/wp/v2/posts?per_page=100&_embed=wp:featuredmedia` (header `x-wp-total` = total real). Si responde, el adapter lee de ahí: sin listado, sin paginación y sin export del navegador. `discover()` pide `?per_page=100&page=N&_embed=wp:featuredmedia` hasta `x-wp-totalpages` y guarda los posts; `fetchHtml()` devuelve `content.rendered`; `extract()` toma `title.rendered`, `date`, `excerpt.rendered` y `_embedded['wp:featuredmedia'][0]`.
- `content.rendered` ya trae bloques renderizados: figure+figcaption (con links) → `wp:image` con `wp-element-caption`, `hr` → `wp:separator`, se quita el plugin de compartir (`.hupso-share-buttons`).
- Imagen destacada: si es la misma foto que la primera del post (`foto-1024x683.jpg`, `foto-1.jpg` = `foto.jpg`), reusar la del contenido para subirla una sola vez.
- Imágenes enlazadas desde Google Docs (`googleusercontent`) pueden dar 404: el adapter las quita y avisa en vez de tumbar el lote.
- Extracto automático ("… Continued") → vacío, que WordPress lo genere.

## Contenido
- Texto completo y tal cual; encabezados, listas, tablas, imágenes con pies de foto.
- El HTML resultante debe ser editable en el editor de bloques (ver [[bloques-gutenberg]]).
- Las reglas de CSS/JS de [[css-js]] aplican si `blocksHtml` trae estilos.
