# Header y footer — tema OceanWP (base de los dealers)

Analizado en `eberlinboatstg.wpenginepowered.com` (2026-11-30). Championship Powersports usa la **misma base**, así que esto aplica a todos los sitios con:
`body.wp-theme-oceanwp.wp-child-theme-oceanwp-child-base` (OceanWP 3.0.15 + tema hijo `oceanwp-child-base`).

Para comprobar si un sitio usa esta base, busca esas clases en el `<body>`.

## 1. Orden de carga del CSS (lo más importante)

| # | Archivo | Qué trae |
|---|---|---|
| 1 | `oceanwp/assets/css/style.min.css` | Base del tema (184 KB). |
| 2 | `uploads/cache/XXXX.css` (tema hijo, minificado y cacheado) | Layout del header, logo, buscador, footer en columnas. Usa varios `!important`. |
| 3 | `<style id="wp-custom-css">` | **CSS Adicional** (Customizer), donde escribimos nosotros; en WP Sync es `css/additional.css`. Define `--main-color`. |
| 4 | `<style type="text/css">` "OceanWP Style Settings" | CSS que genera el Customizer de OceanWP (colores del header, menú, footer, tipografía). **Carga DESPUÉS del CSS Adicional.** |

Consecuencias:
- Con la misma especificidad **gana el Customizer (4)** sobre el CSS Adicional (3). Por eso los colores del header, menú, submenú y footer necesitan `!important` o un selector más específico.
- El tema hijo (2) ya usa `!important` en anchos del footer, logo y buscador, así que para ganarle hay que poner `!important` **y** igual o más especificidad.
- `css/additional.css` en WP Sync es **solo local**: se pega a mano en *Appearance → Customize → Additional CSS*. El CSS global del header y el footer va ahí. No se pone por página, porque el header sale en todas.

## 2. Estructura del header

```html
<div id="outer-wrap"><div id="wrap">
  <div id="top-bar-wrap">…</div>                       <!-- oculto por el hijo: display:none -->
  <header id="site-header" class="minimal-header center-menu" data-height="74">
    <div id="site-header-inner">                        <!-- flex desde 960px -->
      <div id="site-logo">
        <div id="custom-logo-wrapper"><a class="logo-link"><img class="custom-logo"></a></div>
        <div id="site-logo-inner"><a class="site-title site-logo-text">Nombre</a></div> <!-- oculto: display:none!important -->
      </div>
      <div id="site-navigation-wrap">
        <nav id="site-navigation">
          <ul id="menu-primary" class="main-menu dropdown-menu sf-menu">
            <li class="menu-item [menu-item-has-children dropdown] [current-menu-item]">
              <a class="menu-link"><span class="text-wrap">Texto<i class="nav-arrow fa fa-angle-down"></i></span></a>
              <ul class="sub-menu"><li class="menu-item"><a class="menu-link"><span class="text-wrap">…</span></a></li></ul>
            </li>
            <li class="search-toggle-li">…</li>          <!-- oculto por el hijo -->
          </ul>
          <div id="searchform-dropdown">…</div>
        </nav>
      </div>
      <form class="custom-search-form" action="/inventory/">  <!-- buscador blanco del hijo -->
        <input class="custom-search-input" name="s"><button class="custom-search-button"><i class="fa fa-search custom-search-icon"></i></button>
      </form>
      <div class="oceanwp-mobile-menu-icon mobile-right"><a class="mobile-menu"><i class="fa fa-bars"></i><span class="oceanwp-text">Menu</span></a></div>
    </div>
    <div id="mobile-dropdown"><nav><ul id="menu-primary-1" class="menu">…</ul></nav></div>  <!-- menú móvil: otro <ul> con otras clases -->
  </header>
```

- El HTML del header sale de la **plantilla PHP del tema**: no se puede editar por WP Sync. Solo cambian el **menú** (`menus/` en WP Sync), el **logo** (Customizer) y el **CSS**. Si el diseño de Figma pide elementos que no existen (teléfono, botones, dos filas), hay que hacerlos con CSS (`::before`/`::after`, `order`, grid) o con un item de menú con clase propia. No se inyecta HTML por JS salvo que se pregunte antes.
- El menú móvil es **otro `<ul>`** (`#mobile-dropdown .menu`), sin `.menu-link` ni `.text-wrap`, así que se estiliza aparte.
- Hay dos buscadores: `.search-toggle-li` del tema (oculto) y `.custom-search-form` del hijo (visible, busca en `/inventory/`).

## 3. Valores base del header que hay que pisar

