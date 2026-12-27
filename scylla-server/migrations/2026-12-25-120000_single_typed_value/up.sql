-- One typed value per datapoint, matching serverdata.v2's `oneof data { float val_f; int32 val_i; }`.
-- Replaces the `values REAL[]` array: exactly one of float_value / int_value is set on every row.
ALTER TABLE "data" ADD COLUMN "float_value" REAL, ADD COLUMN "int_value" INTEGER;

-- Existing rows are all floats;
UPDATE "data" SET "float_value" = "values"[1];

-- A row with an empty array has no value to keep.
DELETE FROM "data" WHERE "float_value" IS NULL;

ALTER TABLE "data" DROP COLUMN "values";
ALTER TABLE "data" ADD CONSTRAINT "data_one_value" CHECK (num_nonnulls("float_value", "int_value") = 1);
