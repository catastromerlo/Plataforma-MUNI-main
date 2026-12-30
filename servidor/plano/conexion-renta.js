// ============================================================================
// DATOS DE CONEXIÓN A RENTA (SQL Server)
// ----------------------------------------------------------------------------
// Los usan el servidor, cuando consulta en vivo, y la copia diaria. Salen de
// servidor/.env (DB_*). Nunca escribir credenciales acá.
// ============================================================================
'use strict';

const path = require('path');
try {
    require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
} catch (_) { /* dotenv opcional */ }

/**
 * Nombre de la base, o vacio para usar la predeterminada del usuario.
 *
 * En SQL Server Management Studio este campo se puede dejar en
 * "<predeterminado>", que significa "la base por defecto de este login". Muchos
 * se conectan asi y nunca escriben el nombre.
 *
 * Si se manda un nombre de base que no existe, SQL Server NO dice que la base
 * no existe: responde "Login failed for user", el mismo error que da una
 * contrasena equivocada. Es de los errores mas dificiles de diagnosticar.
 *
 * Las consultas del visor nombran la base completa (PROGRAM.dbo.VI_...), asi
 * que funcionan igual sin especificarla en la conexion.
 */
const nombreBase = String(process.env.DB_DATABASE || '').trim();
const baseEsPredeterminada = nombreBase === '' ||
                             nombreBase.toLowerCase() === '<predeterminado>' ||
                             nombreBase.toLowerCase() === 'predeterminado';

const dbConfig = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    server: process.env.DB_SERVER,
    ...(baseEsPredeterminada ? {} : { database: nombreBase }),
    requestTimeout: 120000,
    options: {
        // TODO (roadmap seguridad): habilitar cifrado en tránsito cuando el
        // SQL Server municipal soporte TLS. Hoy se mantiene igual al original
        // para no romper la conexión existente en producción.
        encrypt: process.env.DB_ENCRYPT === 'true',
        trustServerCertificate: process.env.DB_TRUST_CERT !== 'false'
    },
    pool: {
        max: 20,
        min: 0,
        idleTimeoutMillis: 30000
    }
};

function configurada() {
    return ['DB_USER', 'DB_PASSWORD', 'DB_SERVER'].every((v) => {
        const valor = String(process.env[v] || '').trim();
        return valor !== '' && valor.toLowerCase() !== 'completar';
    });
}

module.exports = { dbConfig, configurada };
