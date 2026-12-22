-- ============================================================================
-- BASE DEL PLANO PARCELARIO  (PostGIS)
-- ----------------------------------------------------------------------------
-- Guarda cada versión semanal del plano que llega del AutoCAD de Catastro, y
-- deja ver qué cambió de una semana a la otra. NO reemplaza nada del visor
-- actual ni toca la base de Renta: es una base nueva y nuestra.
--
-- Idea central (historia tipo "SCD-2"): un polígono nunca se pisa ni se borra.
-- Cuando cambia, se cierra la versión vigente (se le pone vigente_hasta) y se
-- abre una nueva. Lo vigente es siempre lo que tiene vigente_hasta NULL.
--
-- La geometría se guarda en WGS84 (EPSG:4326), igual que la que necesita el
-- visor, así el GeoJSON de salida es un volcado directo. Las áreas se calculan
-- sobre ::geography, que da metros reales sin reproyectar a mano.
--
-- Es idempotente: se puede correr varias veces sin romper nada.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;

-- Las funciones se recrean enteras en cada corrida. Se las borra antes porque
-- CREATE OR REPLACE no permite cambiarles el tipo de retorno entre versiones.
DROP FUNCTION IF EXISTS calcular_delta(bigint);
DROP FUNCTION IF EXISTS aplicar_delta(bigint);
DROP FUNCTION IF EXISTS emparejar();

-- --------------------------------------------------------------------------
-- lote_import: una fila por cada carga de un plano. Es el "libro de actas".
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lote_import (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    archivo         text        NOT NULL,            -- nombre del archivo cargado
    hash_archivo    text        NOT NULL,            -- sha256 del contenido crudo
    creado_en       timestamptz NOT NULL DEFAULT now(),
    aplicado        boolean     NOT NULL DEFAULT false,
    aplicado_en     timestamptz,
    total_entrada   integer     NOT NULL DEFAULT 0,  -- polígonos en el archivo
    altas           integer     NOT NULL DEFAULT 0,
    bajas           integer     NOT NULL DEFAULT 0,
    cambios_forma   integer     NOT NULL DEFAULT 0,
    sin_cambio      integer     NOT NULL DEFAULT 0,
    para_revisar    integer     NOT NULL DEFAULT 0,
    nota            text
);
-- Misma forma, pero con otro padrón, nomenclatura o dato del bloque.
ALTER TABLE lote_import ADD COLUMN IF NOT EXISTS cambios_datos integer NOT NULL DEFAULT 0;
ALTER TABLE lote_import ADD COLUMN IF NOT EXISTS aplicado_por text;          -- usuario del visor
ALTER TABLE lote_import ADD COLUMN IF NOT EXISTS publicado_en timestamptz;   -- cuándo pasó al mapa

-- --------------------------------------------------------------------------
-- parcela_version: el corazón. Una fila por cada VERSIÓN de cada polígono.
--
-- clave_norm: la clave normalizada con la que se empareja una semana con la
--   siguiente. Sale del NRO_RENTA del polígono (atributo de bloque del DWG).
--   Cuando el polígono no trae clave, o la trae repetida, clave_norm queda
--   NULL y el emparejamiento se hace por geometría (ver la función de delta).
-- hash_geom: "huella digital" de la forma. Dos polígonos con el mismo hash son
--   la misma forma, aunque el archivo se haya exportado de nuevo.
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parcela_version (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    clave_norm      text,                                   -- NRO_RENTA normalizado, o NULL
    nro_renta       text,                                   -- tal cual vino
    nomencla        text,                                   -- nomenclatura catastral, tal cual vino
    geom            geometry(MultiPolygon, 4326) NOT NULL,
    hash_geom       text        NOT NULL,
    props           jsonb       NOT NULL DEFAULT '{}'::jsonb, -- el resto de atributos del polígono
    lote_alta       bigint      NOT NULL REFERENCES lote_import(id),
    lote_baja       bigint      REFERENCES lote_import(id),
    vigente_desde   timestamptz NOT NULL DEFAULT now(),
    vigente_hasta   timestamptz                             -- NULL = vigente
);

