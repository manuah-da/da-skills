# Reviews (plugin Customer Reviews)

Nuestros sitios usan el plugin **Customer Reviews** (post type `wpp_customer_reviews`, wp-admin → Customer Reviews):
- `[customer-reviews]`: lista de reviews (va en la página Reviews). Opciones: `count="5"`, `sort=disabled`.
- `[customer-review-form]`: form para dejar una review (va en Customer Survey / Submit a Review). Campos: Full Name, Email, Comment y Rating (0–5 en pasos de 0.5), todos obligatorios.
- Lo que entra por el form queda como **Draft** hasta que se publica en el admin.
- Algunos sitios traen 3 reviews de ejemplo (Ane, John, Ricardo): se quitan antes de publicar el sitio.

## Migrar las reviews del sitio viejo
Herramienta `tools/reviews-bulk/` (ver su `README.md`):
1. `scrape-dx1.cjs` saca las reviews de un sitio DX1 (`/About/Reviews`, con todas sus páginas) → `reviews.json` + `pegar-en-consola.js`.
2. `pegar-en-consola.js` se pega en la consola del navegador en la página que tiene `[customer-review-form]`. Usa el nonce de esa página (`window.reviewCustomerForm`) y manda un POST a `admin-ajax.php` con `action=review_form`, igual que el botón del form. Primero en `DRY_RUN`.
3. Publicar las Drafts en wp-admin → Customer Reviews.

- El nombre va como en el sitio viejo (`Nombre - Ciudad, ST`); el email es `demo@demo.com` (obligatorio, no se muestra).
- Reviews sin texto o de prueba no se suben (el form exige comentario).
- Se suben de la más vieja a la más nueva para conservar el orden. La fecha original se pierde.
- El stg de WP Engine bloquea curl (403): por eso es script de consola y no de Node.
- Es escribir en el sitio: la IA solo lo corre si el usuario lo pide (con Claude in Chrome); si no, deja el `pegar-en-consola.js` listo.