| Qué | Valor base | Lo pone | Selector para sobrescribir |
|---|---|---|---|
| Fondo del header | `#1e1e1e` | Customizer (4) | `#site-header { background-color: … !important; }` |
| Alto del header | `data-height="74"` → `line-height:74px` en los links, `height:74px` en el logo | Tema (1) | `#site-navigation-wrap .dropdown-menu > li > a { line-height: … !important; }` y `#custom-logo-wrapper { line-height: … }` |
| Color de los links | `#fff` | Customizer | `#site-navigation-wrap .dropdown-menu > li > a { color: … !important; }` |
| Hover y abierto (`.sfHover`) | fondo `#1c75ff` | Customizer | `#site-navigation-wrap .dropdown-menu > li > a:hover, … > li.sfHover > a { background-color: … !important; }` |
| Item actual | `.current-menu-item > a` | Customizer | `#site-navigation-wrap .dropdown-menu > .current-menu-item > a` |
| Tipografía del menú | 12px, `letter-spacing: .6px` | Customizer | `… .dropdown-menu > li > a { font-size: … !important; }` |
| Padding de los links | `0 8px` (6px entre 959 y 1300px, con `!important`) | Hijo | `#site-navigation-wrap .dropdown-menu > li > a.menu-link { padding: … !important; }` |
| Submenú | fondo y borde `#1c75ff`, links `#fff`, hover `#1560d1`, `border-top: 3px` del tema | Customizer + tema | `.dropdown-menu .sub-menu { … !important; }`, `.dropdown-menu ul li a.menu-link { … !important; }` |
| Flecha del submenú | `.nav-arrow` (Font Awesome 5, 900) | Hijo | `#site-navigation-wrap .dropdown-menu > li > a .nav-arrow` |
| Logo | `max-width:250px; max-height:70px` (≤575px: 120×60 `!important`) | Hijo | `.custom-logo { … !important; }` |
| Layout | `#site-header-inner` es flex desde 960px, `padding-left:3%`, `max-width:90%` (tema) | Hijo + tema | `#site-header-inner { … !important; }` |
| Orden (`.center-menu`) | logo → menú (`order:2`, `width:45vw`) → buscador (`order:4`) | Hijo | `.center-menu #site-navigation-wrap { order: …; width: … !important; }` |
| Buscador | blanco, `width:35vw!important; min-width:350px`; se oculta ≤959px | Hijo | `#site-header .custom-search-form { … !important; }` |
| Menú móvil | botón `.oceanwp-mobile-menu-icon a` con `line-height:74px`; lista `#mobile-dropdown` fondo blanco, links 15px | Tema + Customizer + hijo | `#mobile-dropdown`, `#mobile-dropdown ul li a { … !important; }` |

**Breakpoint del tema: 959px.** Ahí OceanWP cambia el menú normal por el móvil. No coincide con nuestros breakpoints (768/992): el diseño de tablet debe cuadrar con `max-width: 959px` / `min-width: 960px` para el header.

## 4. Estructura del footer

```html
<footer id="footer" class="site-footer">
  <div id="footer-widgets" class="oceanwp-row tablet-2-col mobile-1-col">
    <div class="footer-widgets-inner container">
      <div class="footer-box span_1_of_4 col col-1"> widget block: .footer-logo (img)              </div>
      <div class="footer-box span_1_of_4 col col-2"> h2 "Quick Links" + widget nav_menu (ul.menu)  </div>
      <div class="footer-box span_1_of_4 col col-3"> .footer-info: h2, #footerlinks, ul.footer-social (íconos fab) </div>
      <div class="footer-box span_1_of_4 col col-4"> script (oculto: display:none!important)       </div>
    </div>
  </div>
  <div id="footer-bottom">…menú…</div>        <!-- oculto por el hijo: display:none!important -->
</footer>
… scripts …
<div class="footer-bottom"><div class="copyright-footer-section container"><span class="copyright-text">Copyright © …</span></div></div>
```

- Las columnas son **widgets**: se editan con WP Sync en `widgets/`, y el menú de Quick Links en `menus/`. Ahí sí se puede cambiar el HTML.
- Anchos por el hijo, con `!important`: ≥1200px col-1 50%, col-2 30%, col-3 20%; <1200px 50/50/40; ≤767px todas al 100%. Para otro layout: `#footer .col-1 { width: … !important; }` o `#footer .footer-widgets-inner { display: grid !important; }` + `#footer .col { width: auto !important; }`.
- Colores: `#footer-widgets` con fondo `#3db4e5` y texto `#fff`, links en hover `#000` (Customizer). Los títulos (`h1`–`h4`) usan Barlow Condensed en mayúsculas y los `p` y `a` usan Barlow (hijo).
- `.footer-logo`, `.footer-info`, `.footer-social` y `#footerlinks` **no tienen CSS**: se estilizan desde cero.
- El copyright (`.footer-bottom .copyright-footer-section`) queda **fuera de `#footer`**, después de los scripts. Su CSS va aparte (no usar `#footer .copyright…`).
- La plantilla trae textos de relleno: "Wildgear" en el h2, en el alt del logo y en los títulos de redes, y `href="#"` en las redes. Hay que cambiarlos en el widget.
- `#scroll-top`: botón para volver arriba (`border:0; padding:0` del hijo).

## 5. Reglas para un header o footer desde Figma
1. Todo va en `css/additional.css`, en una sección comentada `/* ===== Header ===== */` y otra `/* ===== Footer ===== */`, y se pega a mano en el Customizer.
2. Selectores que empiecen con `#site-header`, `#site-navigation-wrap`, `#mobile-dropdown`, `#footer` o `.copyright-footer-section`. Nunca selectores genéricos (`a`, `ul`, `.menu`) que afecten el contenido.
3. `!important` en colores, fondos, `font-size`, `line-height` del menú y en todo lo que el hijo ya marca con `!important` (anchos del footer, logo, buscador, paddings).
4. Colores con `var(--main-color)` (se define en el CSS Adicional) y breakpoints 320/576/768/992/1200/1530, **más** 959/960 para el cambio de menú del header.
5. Sin `display:none` sobre elementos de terceros sin preguntar (widgets de chat, `#transax-widget`, etc.).
6. Antes de entregar, revisar en el navegador: menú con submenú abierto, el item actual, de 960 a 1300px (donde el hijo achica paddings y logo), menú móvil abierto y footer a ≤767px.

Ver también: `notas/css-js.md` (convenciones generales) y `notas/wp-sync.md` (menús, widgets, CSS adicional).