-- Por qué se abrió esta versión: 'alta', 'cambio_forma' o 'cambio_datos'. Y por
-- qué se cerró: 'baja', o el mismo motivo que la versión que la reemplazó.
ALTER TABLE parcela_version ADD COLUMN IF NOT EXISTS motivo_alta text;
ALTER TABLE parcela_version ADD COLUMN IF NOT EXISTS motivo_baja text;

CREATE INDEX IF NOT EXISTS ix_pv_vigente   ON parcela_version (clave_norm) WHERE vigente_hasta IS NULL;
CREATE INDEX IF NOT EXISTS ix_pv_hash      ON parcela_version (hash_geom)  WHERE vigente_hasta IS NULL;
CREATE INDEX IF NOT EXISTS ix_pv_geom      ON parcela_version USING gist (geom) WHERE vigente_hasta IS NULL;
CREATE INDEX IF NOT EXISTS ix_pv_lote_alta ON parcela_version (lote_alta);
CREATE INDEX IF NOT EXISTS ix_pv_lote_baja ON parcela_version (lote_baja);

-- --------------------------------------------------------------------------
-- staging: donde cae el archivo crudo antes de compararlo. Se vacía en cada
-- carga. No tiene historia: es un borrador de trabajo.
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staging (
    fid         integer PRIMARY KEY,               -- índice del feature en el archivo
    clave_norm  text,
    nro_renta   text,
    nomencla    text,
    geom        geometry(MultiPolygon, 4326) NOT NULL,
    hash_geom   text    NOT NULL,
    props       jsonb   NOT NULL DEFAULT '{}'::jsonb
);
-- A qué lote pertenece lo que hay cargado. Hay un solo borrador a la vez: si
-- entra otro plano, el anterior ya no se puede aplicar sin volver a simularlo.
ALTER TABLE staging ADD COLUMN IF NOT EXISTS lote bigint;
CREATE INDEX IF NOT EXISTS ix_staging_clave ON staging (clave_norm);
CREATE INDEX IF NOT EXISTS ix_staging_hash  ON staging (hash_geom);
CREATE INDEX IF NOT EXISTS ix_staging_geom  ON staging USING gist (geom);

-- --------------------------------------------------------------------------
-- Huella geométrica. Se normaliza la forma (ST_Normalize: ordena anillos y
-- vértices de forma canónica) y se ajusta a una grilla de ~1 cm
-- (0.0000001 grados) antes de hashear. Así, volver a exportar el mismo dibujo
-- con ruido en los últimos decimales NO cuenta como cambio.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION huella_geom(g geometry) RETURNS text AS $$
    SELECT md5(ST_AsBinary(ST_Normalize(ST_SnapToGrid(g, 0.0000001))));
$$ LANGUAGE sql IMMUTABLE;

