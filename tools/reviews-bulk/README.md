# reviews-bulk

Sube reviews en bulk al plugin **Customer Reviews** de nuestros sitios (post type `wpp_customer_reviews`, shortcodes `[customer-reviews]` y `[customer-review-form]`).

| Archivo | Qué hace |
|---|---|
| `scrape-dx1.cjs` | Saca las reviews de la página de reviews de un sitio viejo DX1 / DNN (`ul.testimonial-list`, paginada con `?page=N`) y genera el script de consola ya lleno. Solo lee; no escribe en WordPress. Node 20+, sin dependencias. |
| `upload-console.js` | Script para la **consola del navegador**: manda cada review con el mismo nonce y la misma petición que el botón "Submit Your Reviews". |

## Uso
1. Saca las reviews (sitio DX1):
   ```powershell
   cd tools\reviews-bulk
   node scrape-dx1.cjs --url=https://www.sitio.com/About/Reviews --out="..\..\<Sitio>\stg\_reviews"
   ```
   Deja `reviews.json` y `pegar-en-consola.js`. Se salta las reviews sin texto o de prueba ("Test …") y avisa cuáles.
   Si el sitio no es DX1, arma el arreglo a mano en `upload-console.js`: `{ name, text, rating }` (rating de 0 a 5, en pasos de 0.5).
2. En el navegador abre la página del sitio nuevo que tiene `[customer-review-form]` (p. ej. `/about-us/customer-survey/`) → F12 → Console.
3. Pega **todo** `pegar-en-consola.js` y dale Enter. Por defecto es `DRY_RUN = true`: revisa la tabla.
4. Cambia `DRY_RUN` a `false` y vuelve a correrlo. Al terminar dice cuántas subió.
5. wp-admin → **Customer Reviews**: quedan como **Draft**; publícalas (Bulk actions).

## Notas
- `EMAIL`: el form lo exige y no se muestra; por defecto `demo@demo.com`.
- `name` va tal cual el sitio viejo (`Nombre - Ciudad, ST`).
- `OLDEST_FIRST = true` sube de la más vieja a la más nueva: así quedan en el mismo orden que el sitio viejo (el nuevo ordena por fecha). La fecha original no se conserva: todas quedan con la fecha de subida.
- Correrlo dos veces **duplica** las reviews. Si se corta, quita del arreglo las que ya dicen `ok`.
- Si sale `error 403: -1`, el nonce venció: recarga la página y pega de nuevo (sin las que ya entraron).
- `_reviews/` es material de trabajo dentro de la carpeta del sitio (no se sube al repo). Bórrala al terminar.
