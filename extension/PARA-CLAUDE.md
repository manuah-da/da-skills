# Contexto para Claude: extensión WP Sync

WP Sync es una extensión de VS Code que trae el contenido editable de un sitio WordPress (páginas, posts, formularios CF7, menús, widgets, bloques, CSS adicional) a una carpeta local, muestra los cambios en **Control de código fuente** y los sube con una contraseña de aplicación. Las reglas para el usuario están en `docs/notas/wp-sync.md`; el detalle técnico, en `readme.md` de esta carpeta.

## Lo que Claude puede y no puede hacer
- **Nunca subir**: ni Subir, ni Subir carpeta, ni Subir medios, ni guardar con `wpsync.pushOnSave`. Claude edita archivos locales y el usuario sube.
- No tocar `.wpsync/` de un sitio. Leer `config.json` y `state.json` sí se puede (para saber ids, slugs, links). Las credenciales viven en el almacén seguro de VS Code, nunca en archivos.
- Instalar o actualizar la extensión sí, cuando el usuario lo pida (abajo).

## Instalar o actualizar
Desde la raíz del repo:
```
code --install-extension extension/wp-sync.vsix --force
code --list-extensions --show-versions | grep -i wp-sync    # debe dar la "version" de extension/package.json
```
Después, el usuario hace **Developer: Reload Window** (`Ctrl+Shift+P`). Sin recargar sigue corriendo la versión anterior.
Después de cada `git pull` que cambie `extension/wp-sync.vsix`, hay que volver a instalar.

## Cómo funciona
Carpeta de un sitio: `<Sitio>/stg/` (o `prd/`):

| Ruta | Qué es |
|---|---|
| `pages/<slug>.html` | Página. Subcarpeta `pages/<padre>/<hija>.html` = página hija. |
| `posts/<slug>/` | Post: `index.html` (bloques) + `post.json` (`title`, `status`, `date`, `excerpt`, `categories`, `featured`) + `assets/` (imágenes por subir). |
| `forms/<slug>/` | Form CF7: `form.html`, `mail.json`, `mail-2.json`, `messages.json`, `settings.txt` (`docs/notas/formularios.md`). |
| `media/` | Archivos por subir con **Subir medios** (solo se sube lo que está aquí). |
| `menus/`, `widgets/`, `blocks/`, `css/` | Menús (JSON), widgets, bloques reutilizables, CSS adicional. |
| `.wpsync/` | `config.json` (sitio y tipos), `state.json` (por archivo: id, tipo, estado, link), `base/` (copia de lo último traído). |

- **Cambios** = archivo local distinto de su copia en `base/`. Archivo nuevo en `pages/`/`posts/` = se crea al subir; borrado = va a la papelera del sitio; renombrado = cambia el slug.
- **Traer** baja lo que cambió en el sitio sin pisar tus cambios. Si algo cambió en los dos lados, al subir pregunta (ver diferencias o sobrescribir).
- **Subir** pregunta borrador/publicado para lo nuevo y la categoría de los posts nuevos; crea las categorías que no existen (pide el nombre); sube las imágenes de `assets/` de cada post como WebP (`<slug>-<archivo>`) y cambia sus rutas.
- **Subir medios** convierte png/jpg a WebP (máx. 1920 px), sube y reescribe las rutas `/wp-content/uploads/AAAA/MM/<archivo>` en los `.html`; luego manda a la Papelera de Windows lo que ya quedó en la biblioteca. Videos de más de 10 MB no se suben.

## Revisar sin subir
`src/core.js` no depende de VS Code: se puede usar desde Node para ver qué haría Subir.
```
cd extension
node -e "const c=require('./src/core.js'); for (const x of new c.SiteRepo(process.argv[1]).status()) console.log(x.kind, x.rel)" "<ruta>/<Sitio>/stg"
```
- `parsePostMeta(texto)` valida un `post.json`; `postAssetRefs(html, textoPostJson)` lista las imágenes de `assets/` que se subirán; `findCategory(categorias, ref)` resuelve una categoría por slug o nombre.
- Después de que el usuario sube, se puede comprobar con GET público: `<sitio>/wp-json/wp/v2/posts?slug=<slug>&_fields=id,status,categories,featured_media`. Pocas peticiones: WP Engine limita por IP (429) y la IP es la del usuario.
- Para probar cambios de la extensión con el usuario: un sitio de **stg**, contenido inventado con "(Test)" en el título, el usuario sube, y luego se revisa en el sitio.

## Cambiar la extensión
| Archivo | Qué tiene |
|---|---|
| `src/core.js` | Motor: API de WordPress, traer/subir, conflictos, posts, renombres, papelera, categorías, menús, widgets, CF7. |
| `src/extension.js` | Interfaz de VS Code: panel, comandos, preguntas, avisos, credenciales. |
| `src/optimize.js` | Medios: conversión a WebP, límites, qué cuenta como `media/`. |
| `src/preview.js` | Vista previa local con el tema real. |
| `test/*.test.js` | Pruebas con un WordPress simulado (`node:http`). `test/smoke.js` carga la extensión con un `vscode` falso. |

Pasos, en el **mismo commit**:
1. Cambia `src/` y agrega o ajusta la prueba en `test/` (la lógica nueva va en `core.js`/`optimize.js` para poder probarla sin VS Code).
2. Sube `version` en `package.json`.
3. `npm test` (todo en verde) y `npm run package` → `wp-sync.vsix` nuevo.
4. Actualiza `readme.md` y `docs/notas/wp-sync.md` (y la nota de la herramienta si aplica).
5. Commit con el `.vsix`. Ofrece instalarlo al usuario.

- Activación: lleva `onStartupFinished` además de `workspaceContains`; no lo quites (el `.gitignore` de la raíz oculta las carpetas de sitios y sin eso no arranca).
- Textos al usuario en español; los del sitio (correos, forms) en inglés.
