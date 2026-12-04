# CSS y JS

## CSS
- Color de marca: siempre `var(--main-color)`. Tonos: `color-mix(in srgb, var(--main-color) 80%, #000)` (más oscuro) o `#fff` (más claro). No hardcodear el hex.
- `!important` en `color`, `background` y `font-size` (el tema los pisa si no).
- SCSS: no uses `/` en valores (`grid-area: 1 / 1 / 2 / 2`, `grid-column: 1 / 3`, `aspect-ratio: 3 / 1`). El compilador de Sass del usuario lo toma como división (`0.25`) y el navegador ignora la regla. Usa `grid-row` / `grid-column-start` + `grid-column-end: span N` y números simples en `aspect-ratio`.
- SCSS: dentro de `body.home { .bloque { … } }` nunca escribas `&:hover &__hijo` ni `&--mod &__hijo`. Cada `&` repite el padre completo y compila a `body.home .bloque:hover body.home .bloque__hijo`, que nunca aplica. Usa `&:hover { .bloque__hijo { … } }`.
- Los `<span>` no heredan la fuente en estos sitios (el tema y el widget de accesibilidad se la ponen): dales `font-family … !important` y `font-size/weight/line-height: inherit !important`.
- Mobile first con estos breakpoints: `@media (min-width: 576px | 768px | 992px | 1200px | 1530px)` (base = 320). Al convertir una página que ya tiene media queries, conserva las suyas.
- Todo con scope a la clase de la página y nombres BEM: `.specials-page .specials-page__card`.
- Botones: fondo sólido del color de marca, texto blanco; hover = tono más oscuro del mismo color.
- Botones sobre un color de marca claro (ej. amarillo `#ffc400`): texto oscuro (`#1a1a1a`), no blanco, para que se lea.
- Dónde va: CSS de una página → `<style>` dentro de un `wp:html` en la misma página (también en modo bloques; el usuario lo prefiere a `additional.css`). CSS global del sitio → `css/additional.css`. Nunca archivos del tema.
- Tema clásico (OceanWP): cada `wp:group` se renderiza con un `div.wp-block-group__inner-container` adentro. Para hacer grid/flex con los hijos de un grupo: `.mi-grid > .wp-block-group__inner-container { display: contents }` y selecciona a los hijos sin `>` (`.mi-grid .mi-card`).
- El tema pone `.wp-block-columns { margin-bottom: 0 !important }`: un margen propio en un `wp:columns` necesita `!important`.

## Formularios (estilo)
Los forms CF7 usan `.form-wrapper` y el sitio ya los estiliza dentro de `.internal-page__shortcode`. No agregues CSS de formularios salvo que te lo pidan; si hace falta, toma los valores del CSS existente del sitio.

## JavaScript
- Usa **jQuery** (WordPress ya lo carga; no agregues otra copia). Va en modo noConflict: envuelve el código en `jQuery(function ($) { ... });`, nunca `$` suelto.
- Selectores con scope a la clase de la página.
- **Nunca uses el carácter `&` en un `<script>` dentro del contenido**: WordPress convierte `&&` en `&#038;&#038;` y rompe el JS. Usa `if` anidados o ternarios. En regex, en vez de `/&/g` usa `/\x26/g`. Revisa también scripts copiados de otros sitios (suelen traer `&&`).
- Generadores en Node: `str.replace(x, \`…${texto}…\`)` interpreta `$1`, `$2`… dentro del texto (un precio `$1,175.00` queda `,175.00`). Usa siempre una función: `str.replace(x, () => nuevo)`.
- `<script>` va dentro del mismo `wp:html`, después del HTML.

## Librerías externas
- No se usan, con **una** excepción: **Swiper.js** para sliders/carruseles, **solo después de preguntar** ("¿Uso Swiper.js o lo hago en vanilla JS?").
  - Sí → dentro del `wp:html`:
    `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swiper@11.1.15/swiper-bundle.min.css">`
    `<script src="https://cdn.jsdelivr.net/npm/swiper@11.1.15/swiper-bundle.min.js"></script>`
    e inicializa con selector de la página (`new Swiper('.my-page .swiper', {...})`).
  - No → vanilla/jQuery con `scroll-snap` + botones prev/next.
