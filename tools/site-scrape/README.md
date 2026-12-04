# site-scrape

Baja el **contenido** de una lista de páginas (sin header, footer, menú, sidebar ni avisos de cookies) y lo deja listo para que una IA lo adapte al estilo de nuestros sitios. Solo lee páginas públicas; **nunca escribe en WordPress**.

Requiere Node 20+. La primera vez: `npm install`.

## Uso
1. Crea `urls.txt` con una URL por línea (`#` = comentario). Duplicados se ignoran.
2. Corre:
   ```powershell
   node scrape.cjs --urls=urls.txt --out=scrape
   ```
   Opciones:
   - `--content="#main .entry"`: selector del contenido si el automático agarra de más o de menos.
   - `--remove=".promo, .reviews"`: quitar bloques extra.
   - `--only=<slug>`: solo una página, para probar.
   - `--delay=400`: ms entre páginas.
   - `--html=export.json`: usar el HTML ya guardado desde un navegador normal (`[{ "url": "...", "html": "..." }]`) en vez de descargar las páginas. Para sitios que bloquean scripts ("Verifying your connection…" / 403). Las URLs del export deben ser las mismas de `urls.txt`; las imágenes se siguen descargando.

## Qué genera
```
scrape/
  inventario.md          resumen: páginas, palabras, imágenes, forms, embeds, links rotos, avisos
  forms.json             forms distintos (el mismo form en 10 páginas = 1 entrada) con sus campos
  media.json             cada imagen: archivo, alt, en qué páginas sale
  media/                 imágenes descargadas una sola vez (la más grande del srcset)
  pages/<padre>/<slug>/
    content.html         HTML limpio: h1–h6, p, listas, tablas, links, img (sin clases ni estilos)
    page.json            url, título, h1, meta description, imágenes, forms, embeds, links
```

Marcadores dentro de `content.html`:
- `[[FORM form-1]]` = ahí iba un formulario (detalle en `page.json` → `forms`).
- `[[EMBED video|map|other <url>]]` = un iframe.
- `[[BACKGROUND media/x.jpg]]` = una imagen de fondo (CSS) de esa sección.

Los links internos quedan como rutas relativas (`/service/`). Las páginas hijas salen de la ruta de la URL (`/service/oil-change/` → padre `service`).

## Después
La IA lee `scrape/` y arma las páginas y forms en la carpeta WP Sync del sitio (ver el vault `da-content`, `notas/migracion.md`). Se suben desde VS Code con WP Sync.

## Test
`npm test`: levanta un sitio falso en localhost y comprueba la limpieza, las imágenes, los forms y el inventario.
