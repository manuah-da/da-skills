# CSS global del sitio (`styles.scss`)

El CSS global del sitio en el que estás trabajando se escribe en SCSS y lo compila el compilador de xampp, como siempre.

- `styles.scss` vive en la **raíz de la carpeta de trabajo** (la raíz de este repo). Al guardarlo, el compilador de xampp genera `styles.css` al lado. `styles.scss` se sube al repo (es compartido); `styles.css` no.
- Es **uno solo y se reusa** de sitio en sitio: antes de editarlo, revisa que su encabezado y sus colores (`$primary-color`, `--main-color`) sean los del sitio actual. Si son de otro sitio, pregunta antes de cambiarlo.
- Lo que sube WP Sync es `<Sitio>/stg/css/additional.css` = CSS base de la plantilla (bloque "Required for Content", ~2700 líneas) + el `styles.css` compilado. WordPress lo reformatea (2 espacios de sangría, sin espacio después de `:`).
- Por eso un cambio de CSS va en `styles.scss` **y** en `additional.css`, y también en `styles.css` para que queden iguales: si la IA edita los archivos desde la terminal, el compilador de xampp no se entera. `npx sass styles.scss` sirve para revisar la sintaxis.
- Trampas del compilador (`/` en valores, `&` dentro de `body.home { }`, `<span>` que no heredan la fuente): ver [[css-js]].

## Otros lugares de un sitio
- Scripts globales (barra de anuncios, widgets de terceros como Podium) → el widget del footer que solo lleva scripts: `stg/widgets/footer-four/` (p. ej. `block-7.html`).
- Menú de escritorio partido alrededor del logo centrado: `"classes": "menu-split"` en el primer elemento de la derecha de `menus/primary.json`.

Ver también [[wp-sync]] (carpetas de un sitio) y [[header-footer-oceanwp]].
