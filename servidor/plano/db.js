// ============================================================================
// CONEXIÓN A LA BASE DEL PLANO (PostgreSQL + PostGIS)
// ----------------------------------------------------------------------------
// Lee la configuración de servidor/.env (ver .env.example, bloque PLANO_*).
// Es una base SEPARADA de la de Renta: acá no hay ninguna credencial de SQL
// Server. Si no está configurada, pool() devuelve null y quien llame decide
// qué hacer (el visor, por ejemplo, sigue leyendo el archivo como siempre).
// ============================================================================
'use strict';

const path = require('path');
// Carga servidor/.env si existe. Se hace acá (lado servidor) para que el
// importador en herramientas/ no necesite resolver dotenv por su cuenta.
try {
    require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch (_) { /* dotenv opcional */ }

const { Pool } = require('pg');

let _pool = null;
let _intentado = false;

function configurada() {
    return Boolean(process.env.PLANO_DB_HOST && process.env.PLANO_DB_NAME);
}

function pool() {
    if (_intentado) return _pool;
    _intentado = true;

    if (!configurada()) return (_pool = null);

    _pool = new Pool({
        host: process.env.PLANO_DB_HOST || '127.0.0.1',
        port: Number(process.env.PLANO_DB_PORT) || 5432,
        database: process.env.PLANO_DB_NAME,
        user: process.env.PLANO_DB_USER || 'postgres',
        password: process.env.PLANO_DB_PASSWORD || '',
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000
    });

    // Un error del pool no debe tumbar el proceso del visor.
    _pool.on('error', (err) => {
        console.error('⚠️  Error en el pool de la base del plano:', err.message);
    });

    return _pool;
}

module.exports = { pool, configurada };