-- --------------------------------------------------------------------------
-- emparejar(): arma una tabla temporal _mapa con el emparejamiento UNO A UNO
-- entre cada polígono de staging (sfid) y, si corresponde, la versión vigente
-- que es su antecesor (vid). El orden importa, y cada versión vigente se
-- "consume" una sola vez, para que claves repetidas o formas duplicadas no
-- generen cambios fantasma.
--
--   1. Forma idéntica (mismo hash): es la MISMA parcela, no cambió. Se emparejan
--      por hash, y si hay varias iguales, una contra una ordenadas por clave.
--      Reimportar el mismo archivo da "sin cambios" en todo. Si la forma es la
--      misma pero cambió el padrón, la nomenclatura u otro dato, es un cambio
--      de datos (lo decide calcular_delta).
--   2. De lo que queda, misma clave (NRO_RENTA) y la clave identifica a una sola
--      de cada lado: es un cambio de forma de esa parcela.
--   3. De lo que todavía queda, mayor superposición (>90% del área en común,
--      medido sobre la forma vieja y sobre la nueva): cambio de forma de una
--      parcela sin clave fiable. Se mira de los dos lados para que un lote de
--      una subdivisión, que cabe entero en la parcela original, no pase por
--      ser la misma parcela.
--
-- Lo de staging que no se emparejó es ALTA. Lo vigente que no se emparejó es
-- BAJA. 'revisar' no es un estado aparte: es una marca para las altas y bajas
-- sin clave, que conviene mirar a mano, pero que igual se aplican.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION emparejar() RETURNS void AS $$
BEGIN
    DROP TABLE IF EXISTS _mapa;
    CREATE TEMP TABLE _mapa (
        sfid   integer,         -- fid en staging (NULL = baja: solo vigente)
        vid    bigint,          -- id de parcela_version vigente (NULL = alta)
        motivo text             -- 'hash' | 'clave' | 'superpuesto'
    ) ON COMMIT DROP;

    -- Paso 1: forma idéntica, una contra una por orden dentro de cada hash.
    WITH s AS (
        SELECT fid, hash_geom, row_number() OVER (PARTITION BY hash_geom ORDER BY clave_norm, nomencla, props::text, fid) AS rn
          FROM staging
    ),
    v AS (
        SELECT id, hash_geom, row_number() OVER (PARTITION BY hash_geom ORDER BY clave_norm, nomencla, props::text, id) AS rn
          FROM parcela_version WHERE vigente_hasta IS NULL
    )
    INSERT INTO _mapa (sfid, vid, motivo)
    SELECT s.fid, v.id, 'hash'
      FROM s JOIN v ON v.hash_geom = s.hash_geom AND v.rn = s.rn;

    -- Paso 2: misma clave, y la clave identifica a UNA sola de cada lado entre
    -- lo que quedó libre.
    WITH libre_s AS (
        SELECT s.fid, s.clave_norm FROM staging s
         WHERE s.clave_norm IS NOT NULL
           AND s.fid NOT IN (SELECT sfid FROM _mapa WHERE sfid IS NOT NULL)
    ),
    libre_v AS (
        SELECT v.id, v.clave_norm FROM parcela_version v
         WHERE v.vigente_hasta IS NULL AND v.clave_norm IS NOT NULL
           AND v.id NOT IN (SELECT vid FROM _mapa WHERE vid IS NOT NULL)
    ),
    unicas AS (
        SELECT clave_norm FROM libre_s GROUP BY clave_norm HAVING count(*) = 1
        INTERSECT
        SELECT clave_norm FROM libre_v GROUP BY clave_norm HAVING count(*) = 1
    )
    INSERT INTO _mapa (sfid, vid, motivo)
    SELECT ls.fid, lv.id, 'clave'
      FROM unicas u JOIN libre_s ls ON ls.clave_norm = u.clave_norm
                    JOIN libre_v lv ON lv.clave_norm = u.clave_norm;

    -- Paso 3: mayor superposición (>90%) entre lo que todavía quedó libre.
    INSERT INTO _mapa (sfid, vid, motivo)
    SELECT sup.fid, sup.id, 'superpuesto' FROM (
        SELECT s.fid, v.id,
               row_number() OVER (PARTITION BY s.fid
                   ORDER BY ST_Area(ST_Intersection(v.geom, s.geom)::geography) DESC) AS rn_s,
               row_number() OVER (PARTITION BY v.id
                   ORDER BY ST_Area(ST_Intersection(v.geom, s.geom)::geography) DESC) AS rn_v
          FROM staging s
          JOIN parcela_version v
            ON v.vigente_hasta IS NULL AND v.geom && s.geom
         WHERE s.fid NOT IN (SELECT sfid FROM _mapa WHERE sfid IS NOT NULL)
           AND v.id  NOT IN (SELECT vid  FROM _mapa WHERE vid  IS NOT NULL)
           AND ST_Area(ST_Intersection(v.geom, s.geom)::geography) >
               0.90 * GREATEST(ST_Area(s.geom::geography), ST_Area(v.geom::geography))
    ) sup
    WHERE sup.rn_s = 1 AND sup.rn_v = 1;

    -- Altas: staging sin pareja.
    INSERT INTO _mapa (sfid, vid, motivo)
    SELECT s.fid, NULL, 'alta' FROM staging s
     WHERE s.fid NOT IN (SELECT sfid FROM _mapa WHERE sfid IS NOT NULL);

    -- Bajas: vigente sin pareja.
    INSERT INTO _mapa (sfid, vid, motivo)
    SELECT NULL, v.id, 'baja' FROM parcela_version v
     WHERE v.vigente_hasta IS NULL
       AND v.id NOT IN (SELECT vid FROM _mapa WHERE vid IS NOT NULL);
