# WP Sync

Extensión de VS Code (repo github.com/manuah-da/wp-sync) que trae y sube contenido de WordPress con una **contraseña de aplicación** (Users → Profile → Application Passwords). Las credenciales se guardan en VS Code, nunca en archivos.

## Carpeta de un sitio
Cada sitio/entorno es una carpeta, por ejemplo `Water Werks Boat Sales/stg/`:

```
.wpsync/        config.json (url del sitio, tipos), state.json, base/ (última versión traída) — NO TOCAR
pages/          <slug>.html; páginas hijas en pages/<padre>/<hija>.html
posts/          entradas
blocks/         patrones / bloques reutilizables
forms/<slug>/   formularios CF7 (ver [[formularios]])
menus/          <menu>.json (menús clásicos)
widgets/        <área>/<widget>.html
css/            additional.css (CSS adicional del Customizer)
media/          imágenes, videos y archivos por subir
```

## Cómo funciona
- **Traer**: baja lo del sitio. Compara base / local / remoto: si solo cambió el sitio, actualiza; si cambiaron los dos, avisa conflicto.
- **Subir este archivo**: sube un archivo. Si el sitio cambió desde que lo trajiste, no lo pisa (conflicto).
- **Archivo nuevo** en `pages/`, `posts/` o `blocks/` → al subirlo se crea. El título sale del `<h1>`; las páginas se crean como **borrador**. Una hija necesita que el padre ya esté subido.
- **Borrar** un archivo local y sincronizar → lo manda a la papelera en WordPress (pide confirmación).
- **Formulario nuevo**: carpeta `forms/<slug>/` con `form.html` → al subir `form.html` se crea el form; el título sale del nombre de la carpeta (`test-drive-request` → "Test Drive Request"). Muestra el id nuevo.

## Medios (WP Sync → Subir medios)
- Se ponen en `media/` del sitio.
- Imágenes png/jpg/bmp/webp → se convierten a **WebP**, máx. **1920 px** de ancho; el original va a la papelera de Windows.
- gif y svg se suben tal cual. PDF, Word, Excel, PowerPoint, csv, txt, zip también.
- Videos (mp4, webm, mov, m4v) máx. **10 MB**; si pesan más, no se suben.
- Después de subir, reescribe en todos los `.html` las rutas `/wp-content/uploads/AAAA/MM/<archivo>` (también si apuntaban al nombre original, p. ej. `hero.png` → `hero.webp`, y también URLs absolutas `https://…/wp-content/uploads/…`). Por eso las páginas nuevas deben apuntar a `/wp-content/uploads/AAAA/MM/<archivo>` antes de subir.
- **Si en la biblioteca ya existe un medio con el mismo nombre** (slug), no lo sube: reporta "existe" y usa el que ya estaba (puede ser un `.png` viejo). Para reemplazarlo, renombra el archivo local y apunta la página a ese nombre nuevo.
- Para pasar a WebP imágenes que ya están en el sitio en png/jpg: bájalas a `media/` con un nombre nuevo, apunta la página a ese nombre y súbelas.

## WP Engine (stg)
- **429** (demasiadas peticiones): el límite es por IP y la IA comparte la IP del usuario. No hacer muchas peticiones seguidas (curl, previews que cargan imágenes del stg); si las imágenes "faltan" de repente, puede ser eso.
- **404 en caché**: si se pidió una imagen antes de subirla, WP Engine guarda el 404 un rato aunque ya exista. Prueba con `?v=123` (si da 200, es caché) → wp-admin → WP Engine → Caching → Clear all caches.
- La REST API y las páginas del stg pueden estar detrás de Cloudflare para curl; los archivos de `/wp-content/uploads/` normalmente no.

## Menús (`menus/*.json`)
- El orden del archivo es el orden del menú. Submenú = dentro de `"children": [ ]` del padre.
- Link nuevo: `{ "title": "Texto", "url": "/ruta/" }` **sin "id"** (WordPress lo asigna).
- Página: `{ "title": "", "object": "page", "object_id": 123 }` (título vacío = el de la página).
- Quitar = borrar su bloque. Nunca cambies ni copies `"id"` existentes.
- Opcional: `"target": "_blank"`, `"classes": "mi-clase"`.
- La clave `_ayuda` es solo para humanos; se ignora al comparar.

## REST API útil (solo lectura para la IA)
- `/wp-json/wp/v2/pages?slug=<slug>&context=edit` (contenido crudo con comentarios de bloques)
- `/wp-json/contact-form-7/v1/contact-forms/<id>`
- 401 = no autenticado (credenciales no llegaron). 403 = autenticado pero sin permiso.
- CF7: un POST sin `"context": "save"` solo valida, **no guarda**.
