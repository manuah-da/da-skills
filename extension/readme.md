# WP Sync

Trae el contenido editable de un sitio WordPress a una carpeta de VS Code, muestra lo que cambiaste
en el panel **Control de código fuente** y súbelo con una contraseña de aplicación.

## Uso

1. Abre la carpeta de trabajo en VS Code.
2. `Ctrl+Shift+P` → **WP Sync: Conectar sitio WordPress**. Pide URL, usuario y contraseña de aplicación,
   qué tipos traer (páginas, entradas, bloques, plantillas…) y el nombre de la subcarpeta (`wp-<sitio>`).
3. Edita los `.html`. En **Control de código fuente** (`Ctrl+Shift+G`) aparece el sitio con sus cambios;
   clic en uno = diferencias sitio ↔ local.
4. **Subir** (nube ↑) sube todo, o el ícono de cada archivo sube solo ese. **Traer** (nube ↓) baja
   lo que cambió en el sitio.

## Reglas

- Archivo nuevo dentro de `pages/`, `posts/`, `blocks/` → al subirlo se crea
  (título = el primer `<h1>` o el nombre del archivo). Subcarpeta = página hija del `.html` con ese nombre.
- Al subir algo nuevo o algo que está como borrador, pregunta: **Borrador** o **Publicado**.
- Posts: una carpeta por post, `posts/<slug>/index.html` + `post.json` (título, fecha, extracto, categorías,
  imagen destacada) + `assets/` con sus imágenes. Un post nuevo pregunta la categoría y sube sus imágenes antes.
  Categorías por slug o nombre; las que no existen se crean al subir (pide el nombre); lista vacía = la por defecto.
  Traer baja así todos los posts y liga cada carpeta al id del post (subir cambios nunca lo duplica).
- Clic derecho en una carpeta → **Subir carpeta al sitio** (todo lo que cambió dentro).
- Borrar un archivo (o la carpeta de un post) → al subir va a la **papelera de WordPress**, con confirmación aparte.
  No borra la página de inicio, la del blog ni páginas con hijas. **Descartar** lo recupera.
- Renombrar un archivo (o la carpeta de un post) → al subir **cambia el slug** de esa página; las hijas se mueven
  con ella y ofrece actualizar los links locales a la URL vieja.
- Si una página cambió en el sitio y también aquí, Traer conserva tu versión y Subir pregunta:
  ver diferencias o sobrescribir.
- Avisa si un `<script>` en línea contiene `&` (WordPress lo convierte en `&#038;`).
- La contraseña se guarda en el almacén seguro de VS Code, nunca en la carpeta.
  `.wpsync/` guarda la configuración, el estado y la copia base de cada archivo.
- **Medios**: pon tus archivos en `<sitio>/<env>/media/` y usa **Subir medios** (clic derecho en el archivo o carpeta).
  Solo sube lo que está dentro de `media/` (lo de afuera se ignora; las imágenes de un post van con Subir).
  PNG/JPG/BMP se convierten a **WebP** (máx. 1920px de ancho; el original va a la Papelera); WebP más anchos se reducen
  (el original también va a la Papelera). Si ya existe `foto.webp`, el nuevo se llama `foto-1.webp`; nunca se sobrescribe nada.
  GIF, SVG, PDF, Word, Excel, PowerPoint, CSV, ZIP y videos se suben tal cual. Videos de más de **10 MB** no se suben.
  Las páginas que apuntaban a `/wp-content/uploads/AAAA/MM/foto.png` quedan apuntando al WebP subido.
  Al terminar, los archivos de `media/` que ya están en la biblioteca (subidos o que ya estaban) van a la **Papelera**,
  junto con las subcarpetas que queden vacías; así `media/` no se llena. Los que fallan o no se suben se quedan.
  Archivos fuera de `media/` nunca se borran.
- Opción `wpsync.pushOnSave`: subir al guardar.

## Desarrollo

Desde esta carpeta (`extension/`):

```
npm test                 # todas las pruebas (WordPress simulado)
npm run package          # genera wp-sync.vsix (se sube al repo: es el que instala el equipo)
code --install-extension wp-sync.vsix --force
```

Antes de empaquetar, sube `version` en `package.json`. Después de instalar, VS Code pide recargar la ventana.

Activación: además de `workspaceContains:**/.wpsync/config.json` lleva `onStartupFinished`. No lo quites:
la búsqueda de `workspaceContains` respeta el `.gitignore`, y el de la carpeta de trabajo ignora las carpetas
de los sitios, así que sin él la extensión no arranca (no hay panel ni clic derecho hasta correr un comando).
Ya activa, `discoverSites()` usa `findFiles`, que no mira el `.gitignore`.

- `src/core.js` — motor: API de WordPress, traer/subir, conflictos, posts (`post.json`), renombres, papelera, menús, widgets, CF7.
- `src/extension.js` — interfaz de VS Code: panel, comandos, avisos, credenciales.
- `src/optimize.js` — reglas de medios: conversión a WebP, límite de videos, limpieza de `media/`.
- `src/preview.js` — vista previa local con el tema real.
- `postman/` — colección de la API REST de WordPress para probar a mano (sin credenciales).
