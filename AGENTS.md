# DA Content — guía para IAs

Base de conocimiento para construir y mantener contenido de sitios WordPress de dealers (páginas, formularios Contact Form 7, menús, widgets) trabajando con archivos locales sincronizados con la extensión **WP Sync** de VS Code.

Si eres una IA: lee este archivo completo y luego **solo** la nota que corresponda a tu tarea.

## Reglas que siempre aplican
1. **Nunca escribas en un sitio en vivo**: nada de POST/PUT/DELETE a la REST API, subir medios, usar WP Sync para subir ni correr `upload.cjs --execute`. Solo editas archivos locales; el usuario revisa y sube. Leer páginas públicas (scrapear) sí está permitido.
2. No toques la carpeta `.wpsync/` de un sitio ni escribas credenciales en ningún archivo.
3. No cambies páginas o formularios existentes que no te pidieron. Antes de sobrescribir un archivo, léelo.
4. El texto del cliente se copia **tal cual**. No inventes precios, teléfonos, direcciones ni contenido.
5. Lo que ya existe en el sitio (otras páginas, otros forms) manda sobre las plantillas de aquí: copia su estructura y clases.
6. Responde al usuario en español, breve. Sugerencias en una línea cada una; da detalles solo si los pide.
7. En commits o PRs no menciones a la IA (sin "Co-Authored-By" ni "Generated with").

## Qué leer según la tarea
| Tarea | Nota |
|---|---|
| Entender las carpetas de un sitio, cómo se sube cada cosa, menús, widgets, medios | `notas/wp-sync.md` |
| Crear o migrar una página (estructura, modo bloques vs custom) | `notas/paginas.md` + `notas/bloques-gutenberg.md` |
| Página de servicios con tarjetas y modal de detalles | `notas/services-modal.md` |
| CSS, JS, sliders | `notas/css-js.md` |
| Estilizar header, footer o menú (homepage/diseño Figma) en sitios OceanWP | `notas/header-footer-oceanwp.md` |
| Crear o estandarizar un formulario CF7 | `notas/formularios.md` |
| Migrar una página de otro sitio de principio a fin | `skills/wp-sync-pages/SKILL.md` (flujo paso a paso) |
| Migrar **muchas páginas** / un sitio (lista de URLs) | `notas/migracion.md` (script `site-scrape` → plan → adaptar → subir con WP Sync) |
| Migrar **todo un blog** (artículos → Posts) en lote | `notas/posts-bulk.md` (herramienta `wp-post-bulk`) |

## Plantillas
- `templates/page-blocks.html` — respaldo del modo bloques; la base real es una página del propio sitio. Se puede agregar estilo y cambiar el layout del contenido.
- `templates/page-custom.html` — modo custom, **fijo**: solo cambia el h1 y lo que va dentro de `<!-- wp:html -->`.
- `templates/form/` — los 5 archivos de un formulario CF7: `form.html`, `mail.json`, `mail-2.json`, `messages.json`, `settings.txt`.

Los `{{PLACEHOLDERS}}` se reemplazan; nunca dejes uno en el archivo final. El heading (h1) y el wrapper nunca se mueven; detalle por modo en `notas/paginas.md`.
