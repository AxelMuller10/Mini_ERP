# De comprobantes internos a facturación ARCA

**Hoy RUNO no factura.** Todo comprobante que emite es interno y no válido como factura. Esta guía explica qué quedó preparado y qué falta decidir, para activarlo sin rehacer datos.

## Qué se guarda desde ahora

| Dónde | Dato | Hoy |
|---|---|---|
| `Ventas.origen` | `RUNO`, `EXTERNO_CSV` (`API_EXTERNA` reservado) | Se completa en cada venta |
| `Ventas.estado_fiscal` | `NO_FISCAL`, `PENDIENTE_ARCA`, `FACTURADO`, `RECHAZADO`, `OBSERVADO` | `NO_FISCAL`; `FACTURADO` solo si el CSV trae un CAE de 14 dígitos |
| `Ventas.cae_o_comprobante_fiscal` | CAE | El que informe el otro sistema. RUNO no lo verifica |
| `Ventas.fecha_sync_fiscal`, `error_fiscal`, `reintentos_fiscales` | Seguimiento del envío | Vacíos, y `0` |
| `Ventas.comprobante_externo`, `sistema_origen` | Número en el sistema de origen | Ventas importadas |
| `Config_Fiscal_Futura` | CUIT, punto de venta y condición de IVA previstos | Configuración → Preparación para facturar |

Las ventas anteriores a la 2.1.0 quedaron con `origen = RUNO` y `estado_fiscal = NO_FISCAL`. **No hay que facturarlas en bloque al activar:** ARCA limita la fecha del comprobante (ver abajo).

## Qué falta para poder emitir

`FiscalAdapter.prepararComprobante` ya devuelve esta lista en `faltantes`:

- Tipo de comprobante (A, B o C), según la condición de emisor y receptor.
- Condición frente al IVA y documento del receptor. La [RG 5616/2024](https://www.argentina.gob.ar/normativa/nacional/norma-407369/texto) exige identificar esa condición en los comprobantes electrónicos.
- Alícuota de IVA por producto. RUNO guarda precios finales y no discrimina IVA.
- Notas de crédito: una factura emitida no se anula, se compensa. Hoy `ventas.anular` solo sirve para comprobantes internos.

## Por qué un intermediario REST y no ARCA directo

| | ARCA directo (WSAA + WSFEv1) | Intermediario con API REST |
|---|---|---|
| Autenticación | Certificado X.509 [asociado al servicio](https://www.afip.gob.ar/ws/documentacion/wsaa.asp) y un pedido firmado para obtener cada ticket de acceso | Una clave de API |
| Desde Apps Script | No trae una función para armar esa firma (CMS): habría que sumar y mantener una librería criptográfica, y custodiar la clave privada de cada comercio | `UrlFetchApp` con JSON |
| Protocolo | SOAP/XML | JSON |
| Cambios normativos | Los sigue RUNO, por ejemplo el [manual de WSFEv1](https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf) | Los sigue el proveedor |
| En contra | Costo y riesgo de desarrollo | Costo mensual y dependencia de un tercero |

El adaptador aísla esa elección: si más adelante conviene ir directo desde otro servidor, se reemplaza solo `src/server/fiscalAdapter.js`.

## Reglas de ARCA que condicionan el diseño

Consultadas el 29/12/2026 en el manual de WSFEv1. Volver a verificarlas al activar.

- La numeración es correlativa por punto de venta y tipo. El número interno de RUNO **no** sirve como número fiscal.
- El punto de venta tiene que estar dado de alta para web services, y conviene que sea **distinto** del que usa el facturador actual: dos sistemas sobre el mismo punto de venta se pisan la numeración.
- Para productos, la fecha del comprobante admite hasta 5 días de diferencia con la de emisión, dentro del mismo mes.
- Si la conexión se corta después de enviar, el comprobante puede haberse emitido. Antes de reintentar hay que consultar. Por eso existen `consultarEstado` y la clave `idempotencia`.

## Pasos para activarlo

1. **Contador:** condición de IVA, tipos de comprobante, punto de venta nuevo y qué hacer con lo ya vendido.
2. **Proveedor:** elegir uno con ambiente de prueba, clave de idempotencia, consulta de estado y notas de crédito. Registrar su nombre en `proveedor_api_fiscal`.
3. **Clave:** en *Propiedades de la secuencia de comandos*, una por empresa. Nunca en las planillas, el código ni la pantalla.
4. **Datos nuevos:** sumar las columnas que faltan (alícuota en productos; documento y condición en clientes) con el mismo mecanismo de `asegurarEsquema_`: al final, con respaldo previo.
5. **Adaptador:** completar los tres métodos contra el ambiente de prueba. Nada más en el sistema conoce al proveedor.
6. **Envío separado de la venta:** la venta se confirma siempre y queda `PENDIENTE_ARCA`; un activador la envía después. Si ARCA no responde, no se frena el mostrador.
7. **Fecha de corte:** facturar solo ventas con `origen = RUNO`, confirmadas y posteriores a la activación. `prepararComprobante` ya rechaza las importadas, para no facturar dos veces.
8. **Probar** rechazo, observación, corte de conexión y nota de crédito. Recién entonces habilitar `API_ARCA_FUTURA`, que hoy el servidor no acepta.
9. **Comprobante impreso:** cambiar la leyenda "no válido como factura" solo en ventas `FACTURADO`, con CAE, vencimiento y QR.
