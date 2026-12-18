# WP Sync

Extensión de VS Code (código e instalable en `extension/` de este repo) que trae y sube contenido de WordPress con una **contraseña de aplicación** (Users → Profile → Application Passwords). Las credenciales se guardan en VS Code, nunca en archivos.

## Carpeta de un sitio
Cada sitio/entorno es una carpeta, por ejemplo `Water Werks Boat Sales/stg/`:

```
.wpsync/        config.json (url del sitio, tipos), state.json, base/ (última versión traída) — NO TOCAR
pages/          <slug>.html; páginas hijas en pages/<padre>/<hija>.html
posts/          entradas: una carpeta por post → posts/<slug>/index.html + post.json
blocks/         patrones / bloques reutilizables
forms/<slug>/   formularios CF7 (ver [[formularios]])
menus/          <menu>.json (menús clásicos)
widgets/        <área>/<widget>.html
css/            additional.css (CSS adicional del Customizer)
media/          imágenes, videos y archivos por subir
```

## Cómo funciona
- **Conectar**: si el dominio redirige a su versión con o sin `www.`, lo sigue solo. Si redirige a **otro dominio**, se detiene (no manda la contraseña ahí): conéctate directo a ese dominio si es el correcto.
- **Traer**: baja lo del sitio. Compara base / local / remoto: si solo cambió el sitio, actualiza; si cambiaron los dos, avisa conflicto.
- **Subir este archivo**: sube un archivo. Si el sitio cambió desde que lo trajiste, no lo pisa (conflicto).
- **Subir carpeta al sitio** (clic derecho en una carpeta, p. ej. `posts/` o `pages/`): sube todo lo que cambió dentro.
- **Borrador o publicado**: si lo que subes trae algo nuevo o algo que está como borrador en el sitio, pregunta antes: Borrador (los nuevos se crean sin publicar) o Publicado (se publican los nuevos y los borradores).
- **Archivo nuevo** en `pages/`, `posts/` o `blocks/` → al subirlo se crea. El título sale del `<h1>` (en posts, de `post.json`). Una hija necesita que el padre ya esté subido.
- **Borrar** un archivo (o la carpeta de un post) → al subir lo manda a la **papelera de WordPress** (se restaura desde ahí). La confirmación lo lista aparte, con el botón "Subir sin borrar". Solo páginas, posts y bloques; no deja borrar la página de inicio, la del blog ni una página con hijas, ni algo que cambió en el sitio desde que lo trajiste. Formularios, menús y widgets no se borran desde aquí. **Descartar** recupera el archivo. Traer no revive un borrado pendiente.
- **Renombrar** un `.html` (o la carpeta de un post) = **cambiar el slug** de esa misma página/post; no crea otra. Funciona renombrando en VS Code (aunque también edites el archivo) o fuera (mismo contenido). Si WordPress ajusta el slug (`-2`), el archivo toma ese nombre. Las páginas hijas (`pages/<padre>/`) se mueven con su padre. Después ofrece actualizar los links a la URL vieja en tus archivos locales (quedan en Cambios para subirlos). Mover a otra carpeta (cambiar de padre) no está soportado: hazlo en el admin.
- **Formulario nuevo**: carpeta `forms/<slug>/` con `form.html` → al subir `form.html` se crea el form; el título sale del nombre de la carpeta (`test-drive-request` → "Test Drive Request"). Muestra el id nuevo.

