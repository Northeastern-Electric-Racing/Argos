-- Scylla's whole schema, started fresh for the typed data format (serverdata's `oneof data { float val_f; int32 val_i; }`).
-- A database made by the earlier migrations cannot be upgraded: drop it and let Scylla create this one.

CREATE TABLE "run" (
    "runId" SERIAL NOT NULL,
    "driverName" TEXT NOT NULL DEFAULT '',
    "locationName" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "time" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "run_pkey" PRIMARY KEY ("runId")
);
-- hand out run IDs one at a time, so a restart does not skip a cached block of them
DO $$ BEGIN EXECUTE format('ALTER SEQUENCE %s CACHE 1', pg_get_serial_sequence('run', 'runId')); END $$;

CREATE TABLE "data_type" (
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,

    CONSTRAINT "data_type_pkey" PRIMARY KEY ("name")
);

-- One typed value per datapoint: exactly one of float_value / int_value is set on every row.
CREATE TABLE "data" (
    "time" BIGINT NOT NULL,
    "dataTypeName" TEXT NOT NULL,
    "runId" INTEGER NOT NULL,
    "float_value" REAL,
    "int_value" INTEGER,

    CONSTRAINT "data_pkey" PRIMARY KEY ("time", "dataTypeName"),
    CONSTRAINT "data_one_value" CHECK (num_nonnulls("float_value", "int_value") = 1),
    CONSTRAINT "data_dataTypeName_fkey" FOREIGN KEY ("dataTypeName") REFERENCES "data_type"("name") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "data_runId_fkey" FOREIGN KEY ("runId") REFERENCES "run"("runId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "data_runId_dataTypeName_idx" ON "data"("runId", "dataTypeName");
