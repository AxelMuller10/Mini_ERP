# Arquitectura

```
Navegador ── google.script.run ──► api() ─► identidad ─► empresa y permiso ─► bloqueo ─► regla de negocio
                                                                                             │
             Planilla central (empresas, usuarios, sesiones)      Planilla por empresa ◄── un solo lote atómico
```

## Decisiones

| Tema | Decisión | Motivo |
|---|---|---|
| Datos | Una planilla central y una por empresa | Separación física; se puede entregar o archivar una empresa sola |
| Ejecución | Como el dueño de la app | Si ejecutara como cada usuario, habría que compartirles las planillas y podrían saltearse los permisos |
| Identidad | OpenID Connect de Google con sesión propia de 12 h | Con cuentas Gmail, Apps Script devuelve el correo vacío |
| Escritura | API de Sheets, `batchUpdate` | Es atómica: venta, pagos, stock, cuenta corriente, auditoría e idempotencia se graban todos o ninguno |
| Lectura | `SpreadsheetApp` | No consume el cupo por minuto de la API |
| Entrada | Una única función `api()` | Un solo lugar valida identidad, empresa y permiso. Las funciones terminadas en `_` no son accesibles desde el navegador |
| Librerías | Ninguna | |

## Límites de Google

Verificados en la documentación oficial el 28/12/2026. Google puede cambiarlos.

| Límite | Efecto | Qué se hizo |
|---|---|---|
| [Correo vacío](https://developers.google.com/apps-script/reference/base/session) con "ejecutar como yo" fuera del dominio | No se identifica al visitante | Ingreso OIDC |
| [API de Sheets: 60 escrituras por minuto por usuario](https://developers.google.com/sheets/api/limits) | Todas las empresas comparten el cupo, porque ejecuta una sola cuenta | Una escritura por operación y reintento con espera |
| [30 ejecuciones simultáneas por usuario](https://developers.google.com/apps-script/guides/services/quotas) y 6 minutos por ejecución | Ídem: cupo compartido | Operaciones cortas |
| Bloqueo único por script | Las escrituras de todas las empresas hacen fila | Espera de hasta 20 s y luego aviso "reintentá" |
| Cada lectura recorre la hoja completa | Se vuelve lento con el historial | Saldos guardados; ver evolución |

**Alcance razonable (estimación, sin medir):** pocas empresas chicas y decenas de miles de movimientos cada una. Medir tiempos reales en el primer mes.

**Evolución:** 1) archivar años cerrados en otra planilla; 2) una implementación por cliente, con su propio cupo; 3) pasar los datos a Firestore o PostgreSQL. Solo cambia `Datos.js`: las reglas no conocen Sheets.

## Funcionamiento sin conexión

**No está soportado.** Apps Script muestra la página dentro de un marco aislado en un dominio de Google y no permite publicar el *service worker* que una PWA necesita, así que la página no abre sin internet.

Lo que sí hay: si la conexión se corta al guardar, la operación queda en el navegador como "Sin confirmar" y se reintenta con el mismo identificador, sin duplicar. Es **una** operación pendiente, no una cola.

Para soporte completo: publicar `src/web` en un hosting estático (por ejemplo Firebase Hosting) como PWA, y sumar un `doPost` que llame a la misma `api()`. La base ya está: identificadores generados en el cliente, idempotencia y ventas que admiten stock negativo. Política prevista al sincronizar: la venta se acepta y, si el stock no alcanzó, queda negativo con alerta; si cambió el precio, pasa a revisión manual.

## Reglas de negocio

- **Precio:** siempre del maestro, leído en el servidor. Si el total que vio el vendedor ya no coincide, se rechaza y se recargan los precios. Las ventas guardan precio, descuento y costo propios.
- **Descuentos:** uno por línea (porcentaje o importe) y luego uno global, repartido en proporción al neto de cada línea con suma exacta al centavo. El tope se mide sobre lo que decide el vendedor (manual más parte del global), no sobre las promociones.
- **Promociones:** cada línea lleva un solo beneficio. Gana el más conveniente entre precio especial y promociones vigentes; un descuento manual lo reemplaza. El global no alcanza a esas líneas, salvo que se active en Configuración. Un combo reparte su descuento entre los componentes, así el margen por producto sigue siendo correcto. Si sueltos costaran menos que el combo, se cobra lo menor.
- **Mismo cálculo en pantalla y servidor:** la página recibe el código de `calcularVenta_`; no hay dos versiones que puedan diferir.
- **Arqueo:** compara por medio, sin mezclar efectivo con banco. Si hubo movimientos mientras se contaba, pide repetir. El ajuste es opcional, con motivo, y no cuenta como gasto.
- **Stock:** "disponible" es el teórico, porque no hay reservas. Vender sin stock avisa y no bloquea.
- **Crédito:** solo a clientes registrados. Superar el límite avisa y no bloquea.
- **Anulaciones:** no borran; generan los movimientos opuestos, con la fecha del día en que se anula, y se admiten una sola vez. Si la venta a cuenta ya se había cobrado, queda saldo a favor.
- **Margen:** se informa solo sobre lo vendido con costo cargado, indicando cuánto quedó afuera. No se muestra ganancia neta.
- **Retiros:** separados de los gastos.

## Seguridad

- La empresa se resuelve desde las membresías del usuario; el identificador que envía el navegador solo elige entre las propias. El id de la planilla nunca sale del servidor.
- El dueño de la plataforma no ve datos de una empresa desde la aplicación sin ser miembro. **Pero sí puede abrir las planillas, que están en su Drive.** Conviene dejarlo por escrito con cada cliente.
- La sesión se guarda en el navegador: quien use ese dispositivo desbloqueado entra. Usar **Salir** en equipos compartidos.
- Desactivar un usuario corta su acceso en el acto; si se edita la planilla central a mano, puede demorar un minuto.
- Los textos se graban como texto: Sheets no los ejecuta como fórmula.

## Módulos previstos

El esquema crece agregando hojas o columnas al final, sin migrar datos.

| Fase | Hojas a sumar |
|---|---|
| 3 | Proveedores, ProductosProveedor, Compras, ComprasDetalle, Recepciones, RecepcionesDetalle, CostosAdicionales, Lotes, Sugerencias |
| 5 | Respaldos, Integraciones, IntegracionErrores |

**Facturación externa:** `Ventas` ya reserva identificador externo, sistema, estado, fecha y error de sincronización; hoy nada los usa. Para conectarla falta saber: condición fiscal y punto de venta, sistema elegido y documentación de su API, credenciales y ambiente de prueba, y cuál de los dos sistemas origina la venta.
