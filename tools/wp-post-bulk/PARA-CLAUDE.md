# Contexto para Claude: `wp-post-bulk`

Esta carpeta es una herramienta portátil para migrar artículos de distintos sitios web a WordPress como **Posts (entradas)**, no como Pages. El layout del sitio de origen puede cambiar; la adaptación se hace en `site/adapter.cjs` y `site/config.json`. Esta carpeta no contiene los artículos originales de Wickham Tractor ni credenciales.

Lee [README.md](README.md) antes de modificar o ejecutar el proyecto.

## Archivos principales

| Archivo | Función |
| --- | --- |
| `prepare.cjs` | Descubre y extrae artículos mediante un adaptador, crea bloques de Gutenberg, descarga imágenes y las convierte a WebP. Genera las carpetas por artículo y `manifest.json`. |
| `upload.cjs` | Comprueba el lote localmente. Con `--execute`, sube medios y entradas mediante la API REST de WordPress. Usa un checkpoint para reanudar. |
| `site.example/` | Ejemplo sin conexión de configuración, adaptador y HTML de origen. |
| `README.md` | Documentación y comandos de uso. |

## Cómo preparar un sitio nuevo

1. Investiga el listado de blogs, toda su paginación y varias páginas de artículo. Identifica todas las URLs, elimina duplicados y comprueba el total esperado.
2. Copia `site.example/` a `site/`. Configura la URL HTTPS del WordPress destino, categorías existentes, estado de publicación y política para entradas existentes en `site/config.json`.
3. Adapta `site/adapter.cjs` al HTML real del origen. `discover()` debe devolver todas las URLs. `extract()` debe devolver `title` y `bodyHtml` o `blocksHtml`; agrega slug, fecha, extracto, categorías e imagen destacada cuando existan.
4. Conserva el contenido completo del artículo y sus imágenes. Excluye navegación, header, footer, anuncios y formularios ajenos al contenido. En `mapLink()`, convierte los enlaces internos a rutas reales del destino; si no existe una ruta apropiada, devuelve `null` para conservar solo el texto.
5. Prepara un artículo de muestra y revisa su HTML y sus imágenes. Luego prepara el lote completo y ejecuta la comprobación local.

Si el origen se renderiza con JavaScript, implementa `fetchHtml()` en el adaptador con un navegador o proporciona `sourceUrls` en `site/config.json`. Si requiere un diseño especial, `extract()` puede devolver `blocksHtml` ya preparado. Mantén `prepare.cjs` y `upload.cjs` generales.

## Comandos

Desde esta carpeta, en PowerShell:

```powershell
npm ci
node prepare.cjs
node upload.cjs
```

`node upload.cjs` sin `--execute` solo revisa archivos locales y no escribe en WordPress. Tras revisar el lote, puedes probar un solo post:

```powershell
$env:WP_USER = 'usuario-de-wordpress'
$env:WP_APP_PASSWORD = 'application-password'
node upload.cjs --execute --only=slug-del-articulo
```

Después, sube el lote completo:

```powershell
node upload.cjs --execute
```

Usa **solo variables de entorno** para el usuario y la Application Password. Nunca guardes credenciales en archivos del proyecto. Publica únicamente si el usuario indicó que las entradas deben quedar publicadas; `newStatus` puede ser `draft` o `publish`.

## Resultado esperado

`prepare.cjs` genera `site/manifest.json` y `site/posts/<slug>/index.html`, además de los WebP en `assets/`. Los HTML deben poder editarse en el editor de bloques de WordPress. Cada imagen local debe aparecer en el manifiesto, y las categorías deben existir en el WordPress destino.