END;
$$ LANGUAGE plpgsql;

-- --------------------------------------------------------------------------
-- calcular_delta(lote): simula. NO modifica nada. Una fila por polígono de
-- entrada y una por baja, con su estado.
--   'sin_cambio'   forma y datos idénticos a lo vigente
--   'cambio_datos' misma forma, otro padrón, nomenclatura o dato del bloque
--   'alta'         parcela nueva
--   'cambio_forma' misma parcela, otra forma (emparejada por clave o superpos.)
--   'baja'         vigente que ya no viene en el archivo
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION calcular_delta(p_lote bigint)
RETURNS TABLE (sfid integer, vid bigint, estado text, clave_norm text, revisar boolean) AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM staging WHERE lote = p_lote)
       OR EXISTS (SELECT 1 FROM staging WHERE lote IS DISTINCT FROM p_lote) THEN
        RAISE EXCEPTION 'El borrador cargado no es el del lote %', p_lote USING ERRCODE = 'PL001';
    END IF;
    PERFORM emparejar();
    RETURN QUERY
    SELECT m.sfid, m.vid,
           CASE
               WHEN m.motivo = 'hash' AND (s.nro_renta, s.nomencla, s.props)
                    IS DISTINCT FROM (v.nro_renta, v.nomencla, v.props) THEN 'cambio_datos'
               WHEN m.motivo = 'hash'                       THEN 'sin_cambio'
               WHEN m.motivo = 'alta'                       THEN 'alta'
               WHEN m.motivo = 'baja'                       THEN 'baja'
               ELSE 'cambio_forma'
           END AS estado,
           COALESCE(s.clave_norm, v.clave_norm) AS clave_norm,
           -- "para revisar": un alta o baja sin clave, o un cambio emparejado
           -- solo por superposición. Son los casos que conviene mirar a mano.
           ( (m.motivo IN ('alta','baja') AND COALESCE(s.clave_norm, v.clave_norm) IS NULL)
             OR m.motivo = 'superpuesto' ) AS revisar
      FROM _mapa m
      LEFT JOIN staging s ON s.fid = m.sfid
      LEFT JOIN parcela_version v ON v.id = m.vid;
END;
$$ LANGUAGE plpgsql;

-- --------------------------------------------------------------------------
-- aplicar_delta(lote): aplica de verdad. Lo llama el importador DENTRO de una
-- transacción: o entra todo o nada. Devuelve los conteos.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION aplicar_delta(p_lote bigint)
RETURNS TABLE (altas int, bajas int, cambios_forma int, cambios_datos int, sin_cambio int, para_revisar int) AS $$
DECLARE
    v_altas int; v_bajas int; v_cambios int; v_datos int; v_sin int; v_rev int;