## Posts (`posts/<slug>/`)
- Cada post es una carpeta: `index.html` (contenido en bloques) + `post.json` + `assets/` (solo mientras tenga imágenes por subir). El nombre de la carpeta es el slug.
- `post.json`: `title`, `status`, `date` (`2026-01-02T10:00:00`), `excerpt`, `categories` (slug o nombre de la categoría; lista vacía = la categoría por defecto del sitio, nunca queda un post sin categoría), `featured` (ruta `/wp-content/uploads/…` o `assets/…`). En un post nuevo puede llevar `featuredAlt`.
- **Traer** baja así todos los posts; los que estaban como `posts/<slug>.html` se mueven solos a su carpeta. Si ya hay una carpeta local con el slug de un post del sitio, la liga a ese post (tu versión queda en Cambios): no hace una segunda copia.
- Cada carpeta queda ligada al **id** del post: editar y subir actualiza ese mismo post, nunca lo duplica.
- **Post nuevo** (carpeta sin ligar): al subir pregunta borrador/publicado y la **categoría** (marcadas las de `post.json`; la que elijas aplica a todos los posts nuevos de esa subida). Antes sube las imágenes de `assets/` (WebP, nombre `<slug>-<archivo>`; si ya estaban, las reutiliza) y cambia sus rutas en `index.html`/`post.json`; luego esas imágenes van a la papelera de Windows. Si ya hay un post con ese slug **y el mismo título**, no lo crea (avisa: usa Traer para ligarlo); si es otro post con ese slug, usa `<slug>-2`, `-3`… y la carpeta toma ese nombre.
- **Categorías que no existen** (en `post.json` o con "Crear categoría nueva…" al elegir): Subir pide el nombre de cada una y las crea en el sitio antes de subir los posts (Esc = no se sube nada). Cambiar `categories` en el `post.json` de un post que ya existe le cambia la categoría; la confirmación muestra `antes → después`. Con guardar-y-subir no se crean: da error.

## Medios (WP Sync → Subir medios)
- Se ponen en `media/` del sitio (`<Sitio>/stg/media/`) o en la compartida por stg y prd (`<Sitio>/media/`).
- **Solo sube lo que está dentro de `media/`**: el clic derecho "Subir medios" solo aparece ahí, y si eliges algo de afuera (Descargas, `pages/`, el `assets/` de un post) lo lista como "No se suben". Las imágenes de un post van en su `assets/` y se suben con **Subir**.
- Imágenes png/jpg/bmp → se convierten a **WebP**, máx. **1920 px** de ancho; el original va a la papelera de Windows. Un WebP más ancho se reduce (el original también va a la papelera); uno más angosto se sube tal cual.
- Nunca sobrescribe: si ya existe `foto.webp` en la carpeta (o dos imágenes darían el mismo nombre), el nuevo se llama `foto-1.webp`. El aviso de confirmación muestra `foto.png → foto-1.webp`.
- gif y svg se suben tal cual. PDF, Word, Excel, PowerPoint, csv, txt, zip también.
- Videos (mp4, webm, mov, m4v) máx. **10 MB**; si pesan más, no se suben.
- Después de subir, reescribe en todos los `.html` las rutas `/wp-content/uploads/AAAA/MM/<archivo>` (también si apuntaban al nombre original, p. ej. `hero.png` → `hero.webp` o `hero-1.webp`, y también URLs absolutas `https://…/wp-content/uploads/…`). Por eso las páginas nuevas deben apuntar a `/wp-content/uploads/AAAA/MM/<archivo>` antes de subir.
- **Al terminar, `media/` se vacía**: lo que ya está en la biblioteca (subido o "existe") va a la papelera de Windows, junto con las subcarpetas que queden vacías. Lo que falló o no se subió (videos > 10 MB) se queda. Archivos fuera de `media/` nunca se borran. → Cualquier revisión que use las imágenes locales (preview, capturas) va **antes** de subir medios.
- **Si en la biblioteca ya existe un medio con el mismo nombre** (slug), no lo sube: reporta "existe", usa el que ya estaba (puede ser un `.png` viejo) y el archivo local va a la papelera igual. Para reemplazarlo, renombra el archivo local **antes** de subir y apunta la página a ese nombre nuevo.
- Para pasar a WebP imágenes que ya están en el sitio en png/jpg: bájalas a `media/` con un nombre nuevo, apunta la página a ese nombre y súbelas.
- Si se cierra la pestaña "Optimizando imágenes", se cancela todo y no se sube nada.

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
