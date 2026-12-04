# Migrar un sitio (muchas páginas)

Flujo: **script scrapea → IA adapta → usuario sube con WP Sync (VS Code)**.

```
urls.txt ──► site-scrape ──► scrape/ (contenido limpio, imágenes, forms)
                                  │
                         IA adapta a nuestro estilo
                                  ▼
             carpeta WP Sync del sitio: pages/, forms/, media/
                                  │
                   usuario: WP Sync → Subir medios / Subir todos los cambios
```

- Páginas: herramienta `tools/site-scrape/` de este repo (ver su `README.md`).
- Blog completo (posts con fecha, categoría, imagen destacada): [[posts-bulk]]. Si son pocos posts, también sirve este flujo dejándolos en `posts/`.

## 1. Scrape (script, sin IA)
```powershell
cd tools\site-scrape
node scrape.cjs --urls=urls.txt --out="<carpeta del sitio>\_scrape"
```
- Primero prueba con `--only=<slug>` y abre su `content.html`: si trae de más (banners, reviews) o de menos, ajusta `--content` / `--remove` y repite.
- Lee `inventario.md`: total de páginas, forms distintos, links a páginas que faltan, errores.
- `_scrape/` es material de trabajo: WP Sync lo ignora porque no es una carpeta de tipo (no se sube). Bórralo al terminar.

### Sitios que bloquean scripts (403 / "Verifying your connection…" / Cloudflare)
- **No** se esquiva la protección (nada de fingir navegador, ni pedir el origen alterno con curl).
- Se saca el HTML **una vez** desde un navegador normal: un script en la consola que hace `fetch` de cada URL (mismo dominio) y descarga un solo `export.json` con `[{ "url", "html" }]`. Luego:
  ```powershell
  node scrape.cjs --urls=urls.txt --html=export.json --out="<sitio>\_scrape" --content="main#main-content"
  ```
- Las imágenes sí se descargan normal (los CDN no bloquean).
- No revisar las páginas una por una en el navegador: para eso es `site-scrape`.

### Shopify
- Contenido: `--content="main#main-content"`. Sin eso, en páginas que solo tienen un form o un iframe el detector agarra la barra de anuncios y JSON-LD.
- Se quitan solos o hay que quitar: `product-card` (precios dinámicos → botón a `/inventory`), `countdown-timer`, `deferred-media` (video de fondo → usar su imagen de portada), botones de carrusel, `<script type="application/ld+json">`.
- Imágenes: `https://cdn.shopify.com/s/files/1/<id-tienda>/files/<archivo>?width=1920` (la tienda también las sirve en `/cdn/shop/files/…`). Con `?width=` los **HEIC** llegan como JPG. Los **SVG** → PNG con sharp (WordPress no acepta SVG). BMP también lo convierte el CDN.
- Forms: suelen ser **iframes de Zoho Forms** (`forms.zohopublic.com/...`) → ver [[formularios]] "Forms embebidos de Zoho".
- Blog: [[posts-bulk]] (caso Shopify + Bloggle).

### Rediseñar o corregir páginas ya subidas
- Después de subir, WordPress normaliza el archivo: **no regeneres todas** las páginas con el generador (pisarías esos cambios y las rutas `.webp`).
- Para una página: reemplaza solo lo que hay dentro del `wp:html` (lee los textos del archivo actual para no reescribirlos) o regenera solo esa (`--only=<slug>`). Respalda antes.

### QA cuando el stg bloquea curl
- Preview local mínimo: el HTML de la página dentro de `body.page #main #content .entry`, con `css/additional.css` del sitio y las imágenes de `media/` → captura con Chrome headless (escritorio y 375 px). Las fuentes del tema no cargan; sirve para layout. Hazlo **antes** de subir medios: después `media/` queda vacía (ver [[wp-sync]]).

## 2. Plan (IA, antes de escribir páginas)
Con `inventario.md` y `forms.json` presenta al usuario una tabla corta y espera su OK:

| Página | Modo | Form | Notas |
|---|---|---|---|
| about-us | bloques | — | |
| service/oil-change | bloques | service-request | hija de service |
| specials | custom | — | grid de cards |

- **Forms**: uno por cada entrada de `forms.json` (no por página). Si el sitio ya tiene uno equivalente en `forms/`, reúsalo. Nombre propuesto en kebab-case.
- **Embeds de proveedores** (inventario, financiamiento, iframes raros): no se recrean; pregunta.
- Páginas hijas: el padre va primero.

## 3. Adaptar (IA)
Para cada página, en orden, siguiendo [[paginas]], [[bloques-gutenberg]], [[css-js]], [[formularios]]:
1. Lee `_scrape/pages/<ruta>/content.html` + `page.json`.
2. Escribe `pages/<ruta>.html` con la plantilla del modo elegido. Texto **tal cual**; el `h1` del scrape es el título.
3. Imágenes: copia de `_scrape/media/` a `media/` del sitio solo las que usa; en la página `/wp-content/uploads/AAAA/MM/<archivo>`. `alt` de `page.json` (si está vacío y no es decorativa, escribe uno).
4. `[[FORM form-N]]` → heading + grupo `internal-shortcode-v2` con `[contact-form-7 title="<Título del form>"]`.
5. `[[EMBED video …]]` → bloque embed de YouTube/Vimeo; `[[EMBED map …]]` → `wp:html` con iframe; `[[BACKGROUND …]]` → normalmente se ignora (o imagen en columnas si aporta).
6. Layout: texto + imagen en columnas, sin huecos (ver [[paginas]]).
7. Links a inventario del sitio viejo (`/--inventory?category=atv`, `?make=polaris`, etc.) → `/inventory/` **sin filtros** (los filtros los configura el usuario). Excepción: si la tarjeta o el menú da un link con filtro explícito, cópialo tal cual.
8. Lleva una lista de avance (página → hecha) para poder seguir si se corta la sesión: `_scrape/avance.md`.

Forms: por cada form del plan crea `forms/<slug>/` con los 5 archivos ([[formularios]]), labels del form original, nombres de campo estándar.

## 4. Revisar (IA)
- Ningún `[[FORM`, `[[EMBED`, `[[BACKGROUND` ni `{{` sobrante en `pages/`.
- Bloques bien cerrados; clases del comentario = clases del HTML.
- Campos de cada form = mail.json.
- Sin `&&` en scripts.
- Reporte: páginas hechas, forms creados, links a páginas inexistentes, lo que quedó pendiente.

## 5. Subir (usuario, VS Code)
1. **WP Sync → Subir medios** (carpeta `media/`): convierte a WebP, corrige las rutas en las páginas y manda a la papelera lo que ya quedó en la biblioteca (`media/` queda vacía).
2. **Subir todos los cambios**: crea forms y páginas (borrador). Padres antes que hijas: si una hija falla, vuelve a subir.
3. Cambia los shortcodes `title="…"` por el `id` que mostró WP Sync (la IA puede hacerlo si le pasas los ids) y sube de nuevo.
4. Revisa en el sitio y publica.