BEGIN
    CREATE TEMP TABLE _delta ON COMMIT DROP AS SELECT * FROM calcular_delta(p_lote);

    -- Cierra las versiones vigentes que se reemplazan (cambio de forma o datos) o que
    -- se dan de baja.
    UPDATE parcela_version v
       SET vigente_hasta = now(), lote_baja = p_lote, motivo_baja = d.estado
      FROM _delta d
     WHERE d.vid = v.id AND v.vigente_hasta IS NULL
       AND d.estado IN ('cambio_forma', 'cambio_datos', 'baja');

    -- Inserta las versiones nuevas (altas y cambios).
    INSERT INTO parcela_version (clave_norm, nro_renta, nomencla, geom, hash_geom, props, lote_alta, motivo_alta)
    SELECT s.clave_norm, s.nro_renta, s.nomencla, s.geom, s.hash_geom, s.props, p_lote, d.estado
      FROM staging s JOIN _delta d ON d.sfid = s.fid
     WHERE d.estado IN ('alta', 'cambio_forma', 'cambio_datos');

    SELECT count(*) FILTER (WHERE estado = 'alta'),
           count(*) FILTER (WHERE estado = 'baja'),
           count(*) FILTER (WHERE estado = 'cambio_forma'),
           count(*) FILTER (WHERE estado = 'cambio_datos'),
           count(*) FILTER (WHERE estado = 'sin_cambio'),
           count(*) FILTER (WHERE revisar)
      INTO v_altas, v_bajas, v_cambios, v_datos, v_sin, v_rev
      FROM _delta;

    UPDATE lote_import
       SET aplicado = true, aplicado_en = now(),
           altas = v_altas, bajas = v_bajas, cambios_forma = v_cambios, cambios_datos = v_datos,
           sin_cambio = v_sin, para_revisar = v_rev
     WHERE id = p_lote;

    RETURN QUERY SELECT v_altas, v_bajas, v_cambios, v_datos, v_sin, v_rev;
END;
$$ LANGUAGE plpgsql;

-- --------------------------------------------------------------------------
-- Vista de lo vigente, para que el servidor arme el GeoJSON del visor.
-- --------------------------------------------------------------------------
CREATE OR REPLACE VIEW parcela_vigente AS
    SELECT id, clave_norm, nro_renta, nomencla, geom, props
      FROM parcela_version
     WHERE vigente_hasta IS NULL;

-- --------------------------------------------------------------------------
-- Versiones guardadas antes de que existiera el motivo: se deduce comparando
-- con lo que se cerró en la misma carga.
-- --------------------------------------------------------------------------
UPDATE parcela_version n
   SET motivo_alta = CASE
       WHEN EXISTS (SELECT 1 FROM parcela_version o WHERE o.lote_baja = n.lote_alta AND o.hash_geom = n.hash_geom) THEN 'cambio_datos'
       WHEN EXISTS (SELECT 1 FROM parcela_version o WHERE o.lote_baja = n.lote_alta AND o.clave_norm = n.clave_norm) THEN 'cambio_forma'
       WHEN EXISTS (SELECT 1 FROM parcela_version o WHERE o.lote_baja = n.lote_alta AND o.geom && n.geom
                       AND ST_Area(ST_Intersection(ST_MakeValid(o.geom), ST_MakeValid(n.geom))) > 0.9 * GREATEST(ST_Area(n.geom), ST_Area(o.geom))) THEN 'cambio_forma'
       ELSE 'alta' END
 WHERE n.motivo_alta IS NULL;
UPDATE parcela_version o
   SET motivo_baja = CASE
       WHEN EXISTS (SELECT 1 FROM parcela_version n WHERE n.lote_alta = o.lote_baja AND n.hash_geom = o.hash_geom) THEN 'cambio_datos'
       WHEN EXISTS (SELECT 1 FROM parcela_version n WHERE n.lote_alta = o.lote_baja AND n.clave_norm = o.clave_norm) THEN 'cambio_forma'
       WHEN EXISTS (SELECT 1 FROM parcela_version n WHERE n.lote_alta = o.lote_baja AND n.geom && o.geom
                       AND ST_Area(ST_Intersection(ST_MakeValid(o.geom), ST_MakeValid(n.geom))) > 0.9 * GREATEST(ST_Area(n.geom), ST_Area(o.geom))) THEN 'cambio_forma'
       ELSE 'baja' END
 WHERE o.vigente_hasta IS NOT NULL AND o.motivo_baja IS NULL;

-- --------------------------------------------------------------------------
-- revision: lo que Catastro ya miró de la lista "Para revisar". Se guarda por
-- la huella de la forma, así la respuesta sigue valiendo en el plano de la
-- semana siguiente mientras la parcela no cambie.
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS revision (
    huella    text        NOT NULL,
    tipo      text        NOT NULL,
    estado    text        NOT NULL CHECK (estado IN ('bien', 'corregir')),
    nota      text,
    usuario   text,
    fecha     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (huella, tipo)
);
