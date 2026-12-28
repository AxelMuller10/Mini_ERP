# Instalación

Tiempo: una sola vez. Hacelo con la cuenta de Google que será **dueña de la plataforma**: todas las planillas quedan en su Drive.

## 1. Crear el proyecto

1. En <https://script.google.com>, **Nuevo proyecto**. Tiene que ser independiente, no creado desde una planilla: Google solo permite la redirección del ingreso en proyectos independientes.
2. **Configuración del proyecto** (engranaje): marcá *Mostrar el archivo de manifiesto "appsscript.json"*.
3. En el editor, reemplazá el contenido:
   - `Código.gs` por `dist/Codigo.gs`
   - `appsscript.json` por `dist/appsscript.json`
   - **+ → HTML**, nombre `index`, y pegá `dist/index.html`

Con clasp: copiá `.clasp.json.example` a `.clasp.json`, completá el id y ejecutá `clasp push`.

## 2. Inicializar

Elegí la función `instalar` y **Ejecutar**. Google pide autorización y avisa que la app no está verificada: es tu propio proyecto (*Configuración avanzada → Ir a…*). Crea la planilla "ERP · Registro central". Se puede repetir sin duplicar nada.

Permisos que pide:

| Permiso | Para qué |
|---|---|
| `spreadsheets` | Crear y escribir las planillas de datos |
| `script.external_request` | Confirmar el ingreso con Google |
| `userinfo.email` | Reconocer al dueño del script |

## 3. Desplegar

**Implementar → Nueva implementación → Aplicación web**. Ejecutar como: **Yo**. Acceso: **Cualquier usuario con una cuenta de Google**. Copiá la URL que termina en `/exec`.

"Cualquier usuario" permite abrir la pantalla de ingreso; los datos solo se entregan a cuentas autorizadas.

## 4. Habilitar el ingreso con Google

Apps Script no informa quién es el visitante cuando usa una cuenta Gmail común, así que se usa el ingreso oficial de Google.

1. En <https://console.cloud.google.com> creá un proyecto.
2. **Google Auth Platform** (pantalla de consentimiento): tipo **Externo**, nombre de la app y correo de contacto. Permisos: solo `openid` y `email`. Después **Publicar app**.
3. **Clientes → Crear cliente → Aplicación web**. En *URI de redireccionamiento autorizados* pegá la URL `/exec` exacta.
4. En Apps Script, **Configuración del proyecto → Propiedades de la secuencia de comandos**, agregá:

| Propiedad | Valor |
|---|---|
| `WEBAPP_URL` | la URL `/exec` |
| `OAUTH_CLIENT_ID` | id de cliente |
| `OAUTH_CLIENT_SECRET` | secreto de cliente |

El secreto se carga solo ahí: nunca en el código, el repositorio ni un chat. Ejecutá `estadoInstalacion` para ver si falta algo.

## 5. Crear una empresa

1. Abrí la URL `/exec` con la cuenta dueña: aparece **Plataforma**.
2. **Nueva empresa**: nombre, identificador (`los-millers`), y nombre y cuenta de Google del primer administrador.
3. Ese administrador ingresa con su cuenta y desde **Usuarios** autoriza al otro dueño y a los empleados.

Para otro comercio, repetí este paso. Si el alta se corta, repetila con el mismo identificador: completa lo que falte. **Verificar y reparar** revisa la estructura sin tocar datos.

## 6. Puesta en marcha del comercio

1. **Configuración**: nombre de los socios, logo, colores, descuento máximo.
2. **Productos → Importar**: pegá la tabla ya revisada.
3. **Productos → Recuento**: cargá el conteo físico.
4. **Caja → Mover dinero**: cargá el saldo inicial de cada medio, para que el arqueo compare contra un número real.

## 7. Verificar antes de usar datos reales

Con una empresa de prueba, y anotando el resultado de cada punto:

- [ ] Ingresar con una cuenta Gmail **distinta** de la dueña
- [ ] Una cuenta no autorizada recibe el rechazo
- [ ] Registrar una venta y ver las filas en la planilla
- [ ] Confirmar dos ventas a la vez desde dos dispositivos: numeración y stock correctos
- [ ] Imprimir un comprobante desde celular y computadora
- [ ] Cortar la conexión al confirmar, volver y reintentar: una sola venta

## Actualizar

1. Reemplazá los archivos del editor.
2. **Implementar → Administrar implementaciones → Editar → Nueva versión**. No crees otra implementación: cambiaría la URL y dejaría de funcionar el ingreso.
3. Si cambió la versión del esquema, ejecutá `instalar` y **Verificar y reparar** en cada empresa.

## Mantenimiento

- **No compartas las planillas** con empleados: quien las abre se saltea permisos y auditoría.
- No las edites ni ordenes a mano.
- Errores: en Apps Script, **Ejecuciones**. El usuario ve un código corto que aparece ahí.
- **Respaldo**: todavía no es automático. Una vez por semana, con la aplicación sin uso, hacé *Archivo → Crear una copia* de la planilla de cada empresa y de la central.
