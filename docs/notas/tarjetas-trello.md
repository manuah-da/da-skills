# Trabajar una tarjeta de Trello

Los cambios de clientes y las correcciones de QA llegan como tarjetas en el tablero de Trello "Dealer Aspire Production" (se avisan en Slack, canal #production-workflow).

## Alcance
- **Solo se hace lo que dice la tarjeta.** Lo demás que veas (typos, errores de layout que ya estaban) no se cambia, aunque sea trivial; a lo mucho, menciónalo en una línea.
- Sí vale ajustar lo necesario para que el cambio pedido funcione (p. ej. tarjetas más altas para que quepan botones nuevos).
- Links a inventario: `/inventory/` sin filtros, salvo que la tarjeta dé un link con filtro explícito (ver [[migracion]]).

## Leer la tarjeta
- El conector de Trello de la IA puede no ver ese tablero (responde "not found"). Entonces ábrela en el navegador (Claude in Chrome).
- Los checklists se leen desde la misma pestaña de trello.com con `fetch('/1/cards/<shortLink>/checklists?checkItems=all')`. Las respuestas largas se cortan: lee un checklist por vez.
- Si la herramienta del navegador bloquea la salida por traer URLs, imprime de cada link solo `hostname + pathname`.

## Archivos del cliente en Google Drive
- curl y los links de descarga directa fallan (piden iniciar sesión o dan 403).
- Usa el botón de descarga del visor de Drive: el archivo cae en Descargas → muévelo a `media/` del sitio (ver [[wp-sync]], sección Medios).
