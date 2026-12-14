# DA Skills

Todo lo que usamos para hacer y mantener sitios WordPress de dealers con la extensión **WP Sync** y una IA (Claude), en una sola carpeta:
las reglas y el cómo de cada tarea, las plantillas, la extensión y los scripts de migración.

Esta carpeta es tu carpeta de trabajo de siempre en xampp (`C:\xampp\htdocs\compilers\aristyles\<tu-nombre>\`):
el compilador de SCSS sigue funcionando igual. Tus sitios de WP Sync y el `styles.css` compilado no se suben al repo.

## Qué es cada cosa

| Carpeta / archivo | Para qué sirve |
|---|---|
| `LEEME.md` | Esto: qué es todo y cómo instalarlo. |
| `AGENTS.md` / `CLAUDE.md` | Lo que lee la IA al abrir la carpeta: reglas, mapa y qué nota leer para cada tarea. |
| `docs/notas/` | Las reglas y el cómo de cada tarea (páginas, formularios, CSS, migraciones, tarjetas de Trello…). Se puede abrir `docs/` en Obsidian. |
| `docs/templates/` | Plantillas de página y de formulario Contact Form 7. |
| `.claude/skills/wp-sync-pages/` | "Receta" que Claude usa sola para migrar o crear páginas y formularios. |
| `extension/` | La extensión WP Sync: su código y `wp-sync.vsix`, el archivo que se instala en VS Code. |
| `tools/site-scrape/` | Script para copiar muchas páginas de un sitio viejo (lista de URLs). |
| `tools/wp-post-bulk/` | Script para pasar un blog completo a Posts de WordPress. |
| `tools/reviews-bulk/` | Script de consola para subir reviews en bulk al plugin Customer Reviews (y sacar las de un sitio DX1). |
| `<Sitio>/stg/`, `<Sitio>/prd/` | Tus sitios conectados con WP Sync (no se suben al repo). |
| `styles.scss` → `styles.css` | El CSS del sitio en curso; lo compila xampp como siempre. Se sube `styles.scss`; `styles.css` no. |
| `urls.txt` | Lista de URLs de la migración en curso (la usa `tools/site-scrape`). |
| `template-block-editor.html`, `template-html.html` | Páginas de ejemplo para copiar a mano (modo bloques / modo custom). |

## Instalar con Claude (lo más fácil)

**Antes, tú:**
1. Acepta la invitación al repo en GitHub (llega a tu correo).
2. Ten instalados Git, Node 20 o más nuevo y VS Code.

**Luego** abre Claude Code en tu carpeta de xampp (`C:\xampp\htdocs\compilers\aristyles\<tu-nombre>`) y pégale:

> Conecta esta carpeta al repo https://github.com/manuah-da/da-skills (git init, remote, pull a main; si ya existen styles.scss, urls.txt o template-*.html, renómbralos antes agregando -mio) y luego sigue el LEEME.md para instalar todo.

Claude descarga el repo sin perder tus archivos, instala la extensión y prepara las herramientas. **Tú solo:**
- Inicias sesión en GitHub si se abre la ventana del navegador (en el primer `git pull`).
- Apruebas los comandos que Claude te pida.
- Recargas VS Code cuando lo pida (después de instalar la extensión).
- Al terminar, **cierras y vuelves a abrir Claude Code** en la carpeta: así carga `CLAUDE.md` y la skill.

Después, por cada sitio: crea tu contraseña de aplicación en WordPress y escríbela en **WP Sync: Conectar sitio**
(nunca pasa por Claude). Opcional: abrir `docs` en Obsidian, y Claude in Chrome si vas a leer tarjetas de Trello.

## Instalación a mano (si no usas Claude)

1. Pide acceso al repo (es privado): https://github.com/manuah-da/da-skills
2. Si en tu carpeta de xampp (`C:\xampp\htdocs\compilers\aristyles\<tu-nombre>`) ya tienes `styles.scss`, `urls.txt`,
   `template-block-editor.html` o `template-html.html`, **renómbralos antes** (p. ej. `styles-mio.scss`): el repo trae
   los suyos y git no descarga encima de un archivo que ya existe. Luego, en una terminal en esa carpeta:
   ```
   git init -b main
   git remote add origin https://github.com/manuah-da/da-skills.git
   git pull origin main
   git branch -u origin/main
   ```
   Tus demás archivos no se tocan. Si quieres seguir con tu `styles.scss`, copia su contenido al nuevo.
3. Instala la extensión y recarga VS Code cuando lo pida:
   ```
   code --install-extension extension\wp-sync.vsix --force
   ```
4. Solo si vas a migrar sitios o blogs (necesita Node 20 o más nuevo):
   ```
   cd tools\site-scrape;  npm ci;  cd ..\..
   cd tools\wp-post-bulk; npm ci;  cd ..\..
   ```
5. Abre la carpeta en VS Code y abre Claude Code aquí mismo. Claude lee `CLAUDE.md` y ya sabe todo lo de este repo.
6. (Opcional) Obsidian → "Abrir carpeta como bóveda" → elige `docs`.

## Día a día

- **Conectar un sitio**: `Ctrl+Shift+P` → **WP Sync: Conectar sitio WordPress**, con tu usuario y una
  contraseña de aplicación de WordPress (Usuarios → Perfil → Application Passwords). Crea `<Sitio>/stg/` aquí.
  La contraseña se guarda en VS Code, nunca en archivos.
- **Pídele a Claude** lo que necesites (migrar una página, una tarjeta de Trello, un formulario…). Él edita los archivos
  locales; **tú revisas y subes** con WP Sync (panel Control de código fuente).
- **Traer novedades del repo**: `git pull`. Si cambió `extension\wp-sync.vsix`, vuelve a instalarlo (paso 3).
- `styles.scss`, `urls.txt` y los `template-*.html` son **compartidos**: si los cambias para tu sitio y los subes,
  le llegan a los demás en su próximo `git pull`.
- **Subir mejoras a las notas o herramientas**: `git add -A`, `git commit -m "qué cambió"`, `git pull --rebase`, `git push`.
  Se trabaja directo en `main`, sin ramas.
