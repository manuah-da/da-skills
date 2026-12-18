# Contexto para Claude: `wp-post-bulk`

Esta carpeta es una herramienta portátil para migrar artículos de distintos sitios web a WordPress como **Posts (entradas)**, no como Pages. El layout del sitio de origen puede cambiar; la adaptación se hace en `site-<cliente>/adapter.cjs` y `site-<cliente>/config.json`. No contiene artículos de clientes ni credenciales: las carpetas `site-<cliente>/` se quedan en tu computadora (`.gitignore`), nunca van al repo.

Lee [README.md](README.md) antes de modificar o ejecutar el proyecto.

## Archivos principales

| Archivo | Función |
| --- | --- |
| `prepare.cjs` | Descubre y extrae artículos con el adaptador, crea bloques de Gutenberg y descarga las imágenes en WebP. Deja una carpeta por post (`index.html`, `post.json`, `assets/`) en `contentDir` y genera `manifest.json`. |
| `site.example/` | Ejemplo sin conexión de configuración, adaptador y HTML de origen. |
| `export-shopify-blog.js` | Para blogs de Shopify que bloquean scripts: se corre en la consola del navegador y descarga un JSON que lee el adaptador. |
| `README.md` | Documentación y comandos de uso. |

La subida **no** está aquí: la hace el usuario con la extensión WP Sync (clic derecho en `posts/` → Subir carpeta al sitio). Claude no sube nada.

## Cómo preparar un sitio nuevo

1. Investiga el listado de blogs, toda su paginación y varias páginas de artículo. Identifica todas las URLs, elimina duplicados y comprueba el total esperado.
2. Copia `site.example/` a `site-<cliente>/`. En `config.json` pon `contentDir` apuntando a la carpeta `posts/` del sitio de WP Sync y `categorySlugs` con una categoría que exista en el destino.
3. Adapta `adapter.cjs` al HTML real del origen. `discover()` debe devolver todas las URLs. `extract()` debe devolver `title` y `bodyHtml` o `blocksHtml`; agrega slug, fecha, extracto, categorías e imagen destacada cuando existan.
4. Conserva el contenido completo del artículo y sus imágenes. Excluye navegación, header, footer, anuncios y formularios ajenos al contenido. En `mapLink()`, convierte los enlaces internos a rutas reales del destino; si no existe una ruta apropiada, devuelve `null` para conservar solo el texto.
5. Prepara un artículo de muestra y revisa su `index.html`, `post.json` y sus imágenes. Luego prepara el lote completo.

Si el origen se renderiza con JavaScript, implementa `fetchHtml()` en el adaptador con un navegador, o pon las URLs en `sourceUrls` de `config.json`. Si requiere un diseño especial, `extract()` puede devolver `blocksHtml` ya preparado. Mantén `prepare.cjs` general.

## Comandos

Desde esta carpeta, en PowerShell:

```powershell
npm ci
node prepare.cjs --config=site-<cliente>/config.json
```

## Resultado esperado

Cada post queda en `posts/<slug>/`, con estos archivos:

- `index.html`: editable en el editor de bloques, con las imágenes como `src="assets/…"`.
- `post.json`: lleva `title`, `date`, `excerpt`, `categories` (deben existir en el destino), `featured` y `featuredAlt`.
- `assets/`: los WebP del post.

No pongas `status`: borrador o publicado se elige al subir. Reporta al usuario el total de artículos, las categorías usadas, los links que quedaron como texto y las imágenes faltantes.
