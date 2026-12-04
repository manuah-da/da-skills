# Migrar blog en lote (wp-post-bulk)

Herramienta para migrar **todos los artículos de un blog** de otro sitio a WordPress como **Posts (entradas)**. Para páginas y formularios sueltos usa [[paginas]] / la skill `wp-sync-pages`.

- Ubicación: `tools/wp-post-bulk` del proyecto (portátil: se copia completa a otro proyecto).
- Docs propias: `README.md` y `PARA-CLAUDE.md` de esa carpeta. Léelas antes de tocarla.
- Requiere Node 20+. Dependencias: `cheerio` (leer HTML) y `sharp` (WebP). `npm ci` la primera vez.

## Qué cambia por sitio (lo único que escribe la IA)
`prepare.cjs` y `upload.cjs` son generales: **no se modifican**. Por cada sitio:

1. Copia `site.example/` → `site/`.
2. `site/config.json`:
   | Clave | Qué es |
   |---|---|
   | `source.listingUrl` | listado del blog origen |
   | `sourceUrls` | (opcional) lista fija de URLs si el listado no se puede leer |
   | `siteUrl` | WordPress destino (https; normalmente el de stg) |
   | `categorySlugs` | categoría por defecto; **debe existir** en el destino |
   | `newStatus` | `draft` (por defecto) o `publish` solo si el usuario lo pide |
   | `existingMode` | `skip` (no duplica) o `update` (reemplaza mismo slug) |
   | `mediaPrefix` | prefijo para los nombres de imágenes |
3. `site/adapter.cjs`:
   - `discover()` → **todas** las URLs de artículos, recorriendo la paginación, sin duplicados. Comprueba el total contra lo que muestra el sitio.
   - `extract()` → `title` + `bodyHtml` (o `blocksHtml` hecho a mano para layouts especiales); además `slug`, `date` (`2026-01-02T10:00:00`), `excerpt`, `categories`, `featuredImageUrl`, `featuredAlt` cuando existan.
   - `mapLink()` → link interno del origen a la ruta real del destino, o `null` para dejar solo el texto.
   - `fetchHtml()` (opcional) si el sitio se renderiza con JavaScript.
   - El selector de contenido excluye header, footer, nav, sidebars, anuncios y formularios del sitio viejo.

## Flujo
```powershell
cd tools\wp-post-bulk
npm ci
node prepare.cjs          # genera site/posts/<slug>/index.html + assets/*.webp + manifest.json
node upload.cjs           # SOLO revisa local (rutas, bloques, WebP, slugs duplicados). No escribe.
```
1. Primero prepara **un artículo de muestra** y revisa su HTML e imágenes con el usuario.
2. Luego el lote completo + `node upload.cjs` (revisión local).
3. **Hasta aquí llega la IA.** Reporta: total de artículos, categorías usadas, links que quedaron como texto, imágenes faltantes.

## Subir (lo hace el usuario, no la IA)
`--execute` escribe en WordPress, así que lo corre el usuario (regla de [[AGENTS]]: la IA no escribe en sitios):
```powershell
$env:WP_USER = 'usuario'
$env:WP_APP_PASSWORD = 'xxxx xxxx xxxx xxxx'
node upload.cjs --execute --only=slug-de-prueba   # uno primero
node upload.cjs --execute                         # el lote
```
- Credenciales **solo** en variables de entorno, nunca en archivos.
- Si se corta, se vuelve a correr: el checkpoint (`site/.upload-state.json`) retoma donde iba.
- Un `site/` y un checkpoint distintos por cada WordPress (stg y producción no comparten).
- Después, en la carpeta WP Sync del sitio, **Traer** para tener los posts en `posts/`.

## Errores comunes
- `The operation was aborted due to timeout` (WP Engine tarda en responder subidas): volver a correr el mismo comando. Desde 2026-12-02 `upload.cjs` espera 5 min por subida (`uploadTimeoutMs`) y 2 min por petición (`requestTimeoutMs`), reintenta las lecturas, y si una subida o un post no responde busca si WordPress ya lo guardó (no duplica). El alt text pendiente se reenvía en la siguiente corrida.
- `Category does not exist on destination: <slug>` → la categoría no existe en el WordPress destino. O el usuario la crea, o se usa una que exista (`categorySlugs` y quitar `categories` del `extract()`; luego `node prepare.cjs` otra vez, las imágenes ya descargadas no se vuelven a bajar).

## Caso Shopify + Bloggle (ej. Anchor Marine)
- El sitio bloquea scripts → `site/export-from-browser.js`: se corre una vez en la consola del navegador sobre `/blogs/<blog>`, recorre listado + paginación + feed Atom (`/blogs/<blog>.atom`, trae la fecha original) y cada artículo, y descarga un JSON. El adapter lee ese JSON en `fetchHtml()` y `discover()`.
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
- Prueba primero `<blog>/wp-json/wp/v2/posts?per_page=100&_embed=wp:featuredmedia` (header `x-wp-total` = total real). Si responde, el adapter lee de ahí: sin listado, sin paginación y sin export del navegador. Ejemplo: `site-floridarvs/adapter.cjs`.
- `content.rendered` ya trae bloques renderizados: figure+figcaption (con links) → `wp:image` con `wp-element-caption`, `hr` → `wp:separator`, se quita el plugin de compartir (`.hupso-share-buttons`).
- Imagen destacada: si es la misma foto que la primera del post (`foto-1024x683.jpg`, `foto-1.jpg` = `foto.jpg`), reusar la del contenido para subirla una sola vez.
- Imágenes enlazadas desde Google Docs (`googleusercontent`) pueden dar 404: el adapter las quita y avisa en vez de tumbar el lote.
- Extracto automático ("… Continued") → vacío, que WordPress lo genere.

## Contenido
- Texto completo y tal cual; encabezados, listas, tablas, imágenes con pies de foto.
- El HTML resultante debe ser editable en el editor de bloques (ver [[bloques-gutenberg]]).
- Las reglas de CSS/JS de [[css-js]] aplican si `blocksHtml` trae estilos.
