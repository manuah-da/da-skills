# WordPress bulk posts

Carpeta portátil para descargar los artículos de un blog y dejarlos listos para subir como **Posts** de WordPress con la extensión **WP Sync**. Requiere Node.js 20 o superior. No contiene credenciales ni contenido de clientes.

## Cómo se reparte el trabajo

1. **La herramienta descarga** (`prepare.cjs`): recorre el blog con su paginación y deja **una carpeta por post**.
2. **La IA estructura**: escribe `site-<cliente>/adapter.cjs` y `config.json` según el layout de origen, y revisa el resultado.
3. **El usuario sube con WP Sync**: clic derecho en `posts/` → **Subir carpeta al sitio**. La extensión pregunta borrador o publicado y la categoría. Usa el sitio, usuario y contraseña de aplicación que ya tiene guardados.

## Qué hace la IA en cada sitio

La IA estudia el listado de blogs, su paginación y varios artículos. Después copia `site.example/` a `site-<cliente>/`, cambia `config.json` y escribe `adapter.cjs`. El script general `prepare.cjs` no necesita cambios.

La IA debe comprobar:

1. Todas las URLs de artículos, incluida la paginación, sin duplicados. `discover` devuelve esas URLs; también se pueden poner en `sourceUrls` de `config.json`.
2. Título, slug, fecha original, extracto, categoría y contenido completo de cada artículo. `extract` devuelve `title` y `bodyHtml`. Puede devolver también `slug`, `date`, `excerpt`, `categories`, `featuredImageUrl` y `featuredAlt`.
3. Encabezados, párrafos, listas, tablas, imágenes y pies de foto. El selector de contenido debe excluir header, footer, navegación, anuncios y formularios del sitio de origen.
4. Enlaces hacia páginas reales del WordPress destino. `mapLink` devuelve la URL nueva o `null` para conservar solo el texto. Revisar también los enlaces entre artículos usando sus slugs finales.
5. Un artículo de muestra antes del lote completo.

`prepare.cjs` convierte el `bodyHtml` a bloques de Gutenberg y descarga las imágenes en WebP. Si un layout requiere bloques hechos a mano, `extract` puede devolver `blocksHtml`. En ese caso, la IA debe dejar mapeados los enlaces dentro de ese HTML; el preparador localiza sus imágenes.

Si el listado se renderiza con JavaScript, el adaptador puede implementar `fetchHtml` con un navegador, o la IA puede poner las URLs en `sourceUrls`. Cualquier dependencia adicional del adaptador se agrega a `package.json`.

## Resultado

`contentDir` en `config.json` apunta a la carpeta `posts/` del sitio de WP Sync, relativa a `config.json`. Por ejemplo: `../../../Mi Sitio/stg/posts`.

```text
<Sitio>/stg/posts/
  slug-del-articulo/
    index.html        contenido en bloques (imágenes como src="assets/image-01.webp")
    post.json         title, date, excerpt, categories, featured, featuredAlt
    assets/
      featured.webp
      image-01.webp
```

- `categories` son slugs de categorías que deben existir en el WordPress destino; por defecto, `categorySlugs` de `config.json`.
- `date` usa el formato local de WordPress, por ejemplo `2026-01-02T10:00:00`.
- `manifest.json`, junto a `config.json`, resume lo preparado: slugs, títulos e imágenes.
- Los posts que WP Sync ya ligó al sitio (están en su `.wpsync/state.json`) no se sobrescriben al volver a correr la herramienta.

## Uso

El ejemplo incluido funciona sin conexión:

```powershell
cd wp-post-bulk
npm install
node prepare.cjs --config=site.example/config.json
```

Para un sitio real, una vez que la IA haya creado `site-<cliente>/config.json` y `adapter.cjs`:

```powershell
node prepare.cjs --config=site-<cliente>/config.json
```

Luego, en VS Code, se hace clic derecho en la carpeta `posts/` del sitio (o en la de un solo post para probar) y se elige **Subir carpeta al sitio**. Las reglas de subida están en `docs/notas/wp-sync.md` → Posts.
