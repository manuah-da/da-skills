# WordPress bulk posts

Carpeta portátil para preparar artículos de distintos sitios y subirlos al apartado **Posts** de WordPress. Requiere Node.js 20 o superior. Copia esta carpeta completa a otro proyecto; no contiene credenciales ni contenido de un cliente.

## Qué hace la IA en cada sitio

La IA estudia el listado de blogs, su paginación y varios artículos. Después copia `site.example/` a `site/`, cambia `site/config.json` y escribe `site/adapter.cjs` según el layout de origen. Los scripts generales `prepare.cjs` y `upload.cjs` no necesitan cambios.

La IA debe comprobar:

1. Todas las URLs de artículos, incluida la paginación, sin duplicados. `discover` devuelve esas URLs; también se pueden poner en `sourceUrls` de `config.json`.
2. Título, slug, fecha original, extracto, categoría y contenido completo de cada artículo. `extract` devuelve `title` y `bodyHtml`; puede devolver `slug`, `date`, `excerpt`, `categories`, `featuredImageUrl` y `featuredAlt`.
3. Encabezados, párrafos, listas, tablas, imágenes y pies de foto. El selector de contenido debe excluir header, footer, navegación, anuncios y formularios del sitio de origen.
4. Enlaces hacia páginas reales del WordPress destino. `mapLink` devuelve la URL nueva o `null` para conservar solo el texto. Revisar también los enlaces entre artículos usando sus slugs finales.
5. Un artículo de muestra antes de preparar y subir el lote completo. Revisar visualmente su contenido en el editor de bloques.

`prepare.cjs` convierte el `bodyHtml` a bloques de Gutenberg y descarga imágenes en WebP. Si un layout requiere bloques creados a mano, `extract` puede devolver `blocksHtml` en su lugar. En ese caso, la IA debe dejar mapeados los enlaces dentro de ese HTML; el preparador localiza sus imágenes.

Si el listado se renderiza con JavaScript, el adaptador puede implementar `fetchHtml` usando un navegador o la IA puede descubrir las URLs por otra vía y ponerlas en `sourceUrls`. Cualquier dependencia adicional del adaptador se agrega a `package.json`.

## Estructura generada

```text
wp-post-bulk/
  prepare.cjs
  upload.cjs
  site/
    config.json
    adapter.cjs
    manifest.json
    posts/
      slug-del-articulo/
        index.html
        assets/
          featured.webp
          image-01.webp
```

`manifest.json` guarda slugs, títulos, rutas de HTML e imágenes. El cargador verifica rutas, bloques, archivos WebP y slugs duplicados. `categorySlugs` es la categoría predeterminada; `categories` en cada artículo puede sustituirla. Las categorías deben existir en el WordPress destino. `date` es opcional y debe usar el formato local de WordPress, por ejemplo `2026-01-02T10:00:00`.

`existingMode: "skip"` evita duplicados al repetir una carga. `"update"` reemplaza posts con el mismo slug. `newStatus` puede ser `"draft"` o `"publish"`. El checkpoint guarda IDs para reanudar la carga; no guarda credenciales. Usa un `site/` y un checkpoint distintos para cada WordPress.

## Uso

El ejemplo incluido funciona sin conexión:

```powershell
cd wp-post-bulk
npm install
node prepare.cjs --config=site.example/config.json
node upload.cjs --config=site.example/config.json
```

Para un sitio real, una vez que la IA haya creado `site/config.json` y `site/adapter.cjs`:

```powershell
node prepare.cjs
node upload.cjs
```

La segunda orden solo revisa archivos locales; no escribe en WordPress. Cuando los artículos estén revisados, agrega el usuario y la Application Password como variables de entorno y ejecuta:

```powershell
$env:WP_USER = 'usuario-de-wordpress'
$env:WP_APP_PASSWORD = 'application-password'
node upload.cjs --execute
```

Puedes probar uno primero con `node upload.cjs --execute --only=slug-del-articulo` y luego ejecutar el lote. No pongas la contraseña en archivos del proyecto.

El cargador usa la [API REST de Posts](https://developer.wordpress.org/rest-api/reference/posts/) y [Media](https://developer.wordpress.org/rest-api/reference/media/) con [Application Passwords por HTTPS](https://developer.wordpress.org/rest-api/using-the-rest-api/authentication/).
