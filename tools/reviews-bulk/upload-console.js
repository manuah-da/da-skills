/*
 * reviews-bulk: sube reviews en bulk al plugin "Customer Reviews" (post type wpp_customer_reviews).
 *
 * Se corre en la CONSOLA del navegador (F12 → Console) estando en la página del sitio que tiene
 * el shortcode [customer-review-form] (p. ej. /about-us/customer-survey/). Usa el mismo nonce y
 * la misma petición que el botón "Submit Your Reviews", así que no necesita sesión de admin.
 *
 * 1. Pon las reviews en REVIEWS (o usa el archivo que genera scrape-dx1.cjs, que ya las trae).
 * 2. Córrelo con DRY_RUN = true y revisa la tabla.
 * 3. Cambia DRY_RUN a false y vuelve a correrlo.
 * 4. Quedan como Draft: publícalas en wp-admin → Customer Reviews.
 *
 * Correrlo dos veces duplica las reviews: si se corta, quita del arreglo las que ya entraron.
 */
(async () => {
  const REVIEWS = [
    // { name: 'Jane Doe - Yakima, WA', text: 'Great service!', rating: 5 },
  ];
  const EMAIL = 'demo@demo.com'; // el form lo exige; no se muestra en la review
  const DRY_RUN = true;
  // El sitio viejo las lista de la más nueva a la más vieja. Subirlas al revés deja ese
  // mismo orden en el nuevo, que ordena por fecha de creación.
  const OLDEST_FIRST = true;
  const DELAY_MS = 800;

  const cfg = window.reviewCustomerForm;
  if (!cfg || !cfg.url || !cfg.nonce) {
    console.error('reviews-bulk: no encontré window.reviewCustomerForm. Abre la página que tiene [customer-review-form].');
    return;
  }

  const RATINGS = ['0', '0.5', '1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'];
  const list = OLDEST_FIRST ? [...REVIEWS].reverse() : REVIEWS;
  const rows = [];

  for (const r of list) {
    const name = String(r.name || '').trim();
    const text = String(r.text || '').replace(/\s+/g, ' ').trim();
    const rating = String(r.rating ?? '');
    let status;

    if (!name || !text) status = 'saltada: sin nombre o sin texto';
    else if (!RATINGS.includes(rating)) status = 'saltada: rating inválido';
    else if (DRY_RUN) status = 'dry-run';
    else {
      const body = new URLSearchParams({
        name,
        _wpp_customer_reviews_email: EMAIL,
        comment: text,
        _wpp_customer_reviews_rating: rating,
        action: 'review_form',
        nonce: cfg.nonce,
      });
      try {
        const res = await fetch(cfg.url, { method: 'POST', body, credentials: 'same-origin' });
        const out = (await res.text()).trim();
        // Éxito = 200 (el plugin responde "0"). Nonce vencido = 403 / "-1": recarga la página y repite.
        status = res.ok && out !== '-1' ? 'ok' : `error ${res.status}: ${out.slice(0, 60)}`;
      } catch (e) {
        status = `error: ${e.message}`;
      }
      if (status !== 'ok') {
        rows.push({ name, rating, status, text: text.slice(0, 50) });
        console.table(rows);
        console.error('reviews-bulk: me detuve en el primer error. Las de arriba con "ok" ya entraron.');
        return;
      }
      await new Promise((ok) => setTimeout(ok, DELAY_MS));
    }
    rows.push({ name, rating, status, text: text.slice(0, 50) });
  }

  console.table(rows);
  const sent = rows.filter((x) => x.status === 'ok').length;
  const skipped = rows.filter((x) => x.status.startsWith('saltada')).length;
  console.log(DRY_RUN
    ? `reviews-bulk (dry-run): ${rows.length - skipped} por subir, ${skipped} saltadas. Pon DRY_RUN = false para subirlas.`
    : `reviews-bulk: ${sent} subidas, ${skipped} saltadas. Publícalas en wp-admin → Customer Reviews (quedan como Draft).`);
})();
