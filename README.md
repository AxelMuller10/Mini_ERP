# RUNO ERP

*Growth, Business Flow & Structure*

Gestión comercial multiempresa sobre Google Apps Script y Google Sheets. Primer comercio: Los Miller's.

**Estado: 2.4.0.** Probada con un simulador de los servicios de Google; falta la prueba en Apps Script real. Ver [docs/ESTADO.md](docs/ESTADO.md) antes de cargar datos reales.

| Documento | Contenido |
|---|---|
| [docs/INSTALACION.md](docs/INSTALACION.md) | Instalar, desplegar, crear empresas, actualizar |
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Decisiones, límites de Google, reglas de negocio, seguridad |
| [docs/MIGRACION_ARCA.md](docs/MIGRACION_ARCA.md) | Qué quedó preparado para facturar y cómo activarlo. Hoy no factura |
| [docs/ESQUEMA.md](docs/ESQUEMA.md) | Hojas y columnas |
| [docs/ESTADO.md](docs/ESTADO.md) | Qué funciona, qué falta, pruebas y resultados |

```
src/server/   lógica de Apps Script (acceso a datos, permisos, reglas)
src/web/      interfaz
dist/         los mismos archivos unidos en 3, para pegar en el editor (generado)
publico/      ícono, logo y escáner auxiliar para GitHub Pages
test/         simulador de Google y pruebas
tools/        empaquetado, servidor local de demostración, documentación del esquema
```

Requiere Node 20 o superior solo para desarrollo:

```
npm test               # reglas de negocio y seguridad
npm run demo           # aplicación local con datos de demostración: http://localhost:8080/?como=admin
npm run build          # regenera dist/ después de cambiar src/
npm run test:interfaz  # recorrido en Chrome; necesita playwright instalado y la variable CHROME con su ruta
```

`npm run test:pedidos` recorre los pedidos a proveedores; `npm run test:reposicion`, la reposición automática, y `npm run test:importar`, la importación de ventas; los CSV inventados están en `test/ejemplos/`.

No subir a este repositorio catálogos, precios, planillas ni credenciales.
