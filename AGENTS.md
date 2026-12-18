# DA Skills — guía para IAs

Todo lo necesario para construir y mantener contenido de sitios WordPress de dealers (páginas, formularios Contact Form 7, menús, widgets, CSS) trabajando con archivos locales que se sincronizan con la extensión **WP Sync** de VS Code.

Esta carpeta es **a la vez el repo y la carpeta de trabajo** de cada persona (en xampp: `compilers/aristyles/<nombre>/`). Todas las rutas de esta guía son relativas a esta carpeta.

Si eres una IA: lee este archivo completo y luego **solo** la nota que corresponda a tu tarea.

## Qué hay en esta carpeta
| Carpeta / archivo | Qué es | ¿Se sube al repo? |
|---|---|---|
| `AGENTS.md` (este), `CLAUDE.md` | Guía para la IA (`CLAUDE.md` solo carga este archivo) | sí |
| `LEEME.md` | Guía para personas: qué es todo e instalación | sí |
| `docs/notas/` | Las reglas y el cómo de cada tarea (tabla de abajo). Se puede abrir `docs/` en Obsidian | sí |
| `docs/templates/` | Plantillas de página y de formulario CF7 | sí |
| `.claude/skills/wp-sync-pages/` | Skill: migrar o crear una página/formulario paso a paso | sí |
| `extension/` | Código de la extensión WP Sync + `wp-sync.vsix` (el instalable) | sí |
| `tools/site-scrape/` | Script que scrapea una lista de URLs para migrar un sitio | sí |
| `tools/wp-post-bulk/` | Script para migrar un blog completo a Posts | sí; sus carpetas `site-<cliente>/` no |
| `tools/reviews-bulk/` | Script de consola para subir reviews en bulk (plugin Customer Reviews) | sí |
| `<Sitio>/stg/`, `<Sitio>/prd/` | Carpetas de cada sitio creadas por WP Sync (`pages/`, `forms/`, `css/`, `media/`…) | no |
| `styles.scss` | CSS global del sitio en curso, en SCSS (`docs/notas/scss-sitio.md`) | sí |
| `styles.css` | Lo genera el compilador de xampp a partir de `styles.scss` | no |
| `urls.txt` | Lista de URLs de la migración en curso (entrada de `tools/site-scrape`) | sí |
| `template-block-editor.html`, `template-html.html` | Páginas de ejemplo para copiar a mano (modo bloques / modo custom); las plantillas de referencia de la IA son las de `docs/templates/` | sí |

El `.gitignore` de la raíz es una lista de lo que **sí** se sube: cualquier otra cosa nueva en la raíz se ignora sola.

## Reglas que siempre aplican
1. **Nunca escribas en un sitio en vivo**: nada de POST/PUT/DELETE a la REST API, subir medios ni usar WP Sync para subir (tampoco posts). Solo editas archivos locales; el usuario revisa y sube. Leer páginas públicas (scrapear) sí está permitido.
2. No toques la carpeta `.wpsync/` de un sitio ni escribas credenciales en ningún archivo.
3. No cambies páginas o formularios existentes que no te pidieron. Antes de sobrescribir un archivo, léelo. Si el trabajo viene de una tarjeta de Trello, haz **solo** lo que dice la tarjeta (`docs/notas/tarjetas-trello.md`).
4. El texto del cliente se copia **tal cual**. No inventes precios, teléfonos, direcciones ni contenido.
5. Lo que ya existe en el sitio (otras páginas, otros forms) manda sobre las plantillas de aquí: copia su estructura y clases.
6. Responde al usuario en español, breve. Sugerencias en una línea cada una; da detalles solo si los pide.
7. En commits no menciones a la IA (sin "Co-Authored-By" ni "Generated with").
8. Nada de rutas de una computadora concreta (`C:\Users\…`) en archivos del repo: solo rutas relativas a esta carpeta.

## Qué leer según la tarea
| Tarea | Nota |
|---|---|
| Entender las carpetas de un sitio, cómo se sube cada cosa, menús, widgets, medios | `docs/notas/wp-sync.md` |
| Trabajar una tarjeta de Trello (alcance, leerla, archivos de Drive) | `docs/notas/tarjetas-trello.md` |
| CSS global del sitio (`styles.scss` → `additional.css`), scripts globales | `docs/notas/scss-sitio.md` |
| Crear o migrar una página (estructura, modo bloques vs custom) | `docs/notas/paginas.md` + `docs/notas/bloques-gutenberg.md` |
| Página de servicios con tarjetas y modal de detalles | `docs/notas/services-modal.md` |
| CSS, JS, sliders | `docs/notas/css-js.md` |
| Estilizar header, footer o menú (homepage/diseño Figma) en sitios OceanWP | `docs/notas/header-footer-oceanwp.md` |
| Crear o estandarizar un formulario CF7 | `docs/notas/formularios.md` |
| Migrar una página de otro sitio de principio a fin | `.claude/skills/wp-sync-pages/SKILL.md` (flujo paso a paso) |
| Migrar **muchas páginas** / un sitio (lista de URLs) | `docs/notas/migracion.md` (script `tools/site-scrape` → plan → adaptar → subir con WP Sync) |
| Migrar **todo un blog** (artículos → Posts) en lote | `docs/notas/posts-bulk.md` (herramienta `tools/wp-post-bulk`) |
| Migrar / subir **reviews** (plugin Customer Reviews) en bulk | `docs/notas/reviews.md` (herramienta `tools/reviews-bulk`) |
| Instalar, entender o cambiar la extensión WP Sync | `extension/PARA-CLAUDE.md` (y `extension/readme.md`) |

## Plantillas
- `docs/templates/page-blocks.html` — respaldo del modo bloques; la base real es una página del propio sitio. Se puede agregar estilo y cambiar el layout del contenido.
- `docs/templates/page-custom.html` — modo custom, **fijo**: solo cambia el h1 y lo que va dentro de `<!-- wp:html -->`.
- `docs/templates/form/` — los 5 archivos de un formulario CF7: `form.html`, `mail.json`, `mail-2.json`, `messages.json`, `settings.txt`.
- `docs/templates/form-file-upload.html` — campo para subir archivos/fotos en un form CF7 (varios archivos → un .zip). Ver `docs/notas/formularios.md`.

Los `{{PLACEHOLDERS}}` se reemplazan; nunca dejes uno en el archivo final. El heading (h1) y el wrapper nunca se mueven; detalle por modo en `docs/notas/paginas.md`.

## Mantener este repo
- Se trabaja directo en `main`, sin ramas. Antes de subir: `git pull --rebase`; nunca `push --force`.
- Si cambias cómo funciona la extensión o una herramienta, actualiza su nota en `docs/notas/` en el **mismo commit**.
- Extensión: después de cambiar `extension/src/`, sube `version` en `extension/package.json`, corre `npm test` y `npm run package` (dentro de `extension/`) y sube el `wp-sync.vsix` nuevo junto con el código.
- Opcional para leer documentos con menos tokens: `markitdown <archivo-o-url>` convierte HTML/PDF/DOCX/XLSX a Markdown (`pip install "markitdown[all]"`). Para copiar markup o CSS, usa el HTML original.
