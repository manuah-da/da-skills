# WP Sync

Trae el contenido editable de un sitio WordPress a una carpeta de VS Code, muestra lo que cambiaste
en el panel **Control de código fuente** y súbelo con una contraseña de aplicación.

## Uso

1. Abre la carpeta de trabajo en VS Code.
2. `Ctrl+Shift+P` → **WP Sync: Conectar sitio WordPress**. Pide URL, usuario y contraseña de aplicación,
   qué tipos traer (páginas, entradas, bloques, plantillas…) y el nombre de la subcarpeta (`wp-<sitio>`).
3. Edita los `.html`. En **Control de código fuente** (`Ctrl+Shift+G`) aparece el sitio con sus cambios;
   clic en uno = diferencias sitio ↔ local.
4. **Subir** (nube ↑) sube todo, o el ícono de cada archivo sube solo ese. **Traer** (nube ↓) baja
   lo que cambió en el sitio.

## Reglas

- Archivo nuevo dentro de `pages/`, `posts/`, `blocks/` → al subirlo se crea como **borrador**
  (título = el primer `<h1>` o el nombre del archivo). Subcarpeta = página hija del `.html` con ese nombre.
- Borrar un archivo local **no** borra nada en el sitio.
- Si una página cambió en el sitio y también aquí, Traer conserva tu versión y Subir pregunta:
  ver diferencias o sobrescribir.
- Avisa si un `<script>` en línea contiene `&` (WordPress lo convierte en `&#038;`).
- La contraseña se guarda en el almacén seguro de VS Code, nunca en la carpeta.
  `.wpsync/` guarda la configuración, el estado y la copia base de cada archivo.
- Opción `wpsync.pushOnSave`: subir al guardar.

## Desarrollo

```
npm test                 # todas las pruebas (WordPress simulado)
npm run package          # genera dist/wp-sync-<versión>.vsix
code --install-extension dist/wp-sync-<versión>.vsix --force
```

Antes de empaquetar, sube `version` en `package.json`. Para el equipo: compartir el `.vsix` de `dist/`.

- `src/core.js` — motor: API de WordPress, traer/subir, conflictos, menús, widgets, CF7.
- `src/extension.js` — interfaz de VS Code: panel, comandos, avisos, credenciales.
- `src/preview.js` — vista previa local con el tema real.
